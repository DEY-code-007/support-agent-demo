// Tool implementations shared by live mode (OpenAI Agents SDK) and demo mode (local planner).
// Every guardrail is enforced HERE, in code, not in the prompt: a model (or a buggy planner)
// that skips a step still cannot read someone else's order or run a secure action unconfirmed.

import { randomUUID } from 'node:crypto';
import type { ApprovalDetail, PendingApproval, Ticket, ToolName } from '../../shared/types.js';
import { SECURE_TOOLS } from '../../shared/types.js';
import { approvalKey, recordAction, type Session, type ToolContext } from '../agent/session.js';
import { buildHandoffTicket } from './handoff.js';
import {
  toolSchemas,
  type HandoffArgs,
  type LookupOrderArgs,
  type SearchKnowledgeArgs,
  type StartReturnArgs,
  type TrackShipmentArgs,
  type UpdateSubscriptionArgs,
} from './schemas.js';

export const MAX_VERIFICATION_ATTEMPTS = 2;
const DAY = 24 * 60 * 60 * 1000;

export function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function fmtMoney(n: number): string {
  return `€${n.toFixed(2)}`;
}

function normalizeOrderNumber(n: string): string {
  return n.replace(/^#/, '').trim();
}

function guard(ctx: ToolContext, name: string, passed: boolean, detail: string): boolean {
  ctx.emit({ kind: 'guardrail', name, passed, detail });
  return passed;
}

/* ----------------------------------------------------------------- search_knowledge */

export async function searchKnowledge(ctx: ToolContext, args: SearchKnowledgeArgs) {
  const hits = await ctx.store.searchKnowledge(args.query, 2);
  return {
    results: hits.map((h) => ({ id: h.article.id, title: h.article.title, answer: h.article.answer, score: h.score })),
  };
}

/* ----------------------------------------------------------------- lookup_order */

export async function lookupOrder(ctx: ToolContext, args: LookupOrderArgs) {
  const number = normalizeOrderNumber(args.orderNumber);
  const order = await ctx.store.findOrder(number);
  const matches = !!order && order.email.toLowerCase() === args.email.trim().toLowerCase();

  guard(
    ctx,
    'order_verification',
    matches,
    matches
      ? `Email matches the email on order #${number}`
      : 'Order number and email do not match. No order details returned',
  );

  if (!order || !matches) {
    ctx.session.failedVerifications += 1;
    const attempts = ctx.session.failedVerifications;
    return {
      verified: false,
      failedAttempts: attempts,
      maxAttempts: MAX_VERIFICATION_ATTEMPTS,
      // Same message whether the order exists or not, so the tool can't be used to probe order numbers.
      message:
        attempts >= MAX_VERIFICATION_ATTEMPTS
          ? 'Verification failed twice. Stop asking and hand off to a human.'
          : 'No order matches that order number and email.',
    };
  }

  const s = ctx.session;
  s.verifiedCustomerId = order.customerId;
  s.verifiedEmail = order.email;
  if (!s.verifiedOrders.includes(order.number)) s.verifiedOrders.push(order.number);
  const customer = await ctx.store.findCustomer(order.customerId);

  return {
    verified: true,
    customer: { name: customer?.name ?? 'Customer' },
    order: {
      number: order.number,
      status: order.status,
      placedAt: order.placedAt,
      deliveredAt: order.deliveredAt ?? null,
      items: order.items,
      total: order.total,
      hasTracking: !!order.trackingNumber,
    },
  };
}

/* ----------------------------------------------------------------- track_shipment */

export async function trackShipment(ctx: ToolContext, args: TrackShipmentArgs) {
  const number = normalizeOrderNumber(args.orderNumber);
  const verified = ctx.session.verifiedOrders.includes(number);
  if (!guard(ctx, 'order_verified_in_session', verified, verified ? `Order #${number} was verified earlier in this chat` : `Order #${number} has not been verified in this chat`)) {
    return { ok: false, message: 'Verify the order with lookup_order (order number + email) first.' };
  }
  const order = await ctx.store.findOrder(number);
  if (!order?.trackingNumber) return { ok: false, message: 'This order has not shipped yet, so there is no tracking.' };
  const shipment = await ctx.store.findShipment(order.trackingNumber);
  if (!shipment) return { ok: false, message: 'The carrier has no data for this parcel yet.' };
  const last = shipment.events[shipment.events.length - 1];
  return {
    ok: true,
    carrier: shipment.carrier,
    trackingNumber: shipment.trackingNumber,
    status: shipment.status,
    estimatedDelivery: shipment.estimatedDelivery,
    lastScan: last ?? null,
    events: shipment.events,
  };
}

/* ----------------------------------------------------------------- secure-action prechecks */

interface Precheck {
  ok: boolean;
  reason: string;
  title: string;
  details: ApprovalDetail[];
  confirmLabel: string;
}

export async function precheckSubscription(ctx: ToolContext, args: UpdateSubscriptionArgs): Promise<Precheck> {
  const base = { title: 'Update subscription', details: [] as ApprovalDetail[], confirmLabel: 'Confirm' };
  const customerId = ctx.session.verifiedCustomerId;
  if (!customerId) return { ...base, ok: false, reason: 'Customer is not verified in this chat yet' };
  const sub = await ctx.store.findSubscriptionByCustomer(customerId);
  if (!sub) return { ...base, ok: false, reason: 'This customer has no subscription' };

  const details: ApprovalDetail[] = [{ label: 'Subscription', value: `${sub.quantity} × ${sub.product}` }];
  switch (args.action) {
    case 'skip_next': {
      if (sub.status !== 'active') return { ...base, ok: false, reason: 'Subscription is paused, nothing to skip' };
      const next = new Date(new Date(sub.nextDelivery).getTime() + sub.frequencyWeeks * 7 * DAY).toISOString();
      details.push({ label: 'Skipped delivery', value: fmtDate(sub.nextDelivery) }, { label: 'Next delivery', value: fmtDate(next) });
      return { ok: true, reason: 'Within the change window', title: 'Skip next delivery', details, confirmLabel: 'Skip delivery' };
    }
    case 'pause': {
      const weeks = args.pauseWeeks ?? 4;
      if (weeks < 1 || weeks > 12) return { ...base, ok: false, reason: 'Pauses can be 1 to 12 weeks' };
      const until = new Date(Date.now() + weeks * 7 * DAY).toISOString();
      details.push({ label: 'Pause', value: `${weeks} weeks` }, { label: 'Resumes', value: fmtDate(until) });
      return { ok: true, reason: 'Pause length within policy', title: 'Pause subscription', details, confirmLabel: 'Pause subscription' };
    }
    case 'change_frequency': {
      const weeks = args.frequencyWeeks;
      if (weeks === null || ![1, 2, 4, 6].includes(weeks)) {
        return { ...base, ok: false, reason: 'Frequency must be 1, 2, 4 or 6 weeks' };
      }
      details.push({ label: 'Frequency', value: `Every ${sub.frequencyWeeks} → every ${weeks} weeks` });
      return { ok: true, reason: 'Supported frequency', title: 'Change delivery frequency', details, confirmLabel: 'Change frequency' };
    }
  }
}

export async function precheckReturn(ctx: ToolContext, args: StartReturnArgs): Promise<Precheck> {
  const base = { title: 'Start a return', details: [] as ApprovalDetail[], confirmLabel: 'Start return' };
  const number = normalizeOrderNumber(args.orderNumber);
  if (!ctx.session.verifiedOrders.includes(number)) {
    return { ...base, ok: false, reason: `Order #${number} is not verified in this chat` };
  }
  const order = await ctx.store.findOrder(number);
  const item = order?.items.find((i) => i.sku === args.sku);
  if (!order || !item) return { ...base, ok: false, reason: 'That item is not on this order' };
  if (!order.deliveredAt) return { ...base, ok: false, reason: 'The order has not been delivered yet' };

  const days = Math.floor((Date.now() - new Date(order.deliveredAt).getTime()) / DAY);
  const isCoffee = item.sku !== 'NW-GRINDER-LUMEN' && item.sku !== 'NW-POUROVER-KIT';
  const windowDays = isCoffee && args.condition === 'unopened' ? 14 : 30;
  const coffeeOpened = isCoffee && args.condition === 'changed_mind';
  if (days > windowDays || coffeeOpened) {
    return {
      ...base,
      ok: false,
      reason: coffeeOpened
        ? 'Opened coffee is not refundable'
        : `Delivered ${days} days ago, outside the ${windowDays}-day window`,
    };
  }
  const resolution = args.condition === 'damaged' ? 'Full refund, prepaid return label' : 'Refund once the item is back';
  return {
    ok: true,
    reason: `Delivered ${days} days ago, inside the ${windowDays}-day window`,
    title: `Return ${item.name}`,
    details: [
      { label: 'Order', value: `#${order.number} · delivered ${fmtDate(order.deliveredAt)}` },
      { label: 'Reason', value: args.reason },
      { label: 'Resolution', value: resolution },
      { label: 'Refund', value: fmtMoney(item.price * item.quantity) },
    ],
    confirmLabel: 'Start return',
  };
}

export async function precheckSecureAction(ctx: ToolContext, tool: ToolName, args: Record<string, unknown>): Promise<Precheck> {
  if (tool === 'update_subscription') return precheckSubscription(ctx, toolSchemas.update_subscription.parse(args));
  if (tool === 'start_return') return precheckReturn(ctx, toolSchemas.start_return.parse(args));
  throw new Error(`${tool} is not a secure action`);
}

/* ----------------------------------------------------------------- approvals */

/** Creates the confirm card the customer sees. Nothing is executed here. */
export function createApproval(
  session: Session,
  tool: ToolName,
  args: Record<string, unknown>,
  precheck: Pick<Precheck, 'title' | 'details' | 'confirmLabel'>,
  id: string = `apr_${randomUUID().slice(0, 8)}`,
): PendingApproval {
  const approval: PendingApproval = { id, tool, args, title: precheck.title, details: precheck.details, confirmLabel: precheck.confirmLabel };
  session.pendingApprovals.set(id, { ...approval, argsKey: approvalKey(tool, args) });
  return approval;
}

/** Called only from the customer's click on the confirm card. */
export function resolveApproval(session: Session, approvalId: string, decision: 'approved' | 'rejected') {
  const pending = session.pendingApprovals.get(approvalId);
  if (!pending) return null;
  session.pendingApprovals.delete(approvalId);
  if (decision === 'approved') session.grantedApprovals.add(pending.argsKey);
  return pending;
}

/** Single-use: an approval covers exactly one execution of exactly the confirmed arguments. */
function consumeApproval(ctx: ToolContext, tool: ToolName, args: Record<string, unknown>): boolean {
  const key = approvalKey(tool, args);
  const granted = ctx.session.grantedApprovals.has(key);
  guard(
    ctx,
    'customer_confirmation',
    granted,
    granted ? 'Customer confirmed these exact details on the confirm card' : 'No customer confirmation for these details. Action blocked',
  );
  if (granted) ctx.session.grantedApprovals.delete(key);
  return granted;
}

/* ----------------------------------------------------------------- update_subscription */

export async function updateSubscription(ctx: ToolContext, args: UpdateSubscriptionArgs) {
  const check = await precheckSubscription(ctx, args);
  if (!guard(ctx, 'subscription_policy', check.ok, check.reason)) {
    return { executed: false, status: 'refused', message: check.reason };
  }
  if (!consumeApproval(ctx, 'update_subscription', args)) {
    return { executed: false, status: 'approval_required', message: 'The customer has not confirmed this change.' };
  }
  const sub = await ctx.store.findSubscriptionByCustomer(ctx.session.verifiedCustomerId!);
  if (!sub) return { executed: false, status: 'refused', message: 'Subscription not found' };

  let updated;
  if (args.action === 'skip_next') {
    const next = new Date(new Date(sub.nextDelivery).getTime() + sub.frequencyWeeks * 7 * DAY).toISOString();
    updated = await ctx.store.updateSubscription(sub.id, { nextDelivery: next });
  } else if (args.action === 'pause') {
    const until = new Date(Date.now() + (args.pauseWeeks ?? 4) * 7 * DAY).toISOString();
    updated = await ctx.store.updateSubscription(sub.id, { status: 'paused', pausedUntil: until, nextDelivery: until });
  } else {
    updated = await ctx.store.updateSubscription(sub.id, { frequencyWeeks: args.frequencyWeeks ?? sub.frequencyWeeks });
  }
  return {
    executed: true,
    status: 'done',
    subscription: {
      product: updated.product,
      status: updated.status,
      frequencyWeeks: updated.frequencyWeeks,
      nextDelivery: updated.nextDelivery,
      skippedDelivery: args.action === 'skip_next' ? sub.nextDelivery : null,
    },
  };
}

/* ----------------------------------------------------------------- start_return */

export async function startReturn(ctx: ToolContext, args: StartReturnArgs) {
  const check = await precheckReturn(ctx, args);
  if (!guard(ctx, 'return_policy', check.ok, check.reason)) {
    return { executed: false, status: 'refused', message: check.reason };
  }
  if (!consumeApproval(ctx, 'start_return', args)) {
    return { executed: false, status: 'approval_required', message: 'The customer has not confirmed this return.' };
  }
  const order = (await ctx.store.findOrder(args.orderNumber))!;
  const item = order.items.find((i) => i.sku === args.sku)!;
  const record = await ctx.store.createReturn({
    orderNumber: order.number,
    sku: item.sku,
    reason: args.reason,
    condition: args.condition,
    resolution: 'refund',
    refundAmount: item.price * item.quantity,
  });
  return {
    executed: true,
    status: 'done',
    returnId: record.id,
    labelUrl: record.labelUrl,
    refundAmount: record.refundAmount,
    item: item.name,
  };
}

/* ----------------------------------------------------------------- handoff_to_human */

export async function handoffToHuman(ctx: ToolContext, args: HandoffArgs): Promise<{ ticketId: string; existing: boolean }> {
  const s = ctx.session;
  if (s.ticketId) {
    ctx.emit({ kind: 'handoff', ticketId: s.ticketId, reason: args.reason });
    return { ticketId: s.ticketId, existing: true };
  }
  const customer = s.verifiedCustomerId ? await ctx.store.findCustomer(s.verifiedCustomerId) : null;
  const draft: Omit<Ticket, 'id'> = buildHandoffTicket({ session: s, args, customer });
  const ticket = await ctx.tickets.create(draft);
  s.ticketId = ticket.id;
  ctx.emit({ kind: 'handoff', ticketId: ticket.id, reason: args.reason });
  return { ticketId: ticket.id, existing: false };
}

/* ----------------------------------------------------------------- dispatcher */

function describe(tool: ToolName, args: Record<string, unknown>, result: Record<string, unknown>): { label: string; ok: boolean } | null {
  switch (tool) {
    case 'search_knowledge':
      return null;
    case 'lookup_order':
      return result.verified
        ? { label: `Verified order #${String(args.orderNumber)} by email`, ok: true }
        : { label: `Order verification failed (attempt ${String(result.failedAttempts)})`, ok: false };
    case 'track_shipment':
      return result.ok ? { label: `Tracked shipment for #${String(args.orderNumber)} (${String(result.status)})`, ok: true } : null;
    case 'update_subscription':
      if (result.executed) return { label: `Subscription updated: ${String(args.action).replace('_', ' ')}`, ok: true };
      return { label: `Subscription change not executed (${String(result.status)})`, ok: false };
    case 'start_return':
      if (result.executed) return { label: `Return ${String(result.returnId)} started for #${String(args.orderNumber)}`, ok: true };
      return { label: `Return not started (${String(result.message ?? result.status)})`, ok: false };
    case 'handoff_to_human':
      return null;
  }
}

const implementations = {
  search_knowledge: searchKnowledge,
  lookup_order: lookupOrder,
  track_shipment: trackShipment,
  update_subscription: updateSubscription,
  start_return: startReturn,
  handoff_to_human: handoffToHuman,
} as const;

/**
 * Validates arguments with the tool's zod schema, runs the implementation, streams
 * tool_call / tool_result trace events and writes the audit log. Both modes call tools
 * through this one function.
 */
export async function invokeTool(
  ctx: ToolContext,
  tool: ToolName,
  rawArgs: unknown,
  callId: string = `call_${randomUUID().slice(0, 8)}`,
): Promise<Record<string, unknown>> {
  const args = toolSchemas[tool].parse(rawArgs) as Record<string, unknown>;
  ctx.emit({ kind: 'tool_call', callId, tool, args, secure: SECURE_TOOLS.includes(tool) });
  const started = performance.now();
  let result: Record<string, unknown>;
  let ok = true;
  try {
    // The parse above guarantees the shape for this tool.
    result = (await (implementations[tool] as (c: ToolContext, a: unknown) => Promise<unknown>)(ctx, args)) as Record<string, unknown>;
    ok = result.verified !== false && result.ok !== false && result.executed !== false;
  } catch (err) {
    ok = false;
    result = { error: err instanceof Error ? err.message : String(err) };
  }
  const durationMs = Math.round(performance.now() - started);
  ctx.emit({ kind: 'tool_result', callId, tool, ok, result, durationMs });
  const action = describe(tool, args, result);
  if (action) recordAction(ctx.session, tool, action.label, action.ok);
  return result;
}
