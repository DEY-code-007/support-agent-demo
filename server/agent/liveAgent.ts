// Live mode: the real agent, built on the OpenAI Agents SDK (@openai/agents).
// Tools are the same implementations demo mode uses. Secure actions use the SDK's
// human-in-the-loop approvals (needsApproval → run pauses → interruptions →
// state.approve/reject → resume), and the tool code additionally refuses to run
// without a matching customer confirmation (defense in depth).

import {
  Agent,
  OpenAIProvider,
  RunState,
  Runner,
  extractAllTextOutput,
  getDefaultModel,
  tool,
  user,
  type AgentInputItem,
  type RunToolApprovalItem,
  type StreamedRunResult,
} from '@openai/agents';
import type { ToolName } from '../../shared/types.js';
import { createApproval, invokeTool, precheckSecureAction, resolveApproval } from '../tools/impl.js';
import { toolDescriptions, toolSchemas } from '../tools/schemas.js';
import { SCENARIO_PROMPTS } from './demoPlanner.js';
import type { ToolContext } from './session.js';

export const LIVE_MODEL = process.env.OPENAI_MODEL || getDefaultModel();

const INSTRUCTIONS = `You are the customer support agent for Northwind Roasters, a specialty coffee shop on Shopify.
You chat with customers in the storefront widget. Be warm, brief and concrete: 1-3 short sentences, no markdown headings, no lists unless asked.

Rules:
- Policy questions (shipping, returns, subscriptions, grind options, freshness): call search_knowledge first and answer only from what it returns.
- Order questions: you need the order number AND the email used for the order. Ask for whichever is missing, then call lookup_order. Never reveal order details that lookup_order did not return.
- If lookup_order returns verified=false, ask the customer to double-check. After 2 failed attempts, call handoff_to_human with reason "verification_failed".
- Use track_shipment only for an order lookup_order verified in this chat.
- update_subscription and start_return are secure actions. Call them directly with the exact arguments; the customer gets a confirm card and the action only runs if they confirm. Do not ask "shall I proceed?" in text first. If a tool returns status "refused", explain the reason plainly.
- Call handoff_to_human when the customer is angry or asks for a person, when the request is outside policy (for example a refund outside the return window), or when you could not resolve the issue after 2 attempts. Write a summary a teammate can act on without reading the chat, and one concrete suggested next step. Then tell the customer a teammate will reply in this chat.
- Never invent orders, tracking numbers, dates, prices or policies.`;

function buildTools() {
  return [
    tool({
      name: 'search_knowledge',
      description: toolDescriptions.search_knowledge,
      parameters: toolSchemas.search_knowledge,
      execute: (input, rc, details) => invokeTool((rc!.context as ToolContext), 'search_knowledge', input, details?.toolCall?.callId),
    }),
    tool({
      name: 'lookup_order',
      description: toolDescriptions.lookup_order,
      parameters: toolSchemas.lookup_order,
      execute: (input, rc, details) => invokeTool((rc!.context as ToolContext), 'lookup_order', input, details?.toolCall?.callId),
    }),
    tool({
      name: 'track_shipment',
      description: toolDescriptions.track_shipment,
      parameters: toolSchemas.track_shipment,
      execute: (input, rc, details) => invokeTool((rc!.context as ToolContext), 'track_shipment', input, details?.toolCall?.callId),
    }),
    tool({
      name: 'update_subscription',
      description: toolDescriptions.update_subscription,
      parameters: toolSchemas.update_subscription,
      // Ask the customer only when the action could actually run; a policy refusal
      // executes straight away so the model gets the reason back.
      needsApproval: async (rc, input) => (await precheckSecureAction(rc.context as ToolContext, 'update_subscription', input)).ok,
      execute: (input, rc, details) => invokeTool((rc!.context as ToolContext), 'update_subscription', input, details?.toolCall?.callId),
    }),
    tool({
      name: 'start_return',
      description: toolDescriptions.start_return,
      parameters: toolSchemas.start_return,
      needsApproval: async (rc, input) => (await precheckSecureAction(rc.context as ToolContext, 'start_return', input)).ok,
      execute: (input, rc, details) => invokeTool((rc!.context as ToolContext), 'start_return', input, details?.toolCall?.callId),
    }),
    tool({
      name: 'handoff_to_human',
      description: toolDescriptions.handoff_to_human,
      parameters: toolSchemas.handoff_to_human,
      execute: (input, rc, details) => invokeTool((rc!.context as ToolContext), 'handoff_to_human', input, details?.toolCall?.callId),
    }),
  ];
}

// One agent instance for the process: a paused RunState must resume on the same agent.
export const supportAgent = new Agent<ToolContext>({
  name: 'Northwind support agent',
  instructions: INSTRUCTIONS,
  model: LIVE_MODEL,
  tools: buildTools(),
});

function makeRunner(apiKey: string | undefined): Runner {
  // A per-request provider keeps a pasted key scoped to this request only. SDK tracing
  // export is disabled so the key is never used for anything but the model call.
  return new Runner({ modelProvider: new OpenAIProvider(apiKey ? { apiKey } : {}), tracingDisabled: true });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Stream = StreamedRunResult<ToolContext, Agent<any, any>>;

async function consume(ctx: ToolContext, stream: Stream): Promise<string[]> {
  for await (const event of stream) {
    if (event.type !== 'run_item_stream_event') continue;
    if (event.name === 'message_output_created') {
      const text = extractAllTextOutput([event.item]).trim();
      if (text) ctx.emit({ kind: 'message', text });
    } else if (event.name === 'reasoning_item_created') {
      const raw = event.item.rawItem as { content?: { text?: string }[] };
      const text = (raw.content ?? []).map((c) => c.text ?? '').join(' ').trim();
      if (text) ctx.emit({ kind: 'reasoning', source: 'model', text });
    }
  }
  await stream.completed;
  if (stream.error) throw stream.error;

  const interruptions = stream.interruptions ?? [];
  if (interruptions.length > 0) {
    for (const item of interruptions) await announceApproval(ctx, item);
    ctx.session.live.pausedRun = stream.state;
    return [];
  }
  ctx.session.live.pausedRun = null;
  ctx.session.live.history = stream.history;
  return ctx.session.ticketId ? [] : SCENARIO_PROMPTS;
}

async function announceApproval(ctx: ToolContext, item: RunToolApprovalItem): Promise<void> {
  const name = item.name as ToolName;
  const callId = (item.rawItem as { callId?: string }).callId ?? `call_${Date.now()}`;
  const args = toolSchemas[name].parse(JSON.parse(item.arguments ?? '{}')) as Record<string, unknown>;
  const check = await precheckSecureAction(ctx, name, args);
  ctx.emit({ kind: 'guardrail', name: name === 'start_return' ? 'return_policy' : 'subscription_policy', passed: check.ok, detail: check.reason });
  ctx.emit({ kind: 'reasoning', source: 'model', text: `${name} is a secure action. Run paused for customer confirmation.` });
  ctx.emit({ kind: 'approval_required', approval: createApproval(ctx.session, name, args, check, callId) });
}

export async function runLiveTurn(ctx: ToolContext, message: string, apiKey: string | undefined): Promise<string[]> {
  const s = ctx.session;
  if (s.live.pausedRun) {
    // The customer moved on without answering the confirm card: drop the paused turn.
    s.live.pausedRun = null;
    s.pendingApprovals.clear();
  }
  const input: AgentInputItem[] = [...(s.live.history as AgentInputItem[]), user(message)];
  const stream = await makeRunner(apiKey).run(supportAgent, input, { stream: true, context: ctx, maxTurns: 12 });
  return consume(ctx, stream);
}

export async function runLiveApproval(
  ctx: ToolContext,
  approvalId: string,
  decision: 'approved' | 'rejected',
  apiKey: string | undefined,
): Promise<string[]> {
  const s = ctx.session;
  const state = s.live.pausedRun as RunState<ToolContext, Agent<any, any>> | null;
  const item = state?.getInterruptions().find((i) => (i.rawItem as { callId?: string }).callId === approvalId);
  if (!state || !item || !resolveApproval(s, approvalId, decision)) {
    ctx.emit({ kind: 'message', text: 'That confirmation has expired. Ask me again and I will prepare a fresh one.' });
    return SCENARIO_PROMPTS;
  }
  ctx.emit({ kind: 'approval_resolved', approvalId, decision });
  if (decision === 'approved') state.approve(item);
  else state.reject(item, { message: 'The customer declined on the confirm card. Nothing was changed.' });
  s.live.pausedRun = null;
  const stream = await makeRunner(apiKey).run(supportAgent, state, { stream: true, maxTurns: 12 });
  return consume(ctx, stream);
}
