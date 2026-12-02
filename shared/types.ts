// Types shared by the server (agent runtime) and the browser (chat, trace, inbox).
// The trace event format is identical in live mode and demo mode.

export type Mode = 'live' | 'demo';

export type Sentiment = 'positive' | 'neutral' | 'frustrated' | 'angry';

export type Intent =
  | 'order_status'
  | 'subscription_change'
  | 'return_request'
  | 'refund_request'
  | 'faq'
  | 'human_request'
  | 'unknown';

export type ToolName =
  | 'search_knowledge'
  | 'lookup_order'
  | 'track_shipment'
  | 'update_subscription'
  | 'start_return'
  | 'handoff_to_human';

export const SECURE_TOOLS: readonly ToolName[] = ['update_subscription', 'start_return'];

export interface ApprovalDetail {
  label: string;
  value: string;
}

/** A secure action waiting for the customer to confirm it in the chat. */
export interface PendingApproval {
  id: string;
  tool: ToolName;
  args: Record<string, unknown>;
  title: string;
  details: ApprovalDetail[];
  confirmLabel: string;
}

interface TraceBase {
  /** Unique event id. */
  id: string;
  runId: string;
  /** Milliseconds since the run started. */
  t: number;
}

export type TraceEvent = TraceBase &
  (
    | { kind: 'run_started'; mode: Mode; model: string; input: string }
    | { kind: 'reasoning'; source: 'planner' | 'model'; text: string }
    | { kind: 'tool_call'; callId: string; tool: ToolName; args: Record<string, unknown>; secure: boolean }
    | {
        kind: 'tool_result';
        callId: string;
        tool: ToolName;
        ok: boolean;
        result: unknown;
        durationMs: number;
      }
    | { kind: 'guardrail'; name: string; passed: boolean; detail: string }
    | { kind: 'approval_required'; approval: PendingApproval }
    | { kind: 'approval_resolved'; approvalId: string; decision: 'approved' | 'rejected' }
    | { kind: 'handoff'; ticketId: string; reason: string }
    | { kind: 'message'; text: string }
    | { kind: 'run_completed'; durationMs: number; suggestions: string[] }
    | { kind: 'error'; message: string }
  );

export type TraceEventKind = TraceEvent['kind'];

export interface ActionRecord {
  tool: ToolName;
  label: string;
  ok: boolean;
  at: string;
}

export interface TranscriptLine {
  role: 'customer' | 'agent' | 'human';
  text: string;
  at: string;
  author?: string;
}

export type TicketStatus = 'open' | 'pending_customer' | 'resolved';
export type TicketPriority = 'normal' | 'high';

export interface Ticket {
  id: string;
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  status: TicketStatus;
  priority: TicketPriority;
  reason: string;
  customer: { name: string; email: string; verified: boolean };
  intent: Intent;
  sentiment: Sentiment;
  summary: string;
  actionsTaken: ActionRecord[];
  suggestedNextStep: string;
  transcript: TranscriptLine[];
}

export interface MetaResponse {
  serverHasKey: boolean;
  model: string;
}

export interface HumanMessage {
  id: string;
  text: string;
  author: string;
  at: string;
}
