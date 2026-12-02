import type { HumanMessage, MetaResponse, Ticket, TicketStatus, TraceEvent } from '../../shared/types';

export interface RunAuth {
  apiKey: string | null;
  forceDemo: boolean;
}

function headers(auth: RunAuth): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth.forceDemo) h['x-agent-mode'] = 'demo';
  else if (auth.apiKey) h['x-openai-key'] = auth.apiKey; // per request, never persisted
  return h;
}

/** POSTs and reads the NDJSON trace stream, calling onEvent for each event as it arrives. */
async function stream(url: string, body: unknown, auth: RunAuth, onEvent: (e: TraceEvent) => void): Promise<void> {
  const res = await fetch(url, { method: 'POST', headers: headers(auth), body: JSON.stringify(body) });
  if (!res.ok || !res.body) throw new Error(`Request failed (${res.status})`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) onEvent(JSON.parse(line) as TraceEvent);
      nl = buffer.indexOf('\n');
    }
  }
}

export const api = {
  meta: async (): Promise<MetaResponse> => (await fetch('/api/meta')).json() as Promise<MetaResponse>,
  chat: (sessionId: string, message: string, auth: RunAuth, onEvent: (e: TraceEvent) => void) =>
    stream('/api/chat', { sessionId, message }, auth, onEvent),
  decide: (sessionId: string, approvalId: string, decision: 'approved' | 'rejected', auth: RunAuth, onEvent: (e: TraceEvent) => void) =>
    stream(`/api/approvals/${encodeURIComponent(approvalId)}`, { sessionId, decision }, auth, onEvent),
  tickets: async (): Promise<Ticket[]> => ((await (await fetch('/api/tickets')).json()) as { tickets: Ticket[] }).tickets,
  reply: async (id: string, text: string, author: string): Promise<Ticket> => {
    const res = await fetch(`/api/tickets/${encodeURIComponent(id)}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, author }),
    });
    if (!res.ok) throw new Error('Reply failed');
    return ((await res.json()) as { ticket: Ticket }).ticket;
  },
  setStatus: async (id: string, status: TicketStatus): Promise<Ticket> => {
    const res = await fetch(`/api/tickets/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (!res.ok) throw new Error('Status change failed');
    return ((await res.json()) as { ticket: Ticket }).ticket;
  },
  humanMessages: async (sessionId: string): Promise<HumanMessage[]> =>
    ((await (await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/human-messages`)).json()) as { messages: HumanMessage[] }).messages,
  reset: async (): Promise<void> => {
    await fetch('/api/reset', { method: 'POST' });
  },
};
