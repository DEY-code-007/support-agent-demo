// Demo mode: a deterministic, rule-based planner that stands in for the LLM when no
// OpenAI key is available. It calls the SAME tools through the same invokeTool()
// dispatcher and emits the same trace events, so the UI can't tell the modes apart
// except for the mode label. It is intentionally narrow: it handles the showcase
// scenarios well and falls back to the help center or a human for everything else.

import type { Intent, Sentiment } from '../../shared/types.js';
import { MAX_VERIFICATION_ATTEMPTS, createApproval, fmtDate, fmtMoney, invokeTool, precheckReturn, precheckSecureAction, resolveApproval } from '../tools/impl.js';
import type { HandoffArgs, StartReturnArgs, UpdateSubscriptionArgs } from '../tools/schemas.js';
import type { ToolContext } from './session.js';

export interface PlannerOptions {
  /** Pause between steps so the trace streams in like a real model run. 0 in tests. */
  delay: (ms: number) => Promise<void>;
}

export const SCENARIO_PROMPTS = [
  'Where is my order #1042?',
  'Skip my next subscription delivery',
  'I want to return the grinder, it arrived broken',
  'This is ridiculous. Order #1042 is late and nobody answers my emails. I want a real person NOW.',
  'I want a full refund for order #0991, the decaf tasted stale',
  'Do you sell coffee ground for espresso?',
];

const ANGER = /\b(ridiculous|unacceptable|furious|terrible|worst|scam|angry|pissed|useless|disgusting|never again|fed up|joke|wtf)\b/i;
const HUMAN = /\b(real person|a human|human agent|someone real|manager|talk to (a|someone)|speak to (a|someone))\b/i;
const FRUSTRATED = /\b(still|again|late|waiting|annoyed|disappointed|broken|stale|damaged|never arrived)\b/i;
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/;
const ORDER = /(?:#\s?|order\s*(?:number|no\.?|nr\.?)?\s*#?\s*)(\d{4})\b/i;

export function detectSentiment(text: string): Sentiment {
  const letters = text.replace(/[^a-zA-Z]/g, '');
  const caps = letters.length > 12 ? letters.replace(/[^A-Z]/g, '').length / letters.length : 0;
  if (ANGER.test(text) || caps > 0.5 || /!{2,}/.test(text) || /\b[A-Z]{3,}\b/.test(text.replace(/#\d+/g, ''))) {
    return ANGER.test(text) || caps > 0.5 ? 'angry' : 'frustrated';
  }
  if (FRUSTRATED.test(text)) return 'frustrated';
  if (/\b(thanks|thank you|great|love|perfect|awesome)\b/i.test(text)) return 'positive';
  return 'neutral';
}

export function detectIntent(text: string): Intent {
  const t = text.toLowerCase();
  if (HUMAN.test(text)) return 'human_request';
  const damaged = /\b(broken|damaged|cracked|faulty|defective|doesn'?t work|not working)\b/.test(t);
  if (/\b(refund|money back|chargeback)\b/.test(t) && !damaged) return 'refund_request';
  if (/\b(return|send (it|this) back)\b/.test(t) || damaged) return 'return_request';
  if (/\b(subscription|skip|pause|frequency|next delivery|every \d+ weeks)\b/.test(t)) return 'subscription_change';
  if (/\b(where('?s| is)|track|tracking|status|shipped|arrive|arrived|late)\b/.test(t) && (ORDER.test(text) || /\border\b/.test(t))) {
    return 'order_status';
  }
  return 'faq';
}

export function extractOrderNumber(text: string): string | null {
  return ORDER.exec(text)?.[1] ?? null;
}

export function extractEmail(text: string): string | null {
  return EMAIL.exec(text)?.[0] ?? null;
}

const SENTIMENT_RANK: Record<Sentiment, number> = { positive: 0, neutral: 1, frustrated: 2, angry: 3 };

function say(ctx: ToolContext, text: string): void {
  ctx.emit({ kind: 'message', text });
}

function think(ctx: ToolContext, text: string): void {
  ctx.emit({ kind: 'reasoning', source: 'planner', text });
}

function truncate(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text;
}

const VERIFY_SUGGESTIONS = {
  order_status: ['maya.chen@example.com', 'maya@example.org'],
  subscription_change: ['maya.chen@example.com, order #1042'],
  return_request: ['Order #1038, maya.chen@example.com'],
  refund_request: ['maya.chen@example.com'],
} as Partial<Record<Intent, string[]>>;

/* ------------------------------------------------------------------ entry points */

export async function runDemoTurn(ctx: ToolContext, message: string, opts: PlannerOptions): Promise<string[]> {
  const s = ctx.session;
  const sentiment = detectSentiment(message);
  let intent = detectIntent(message);
  const email = extractEmail(message);
  const orderNumber = extractOrderNumber(message);
  // Keep the strongest sentiment seen in the conversation for the handoff summary.
  if (SENTIMENT_RANK[sentiment] > SENTIMENT_RANK[s.sentiment]) s.sentiment = sentiment;

  // A message that only carries the details we asked for continues the previous intent.
  const awaiting = s.planner.awaiting;
  if (awaiting && (intent === 'faq' || intent === awaiting.intent) && (email || orderNumber)) {
    intent = awaiting.intent;
  }
  s.lastIntent = intent;

  think(ctx, `Intent: ${intent.replace('_', ' ')} · sentiment: ${sentiment}${orderNumber ? ` · order #${orderNumber}` : ''}${email ? ' · email provided' : ''}`);
  await opts.delay(380);

  const escalate = sentiment === 'angry' || intent === 'human_request';
  ctx.emit({
    kind: 'guardrail',
    name: 'escalation_policy',
    passed: !escalate,
    detail: escalate
      ? intent === 'human_request'
        ? 'Customer asked for a person. Route to a human'
        : 'Strong negative sentiment. Route to a human with context'
      : 'No escalation signals',
  });
  await opts.delay(260);

  if (escalate) {
    return escalateToHuman(ctx, message, intent === 'human_request' && sentiment !== 'angry' ? 'customer_requested' : 'customer_upset', opts, orderNumber);
  }

  switch (intent) {
    case 'order_status':
      return orderStatus(ctx, message, orderNumber ?? awaiting?.orderNumber ?? null, email, opts);
    case 'subscription_change':
      return subscriptionChange(ctx, message, orderNumber, email, opts);
    case 'return_request':
      return returnRequest(ctx, message, orderNumber ?? awaiting?.orderNumber ?? null, email, opts);
    case 'refund_request':
      return refundRequest(ctx, message, orderNumber ?? awaiting?.orderNumber ?? null, email, opts);
    default:
      return faq(ctx, message, opts);
  }
}

export async function runDemoApproval(
  ctx: ToolContext,
  approvalId: string,
  decision: 'approved' | 'rejected',
  opts: PlannerOptions,
): Promise<string[]> {
  const pending = resolveApproval(ctx.session, approvalId, decision);
  if (!pending) {
    say(ctx, 'That confirmation has expired. Ask me again and I will prepare a fresh one.');
    return SCENARIO_PROMPTS;
  }
  ctx.emit({ kind: 'approval_resolved', approvalId, decision });
  await opts.delay(300);

  if (decision === 'rejected') {
    think(ctx, 'Customer declined the confirm card. Nothing executed.');
    say(ctx, "No problem, I haven't changed anything. Is there something else I can help with?");
    return SCENARIO_PROMPTS;
  }

  const result = await invokeTool(ctx, pending.tool, pending.args);
  await opts.delay(420);

  if (pending.tool === 'update_subscription' && result.executed) {
    const sub = result.subscription as { product: string; nextDelivery: string; skippedDelivery: string | null; status: string; frequencyWeeks: number };
    if (sub.skippedDelivery) {
      say(ctx, `Done. The ${fmtDate(sub.skippedDelivery)} delivery is skipped, and your next ${sub.product} ships ${fmtDate(sub.nextDelivery)}. Nothing else changes.`);
    } else if (sub.status === 'paused') {
      say(ctx, `Done. Your subscription is paused and resumes on ${fmtDate(sub.nextDelivery)}.`);
    } else {
      say(ctx, `Done. Your subscription now ships every ${sub.frequencyWeeks} weeks.`);
    }
  } else if (pending.tool === 'start_return' && result.executed) {
    say(
      ctx,
      `Your return ${String(result.returnId)} is open. I've emailed a prepaid ParcelPoint label; drop the ${String(result.item)} off at any ParcelPoint location and ${fmtMoney(Number(result.refundAmount))} goes back to your original payment method once it's scanned. Sorry it arrived damaged.`,
    );
  } else {
    say(ctx, `I couldn't complete that: ${String(result.message ?? 'unknown error')}. I'll get a teammate to look at it.`);
  }
  return SCENARIO_PROMPTS;
}

/* ------------------------------------------------------------------ verification */

/**
 * Makes sure an order is verified in this chat. Uses the email the customer already
 * proved earlier in the chat when there is one. Returns null when the turn should end
 * (we asked for details, or handed off after repeated failures).
 */
async function verifyOrder(
  ctx: ToolContext,
  intent: Intent,
  orderNumber: string | null,
  email: string | null,
  opts: PlannerOptions,
  askOrderText: string,
): Promise<{ ok: true; order: Record<string, unknown> } | { ok: false; suggestions: string[] }> {
  const s = ctx.session;
  const knownEmail = email ?? s.verifiedEmail;

  if (!orderNumber) {
    s.planner.awaiting = { intent, need: 'order_number' };
    say(ctx, askOrderText);
    return { ok: false, suggestions: VERIFY_SUGGESTIONS[intent] ?? [] };
  }
  if (!knownEmail) {
    s.planner.awaiting = { intent, need: 'email', orderNumber };
    say(ctx, `I can check order #${orderNumber}. To keep your details safe, what email address did you use when you ordered?`);
    return { ok: false, suggestions: VERIFY_SUGGESTIONS[intent] ?? [] };
  }

  const res = await invokeTool(ctx, 'lookup_order', { orderNumber, email: knownEmail });
  await opts.delay(450);
  if (res.verified) {
    s.planner.awaiting = null;
    return { ok: true, order: res.order as Record<string, unknown> };
  }

  if (Number(res.failedAttempts) >= MAX_VERIFICATION_ATTEMPTS) {
    think(ctx, `Verification failed ${String(res.failedAttempts)} times. Policy: stop retrying and hand off.`);
    await opts.delay(300);
    const suggestions = await handoff(ctx, {
      reason: 'verification_failed',
      intent,
      sentiment: s.sentiment === 'neutral' ? 'frustrated' : s.sentiment,
      summary: `Visitor asked about order #${orderNumber} but the email they gave did not match the order on ${String(res.failedAttempts)} attempts, so no order details were shared.`,
      suggestedNextStep: `Confirm the customer's identity another way (for example the shipping postcode) before discussing order #${orderNumber}.`,
    }, opts);
    say(ctx, "I couldn't match those details to the order, so I've passed this to a teammate who can verify you another way. They'll reply right here in this chat.");
    return { ok: false, suggestions };
  }

  s.planner.awaiting = { intent, need: 'email', orderNumber };
  say(ctx, `That email doesn't match order #${orderNumber}. Could you double-check it? It's usually the one your order confirmation was sent to.`);
  return { ok: false, suggestions: ['maya.chen@example.com'] };
}

/* ------------------------------------------------------------------ scenarios */

async function orderStatus(ctx: ToolContext, _message: string, orderNumber: string | null, email: string | null, opts: PlannerOptions): Promise<string[]> {
  const v = await verifyOrder(ctx, 'order_status', orderNumber, email, opts, "Happy to check. What's your order number? You'll find it in your confirmation email, it starts with #.");
  if (!v.ok) return v.suggestions;
  const order = v.order;
  const number = String(order.number);

  if (order.status === 'processing') {
    say(ctx, `Order #${number} is being roasted and packed now. You'll get a tracking link by email as soon as it ships, usually within one business day.`);
    return SCENARIO_PROMPTS;
  }

  const track = await invokeTool(ctx, 'track_shipment', { orderNumber: number });
  await opts.delay(450);
  if (!track.ok) {
    say(ctx, `I found order #${number}, but ${String(track.message).toLowerCase()}`);
    return SCENARIO_PROMPTS;
  }
  const last = track.lastScan as { location: string; description: string } | null;
  if (track.status === 'delivered') {
    say(ctx, `Order #${number} was delivered${last ? ` (${last.description.toLowerCase()}, ${last.location})` : ''}. If you can't find it, let me know and I'll open a carrier investigation.`);
  } else {
    say(
      ctx,
      `Thanks, you're verified. Order #${number} is with ${String(track.carrier)} and on schedule. Last scan: ${last ? `${last.description.toLowerCase()} (${last.location})` : 'n/a'}. Expected delivery: ${fmtDate(String(track.estimatedDelivery))}. Tracking number ${String(track.trackingNumber)}.`,
    );
  }
  return SCENARIO_PROMPTS;
}

async function subscriptionChange(ctx: ToolContext, message: string, orderNumber: string | null, email: string | null, opts: PlannerOptions): Promise<string[]> {
  const s = ctx.session;
  const original = s.planner.awaiting?.intent === 'subscription_change' && s.planner.awaiting.hint ? s.planner.awaiting.hint : message;
  if (!s.verifiedCustomerId) {
    if (!orderNumber || !(email ?? s.verifiedEmail)) {
      s.planner.awaiting = { intent: 'subscription_change', need: 'verification', hint: original };
      say(ctx, 'I can do that. First I need to confirm it\'s you: what\'s your email address and the number of any recent order?');
      return VERIFY_SUGGESTIONS.subscription_change ?? [];
    }
    const v = await verifyOrder(ctx, 'subscription_change', orderNumber, email, opts, '');
    if (!v.ok) {
      if (s.planner.awaiting) s.planner.awaiting.hint = original;
      return v.suggestions;
    }
  }

  const text = original.toLowerCase();
  const weeks = Number(/(\d+)\s*weeks?/.exec(text)?.[1] ?? NaN);
  const args: UpdateSubscriptionArgs = /pause/.test(text)
    ? { action: 'pause', pauseWeeks: Number.isFinite(weeks) ? weeks : 4, frequencyWeeks: null }
    : /every|frequency/.test(text) && Number.isFinite(weeks)
      ? { action: 'change_frequency', frequencyWeeks: weeks, pauseWeeks: null }
      : { action: 'skip_next', frequencyWeeks: null, pauseWeeks: null };

  return proposeSecureAction(ctx, 'update_subscription', args, opts, 'Here\'s the change. Please confirm it below and I\'ll apply it right away.');
}

function pickItem(message: string, items: { sku: string; name: string }[]): { sku: string; name: string } | null {
  const t = message.toLowerCase();
  const byKeyword = items.find((i) => i.name.toLowerCase().split(/[\s,()]+/).some((w) => w.length > 3 && t.includes(w)));
  if (byKeyword) return byKeyword;
  return items.length === 1 ? (items[0] ?? null) : null;
}

async function returnRequest(ctx: ToolContext, message: string, orderNumber: string | null, email: string | null, opts: PlannerOptions): Promise<string[]> {
  const s = ctx.session;
  // Remember what the customer said they want to return across the verification turn.
  const original = s.planner.awaiting?.intent === 'return_request' && s.planner.awaiting.hint ? s.planner.awaiting.hint : message;

  const v = await verifyOrder(
    ctx,
    'return_request',
    orderNumber,
    email,
    opts,
    s.verifiedEmail
      ? "I'm sorry it arrived like that. Which order was it on? Just the order number is fine."
      : "I'm sorry it arrived like that. I'll set up the return. What's the order number, and the email you ordered with?",
  );
  if (!v.ok) {
    if (s.planner.awaiting) s.planner.awaiting.hint = original;
    // Already verified by email earlier in the chat: the order number alone is enough.
    return s.verifiedEmail && s.planner.awaiting?.need === 'order_number' ? ['It was order #1038'] : v.suggestions;
  }

  const order = v.order as { number: string; items: { sku: string; name: string }[] };
  const item = pickItem(original, order.items);
  if (!item) {
    s.planner.awaiting = null;
    say(ctx, `I found order #${order.number}, but I can't see that item on it. Which order was it on?`);
    return SCENARIO_PROMPTS;
  }
  const t = original.toLowerCase();
  const condition: StartReturnArgs['condition'] = /broken|damaged|cracked|faulty|defective|doesn'?t work|not working/.test(t)
    ? 'damaged'
    : /unopened|sealed/.test(t)
      ? 'unopened'
      : 'changed_mind';
  const args: StartReturnArgs = {
    orderNumber: order.number,
    sku: item.sku,
    reason: condition === 'damaged' ? 'Arrived damaged' : condition === 'unopened' ? 'Unopened, no longer needed' : 'Changed mind',
    condition,
  };
  return proposeSecureAction(ctx, 'start_return', args, opts, `Thanks, I found the ${item.name} on order #${order.number}. Please check the details and confirm to start the return.`);
}

async function refundRequest(ctx: ToolContext, message: string, orderNumber: string | null, email: string | null, opts: PlannerOptions): Promise<string[]> {
  const s = ctx.session;
  const v = await verifyOrder(ctx, 'refund_request', orderNumber, email, opts, 'I can look into that. Which order is it about? Please include the order number.');
  if (!v.ok) {
    if (s.planner.awaiting) s.planner.awaiting.hint = message;
    return v.suggestions;
  }
  const order = v.order as { number: string; items: { sku: string; name: string; price: number; quantity: number }[]; total: number; deliveredAt: string | null };

  const kb = await invokeTool(ctx, 'search_knowledge', { query: 'refund policy stale opened coffee' });
  await opts.delay(400);
  const item = order.items[0]!;
  // Reuse the coded return policy: a quality complaint is handled like a damaged item.
  const check = await precheckReturn(ctx, { orderNumber: order.number, sku: item.sku, reason: 'Quality complaint', condition: 'damaged' });
  ctx.emit({ kind: 'guardrail', name: 'refund_policy', passed: check.ok, detail: check.reason });
  await opts.delay(300);

  const first = (kb.results as { id: string }[])[0];
  if (check.ok) {
    say(ctx, `Order #${order.number} is inside our 30-day quality window, so we can replace the coffee or refund it. Would you like a fresh bag or your money back?`);
    return SCENARIO_PROMPTS;
  }

  const suggestions = await handoff(ctx, {
    reason: 'out_of_policy',
    intent: 'refund_request',
    sentiment: s.sentiment,
    summary: `${s.verifiedEmail ? 'Verified customer' : 'Customer'} wants a full refund of ${fmtMoney(order.total)} for order #${order.number} (${item.quantity} × ${item.name}) because the coffee tasted stale. The order was ${check.reason.toLowerCase()} for quality issues${first ? ` (help center: ${first.id})` : ''}, so the agent could not approve it.`,
    suggestedNextStep: `Decide on a goodwill gesture: policy says no refund, but a replacement bag or a ${fmtMoney(Math.round(order.total * 0.5))} store credit keeps a repeat customer. Ask about the roast date on the bag.`,
  }, opts);
  say(
    ctx,
    `I'm sorry the decaf disappointed you. Order #${order.number} is outside our 30-day quality window, so I can't refund it myself. I've passed it to a teammate with the full details; they can make exceptions and will reply here shortly.`,
  );
  return suggestions;
}

async function faq(ctx: ToolContext, message: string, opts: PlannerOptions): Promise<string[]> {
  const s = ctx.session;
  if (/^\s*(hi|hello|hey|good (morning|afternoon|evening))\b/i.test(message) && message.length < 30) {
    say(ctx, "Hi! I'm the Northwind Roasters assistant. I can track orders, manage your subscription, start returns and answer questions about our coffee.");
    return SCENARIO_PROMPTS;
  }
  if (/^\s*(thanks|thank you|cheers|great|perfect)\b/i.test(message)) {
    say(ctx, 'Anytime. Enjoy the coffee!');
    return SCENARIO_PROMPTS;
  }

  const res = await invokeTool(ctx, 'search_knowledge', { query: message });
  await opts.delay(420);
  const hits = res.results as { id: string; title: string; answer: string; score: number }[];
  const top = hits[0];
  if (top && top.score >= 2) {
    s.unresolvedTurns = 0;
    say(ctx, top.answer);
    return SCENARIO_PROMPTS;
  }

  s.unresolvedTurns += 1;
  think(ctx, `No confident help-center match (best score ${top ? top.score.toFixed(1) : '0'}). Unresolved attempt ${s.unresolvedTurns} of 2.`);
  if (s.unresolvedTurns >= 2) {
    await opts.delay(300);
    const suggestions = await handoff(ctx, {
      reason: 'unresolved',
      intent: 'faq',
      sentiment: s.sentiment,
      summary: `Customer asked a question the help center doesn't cover, twice. Latest message: "${truncate(message, 140)}".`,
      suggestedNextStep: 'Answer the question directly and add a help-center article if it comes up again.',
    }, opts);
    say(ctx, "I don't want to guess on this one, so I've passed it to a teammate. They'll reply right here.");
    return suggestions;
  }
  say(ctx, "I couldn't find that in our help center. Could you rephrase it? I can also help with orders, returns and subscriptions.");
  return SCENARIO_PROMPTS;
}

/* ------------------------------------------------------------------ shared steps */

async function proposeSecureAction(
  ctx: ToolContext,
  tool: 'update_subscription' | 'start_return',
  args: UpdateSubscriptionArgs | StartReturnArgs,
  opts: PlannerOptions,
  lead: string,
): Promise<string[]> {
  ctx.session.planner.awaiting = null;
  const record = args as unknown as Record<string, unknown>;
  const check = await precheckSecureAction(ctx, tool, record);
  ctx.emit({ kind: 'guardrail', name: tool === 'start_return' ? 'return_policy' : 'subscription_policy', passed: check.ok, detail: check.reason });
  await opts.delay(320);
  if (!check.ok) {
    say(ctx, `I can't do that one: ${check.reason.charAt(0).toLowerCase()}${check.reason.slice(1)}.`);
    return SCENARIO_PROMPTS;
  }
  think(ctx, `${tool} is a secure action. Pausing for customer confirmation before executing.`);
  const approval = createApproval(ctx.session, tool, record, check);
  say(ctx, lead);
  ctx.emit({ kind: 'approval_required', approval });
  return [];
}

async function handoff(ctx: ToolContext, args: HandoffArgs, opts: PlannerOptions): Promise<string[]> {
  ctx.session.planner.awaiting = null;
  await invokeTool(ctx, 'handoff_to_human', args);
  await opts.delay(350);
  return [];
}

async function escalateToHuman(
  ctx: ToolContext,
  message: string,
  reason: HandoffArgs['reason'],
  opts: PlannerOptions,
  orderNumber: string | null,
): Promise<string[]> {
  const s = ctx.session;
  const topic = detectIntent(message.replace(HUMAN, ''));
  const about =
    orderNumber && /late|where|arriv|deliver|ship/i.test(message)
      ? `a late delivery for order #${orderNumber}`
      : orderNumber
        ? `order #${orderNumber}`
        : topic === 'subscription_change'
          ? 'their subscription'
          : 'their recent experience';
  const verified = s.verifiedEmail ? `Verified earlier in the chat (${s.verifiedEmail}).` : 'Not verified, so no order details were shared.';
  const extra = /nobody (answers|answered|replies|replied)|no (one|reply|answer)/i.test(message) ? ' They say earlier emails went unanswered.' : '';

  const next =
    orderNumber
      ? `Verify their email, check ParcelPoint tracking for #${orderNumber} and reply with a concrete delivery date. Lead with an apology; consider free shipping on the next order.`
      : 'Acknowledge the frustration, find out what went wrong and offer a concrete fix in the first reply.';

  await handoff(ctx, {
    reason,
    intent: topic === 'faq' ? (orderNumber ? 'order_status' : 'human_request') : topic,
    sentiment: s.sentiment,
    summary: `Customer is ${s.sentiment === 'angry' ? 'angry' : 'asking for a person'} about ${about}${reason === 'customer_upset' && HUMAN.test(message) ? ' and asked for a real person' : ''}.${extra} ${verified}`,
    suggestedNextStep: next,
  }, opts);
  say(
    ctx,
    reason === 'customer_upset'
      ? "I'm really sorry, that's not the experience we want you to have. I've handed this to a teammate with everything you've told me, so you won't need to repeat yourself. They'll reply right here, usually within 15 minutes."
      : "Of course. I've passed our conversation to a teammate; they'll reply right here, usually within 15 minutes.",
  );
  return [];
}
