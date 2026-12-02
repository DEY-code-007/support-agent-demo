import { randomUUID } from 'node:crypto';
import type {
  ActionRecord,
  HumanMessage,
  Intent,
  PendingApproval,
  Sentiment,
  ToolName,
  TraceEvent,
  TranscriptLine,
} from '../../shared/types.js';
import type { StoreRepository, TicketRepository } from '../data/repository.js';

/** What the demo planner is waiting for from the customer. */
export interface PlannerMemory {
  awaiting: null | {
    intent: Intent;
    need: 'order_number' | 'email' | 'verification';
    orderNumber?: string;
    hint?: string;
  };
}

export interface StoredApproval extends PendingApproval {
  argsKey: string;
}

export interface Session {
  id: string;
  createdAt: string;
  transcript: TranscriptLine[];
  verifiedCustomerId: string | null;
  verifiedEmail: string | null;
  verifiedOrders: string[];
  failedVerifications: number;
  unresolvedTurns: number;
  actions: ActionRecord[];
  pendingApprovals: Map<string, StoredApproval>;
  /** Approval keys (tool + exact args) the customer confirmed and that have not been used yet. */
  grantedApprovals: Set<string>;
  sentiment: Sentiment;
  lastIntent: Intent;
  ticketId: string | null;
  planner: PlannerMemory;
  /** Live-mode conversation memory (SDK input items) and a paused run waiting for approval. */
  live: { history: unknown[]; pausedRun: unknown | null };
  humanMessages: HumanMessage[];
  /**
   * Where trace events of the run in progress go. Tool contexts forward to it, so a run
   * paused for approval and resumed in a later HTTP request streams to the new response.
   */
  sink: Emit | null;
}

export type TraceInput = TraceEvent extends infer E
  ? E extends TraceEvent
    ? Omit<E, 'id' | 'runId' | 't'>
    : never
  : never;

export type Emit = (event: TraceInput) => void;

export interface ToolContext {
  session: Session;
  store: StoreRepository;
  tickets: TicketRepository;
  emit: Emit;
}

export function createSession(id: string = randomUUID()): Session {
  return {
    id,
    createdAt: new Date().toISOString(),
    transcript: [],
    verifiedCustomerId: null,
    verifiedEmail: null,
    verifiedOrders: [],
    failedVerifications: 0,
    unresolvedTurns: 0,
    actions: [],
    pendingApprovals: new Map(),
    grantedApprovals: new Set(),
    sentiment: 'neutral',
    lastIntent: 'unknown',
    ticketId: null,
    planner: { awaiting: null },
    live: { history: [], pausedRun: null },
    humanMessages: [],
    sink: null,
  };
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined && v !== null)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, stable(v)]),
    );
  }
  return value;
}

/** An approval is bound to the exact tool and arguments the customer saw on the confirm card. */
export function approvalKey(tool: ToolName, args: Record<string, unknown>): string {
  return `${tool}:${JSON.stringify(stable(args))}`;
}

export function recordAction(session: Session, tool: ToolName, label: string, ok: boolean): void {
  session.actions.push({ tool, label, ok, at: new Date().toISOString() });
}

/** In-memory session registry. In production this would live in Redis with a TTL. */
export class SessionStore {
  private sessions = new Map<string, Session>();

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  getOrCreate(id: string): Session {
    let s = this.sessions.get(id);
    if (!s) {
      s = createSession(id);
      this.sessions.set(id, s);
    }
    return s;
  }

  clear(): void {
    this.sessions.clear();
  }
}
