import { randomUUID } from 'node:crypto';
import type { Mode, TraceEvent } from '../../shared/types.js';
import type { StoreRepository, TicketRepository } from '../data/repository.js';
import { runDemoApproval, runDemoTurn, type PlannerOptions } from './demoPlanner.js';
import { LIVE_MODEL, runLiveApproval, runLiveTurn } from './liveAgent.js';
import type { Session, ToolContext, TraceInput } from './session.js';

export interface RunDeps {
  store: StoreRepository;
  tickets: TicketRepository;
  planner: PlannerOptions;
}

export interface RunRequest {
  session: Session;
  mode: Mode;
  apiKey?: string;
  write: (event: TraceEvent) => void;
}

function scrub(message: string, apiKey: string | undefined): string {
  let out = message;
  if (apiKey) out = out.split(apiKey).join('[redacted]');
  return out.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-[redacted]');
}

/**
 * Runs one unit of agent work (a customer turn or a confirm-card decision) and streams
 * trace events. Same envelope for both modes: run_started → … → run_completed.
 */
async function execute(
  req: RunRequest,
  deps: RunDeps,
  input: string,
  work: (ctx: ToolContext) => Promise<string[]>,
): Promise<void> {
  const { session, mode, apiKey } = req;
  const runId = `run_${randomUUID().slice(0, 8)}`;
  const started = performance.now();
  let seq = 0;

  const sink = (e: TraceInput) => {
    const event = { ...e, id: `${runId}_${++seq}`, runId, t: Math.round(performance.now() - started) } as TraceEvent;
    if (event.kind === 'message') {
      const line = { role: 'agent' as const, text: event.text, at: new Date().toISOString() };
      session.transcript.push(line);
      if (session.ticketId) void deps.tickets.appendTranscript(session.ticketId, line).catch(() => undefined);
    }
    req.write(event);
  };
  session.sink = sink;
  const ctx: ToolContext = { session, store: deps.store, tickets: deps.tickets, emit: (e) => session.sink?.(e) };

  sink({ kind: 'run_started', mode, model: mode === 'live' ? LIVE_MODEL : 'local planner', input });
  let suggestions: string[] = [];
  try {
    suggestions = await work(ctx);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    sink({ kind: 'error', message: scrub(raw, apiKey) });
    sink({ kind: 'message', text: "Sorry, something went wrong on my side. Please try again in a moment." });
  }
  sink({ kind: 'run_completed', durationMs: Math.round(performance.now() - started), suggestions });
  if (session.sink === sink) session.sink = null;
}

export async function handleCustomerMessage(req: RunRequest, deps: RunDeps, message: string): Promise<void> {
  const { session } = req;
  const line = { role: 'customer' as const, text: message, at: new Date().toISOString() };
  session.transcript.push(line);

  // Once a human owns the conversation, the agent stops answering and forwards messages.
  if (session.ticketId) {
    const ticket = await deps.tickets.get(session.ticketId);
    if (ticket && ticket.status !== 'resolved') {
      await deps.tickets.appendTranscript(ticket.id, line);
      return execute(req, deps, message, async (ctx) => {
        ctx.emit({ kind: 'reasoning', source: 'planner', text: `A teammate owns this conversation (${ticket.id}). Message forwarded to the ticket; the agent stays quiet.` });
        return [];
      });
    }
    session.ticketId = null;
  }

  return execute(req, deps, message, (ctx) =>
    req.mode === 'live' ? runLiveTurn(ctx, message, req.apiKey) : runDemoTurn(ctx, message, deps.planner),
  );
}

export async function handleApproval(
  req: RunRequest,
  deps: RunDeps,
  approvalId: string,
  decision: 'approved' | 'rejected',
): Promise<void> {
  const label = decision === 'approved' ? 'Customer confirmed the action' : 'Customer declined the action';
  return execute(req, deps, label, (ctx) =>
    req.mode === 'live'
      ? runLiveApproval(ctx, approvalId, decision, req.apiKey)
      : runDemoApproval(ctx, approvalId, decision, deps.planner),
  );
}
