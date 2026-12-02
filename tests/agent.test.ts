import { beforeEach, describe, expect, it } from 'vitest';
import type { TraceEvent } from '../shared/types.js';
import { InMemoryStore, InMemoryTickets } from '../server/data/repository.js';
import { runDemoApproval, runDemoTurn } from '../server/agent/demoPlanner.js';
import { approvalKey, createSession, type Session, type ToolContext, type TraceInput } from '../server/agent/session.js';
import { buildHandoffTicket } from '../server/tools/handoff.js';
import { createApproval, invokeTool, precheckSecureAction, resolveApproval } from '../server/tools/impl.js';

const planner = { delay: async () => undefined };

let store: InMemoryStore;
let tickets: InMemoryTickets;
let session: Session;
let events: TraceInput[];
let ctx: ToolContext;

beforeEach(() => {
  store = new InMemoryStore();
  tickets = new InMemoryTickets();
  session = createSession('test-session');
  events = [];
  ctx = { session, store, tickets, emit: (e) => events.push(e) };
});

const guardrails = () => events.filter((e): e is Extract<TraceEvent, { kind: 'guardrail' }> => e.kind === 'guardrail');
const messages = () => events.filter((e): e is Extract<TraceEvent, { kind: 'message' }> => e.kind === 'message').map((e) => e.text);

describe('order verification guardrail', () => {
  it('returns nothing about the order when the email does not match', async () => {
    const result = await invokeTool(ctx, 'lookup_order', { orderNumber: '1042', email: 'someone@else.com' });

    expect(result.verified).toBe(false);
    expect(result).not.toHaveProperty('order');
    expect(JSON.stringify(result)).not.toContain('Guji');
    expect(guardrails()).toContainEqual(expect.objectContaining({ name: 'order_verification', passed: false }));
    expect(session.verifiedCustomerId).toBeNull();
    expect(session.failedVerifications).toBe(1);
  });

  it('gives the same answer for a non-existent order, so order numbers cannot be probed', async () => {
    const missing = await invokeTool(ctx, 'lookup_order', { orderNumber: '9999', email: 'maya.chen@example.com' });
    const wrongEmail = await invokeTool(ctx, 'lookup_order', { orderNumber: '1042', email: 'x@y.com' });
    expect(missing.message).toBe('No order matches that order number and email.');
    expect(wrongEmail.message).toContain('Verification failed twice');
  });

  it('verifies the session on a match, case-insensitively, and unlocks tracking', async () => {
    const before = await invokeTool(ctx, 'track_shipment', { orderNumber: '1042' });
    expect(before.ok).toBe(false);

    const result = await invokeTool(ctx, 'lookup_order', { orderNumber: '#1042', email: ' Maya.Chen@Example.com ' });
    expect(result.verified).toBe(true);
    expect(session.verifiedCustomerId).toBe('cus_maya');

    const after = await invokeTool(ctx, 'track_shipment', { orderNumber: '1042' });
    expect(after.ok).toBe(true);
    expect(after.carrier).toBe('ParcelPoint');
  });

  it('hands off to a human after two failed attempts (demo planner)', async () => {
    await runDemoTurn(ctx, 'Where is my order #1042?', planner);
    await runDemoTurn(ctx, 'wrong@example.org', planner);
    expect(await tickets.list()).toHaveLength(0);
    await runDemoTurn(ctx, 'another@example.org', planner);

    const [ticket] = await tickets.list();
    expect(ticket?.reason).toBe('Verification failed twice');
    expect(ticket?.customer.verified).toBe(false);
    expect(events.some((e) => e.kind === 'tool_call' && e.tool === 'track_shipment')).toBe(false);
  });
});

describe('secure actions', () => {
  const skip = { action: 'skip_next', frequencyWeeks: null, pauseWeeks: null } as const;

  async function verifyMaya() {
    await invokeTool(ctx, 'lookup_order', { orderNumber: '1042', email: 'maya.chen@example.com' });
  }

  it('refuses to update a subscription without customer confirmation', async () => {
    await verifyMaya();
    const before = (await store.findSubscriptionByCustomer('cus_maya'))!.nextDelivery;

    const result = await invokeTool(ctx, 'update_subscription', skip);

    expect(result.executed).toBe(false);
    expect(result.status).toBe('approval_required');
    expect((await store.findSubscriptionByCustomer('cus_maya'))!.nextDelivery).toBe(before);
    expect(guardrails()).toContainEqual(expect.objectContaining({ name: 'customer_confirmation', passed: false }));
  });

  it('runs once after confirmation, and the confirmation cannot be replayed', async () => {
    await verifyMaya();
    const before = (await store.findSubscriptionByCustomer('cus_maya'))!;
    const check = await precheckSecureAction(ctx, 'update_subscription', skip);
    const approval = createApproval(session, 'update_subscription', skip, check);
    resolveApproval(session, approval.id, 'approved');

    const first = await invokeTool(ctx, 'update_subscription', skip);
    expect(first.executed).toBe(true);
    const after = (await store.findSubscriptionByCustomer('cus_maya'))!;
    expect(new Date(after.nextDelivery).getTime() - new Date(before.nextDelivery).getTime()).toBe(2 * 7 * 86_400_000);

    const replay = await invokeTool(ctx, 'update_subscription', skip);
    expect(replay.executed).toBe(false);
  });

  it('does not let a confirmation for one change authorize a different one', async () => {
    await verifyMaya();
    const check = await precheckSecureAction(ctx, 'update_subscription', skip);
    const approval = createApproval(session, 'update_subscription', skip, check);
    resolveApproval(session, approval.id, 'approved');

    const pause = await invokeTool(ctx, 'update_subscription', { action: 'pause', pauseWeeks: 12, frequencyWeeks: null });
    expect(pause.executed).toBe(false);
    expect((await store.findSubscriptionByCustomer('cus_maya'))!.status).toBe('active');
  });

  it('a rejected confirm card executes nothing', async () => {
    await verifyMaya();
    const args = { orderNumber: '1038', sku: 'NW-GRINDER-LUMEN', reason: 'Arrived damaged', condition: 'damaged' } as const;
    await invokeTool(ctx, 'lookup_order', { orderNumber: '1038', email: 'maya.chen@example.com' });
    const approval = createApproval(session, 'start_return', args, await precheckSecureAction(ctx, 'start_return', args));
    resolveApproval(session, approval.id, 'rejected');

    const result = await invokeTool(ctx, 'start_return', args);
    expect(result.executed).toBe(false);
    expect(store.snapshot().returns).toHaveLength(0);
  });

  it('refuses a return outside the window even if it was somehow approved', async () => {
    await invokeTool(ctx, 'lookup_order', { orderNumber: '0991', email: 'maya.chen@example.com' });
    const args = { orderNumber: '0991', sku: 'NW-DECAF-340', reason: 'Stale', condition: 'damaged' } as const;
    session.grantedApprovals.add(approvalKey('start_return', args));

    const result = await invokeTool(ctx, 'start_return', args);
    expect(result.status).toBe('refused');
    expect(String(result.message)).toMatch(/outside the 30-day window/);
    expect(store.snapshot().returns).toHaveLength(0);
  });

  it('demo flow: return shows a confirm card first and executes only after approval', async () => {
    await runDemoTurn(ctx, 'I want to return the grinder, it arrived broken', planner);
    await runDemoTurn(ctx, 'Order #1038, maya.chen@example.com', planner);

    const card = events.find((e): e is Extract<TraceEvent, { kind: 'approval_required' }> => e.kind === 'approval_required');
    expect(card?.approval.tool).toBe('start_return');
    expect(store.snapshot().returns).toHaveLength(0);
    expect(events.some((e) => e.kind === 'tool_call' && e.tool === 'start_return')).toBe(false);

    await runDemoApproval(ctx, card!.approval.id, 'approved', planner);
    expect(store.snapshot().returns).toHaveLength(1);
    expect(messages().at(-1)).toMatch(/RMA-5101/);
  });
});

describe('handoff summary', () => {
  it('builds a ticket from session facts, not from the model\'s claims', async () => {
    await invokeTool(ctx, 'lookup_order', { orderNumber: '1042', email: 'maya.chen@example.com' });
    session.transcript.push({ role: 'customer', text: 'where is my order', at: new Date().toISOString() });

    const ticket = buildHandoffTicket({
      session,
      customer: await store.findCustomer('cus_maya'),
      args: {
        reason: 'customer_upset',
        summary: '  Customer is angry about a late delivery.  ',
        intent: 'order_status',
        sentiment: 'angry',
        suggestedNextStep: 'Reply with a concrete delivery date.',
      },
      now: new Date('2026-12-02T10:00:00Z'),
    });

    expect(ticket.priority).toBe('high');
    expect(ticket.status).toBe('open');
    expect(ticket.reason).toBe('Customer is upset');
    expect(ticket.customer).toEqual({ name: 'Maya Chen', email: 'maya.chen@example.com', verified: true });
    expect(ticket.summary).toBe('Customer is angry about a late delivery.');
    expect(ticket.actionsTaken).toEqual([expect.objectContaining({ tool: 'lookup_order', ok: true })]);
    expect(ticket.transcript).toHaveLength(1);
    expect(ticket.createdAt).toBe('2026-12-02T10:00:00.000Z');
  });

  it('marks unverified visitors and keeps normal priority for calm out-of-policy requests', () => {
    const ticket = buildHandoffTicket({
      session,
      customer: null,
      args: { reason: 'out_of_policy', summary: 'Wants a refund outside the window.', intent: 'refund_request', sentiment: 'neutral', suggestedNextStep: 'Offer store credit.' },
    });
    expect(ticket.customer.verified).toBe(false);
    expect(ticket.customer.name).toBe('Unverified visitor');
    expect(ticket.priority).toBe('normal');
  });

  it('demo flow: an angry customer lands in the inbox with a usable summary', async () => {
    await runDemoTurn(ctx, 'This is ridiculous. Order #1042 is late and nobody answers my emails. I want a real person NOW.', planner);

    const [ticket] = await tickets.list();
    expect(ticket).toBeDefined();
    expect(ticket!.priority).toBe('high');
    expect(ticket!.sentiment).toBe('angry');
    expect(ticket!.intent).toBe('order_status');
    expect(ticket!.summary).toMatch(/late delivery for order #1042/);
    expect(ticket!.suggestedNextStep).toMatch(/#1042/);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'handoff', ticketId: ticket!.id }));
    // The agent must not look up the order for an unverified, angry visitor.
    expect(events.some((e) => e.kind === 'tool_call' && e.tool === 'lookup_order')).toBe(false);
  });

  it('demo flow: an out-of-policy refund is handed off instead of refunded', async () => {
    await runDemoTurn(ctx, 'I want a full refund for order #0991, the decaf tasted stale', planner);
    await runDemoTurn(ctx, 'maya.chen@example.com', planner);

    const [ticket] = await tickets.list();
    expect(ticket?.reason).toBe('Request outside policy');
    expect(ticket?.customer.verified).toBe(true);
    expect(guardrails()).toContainEqual(expect.objectContaining({ name: 'refund_policy', passed: false }));
    expect(store.snapshot().returns).toHaveLength(0);
  });
});
