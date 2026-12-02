import express, { type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { MetaResponse, Mode, TicketStatus, TraceEvent } from '../shared/types.js';
import { InMemoryStore, InMemoryTickets } from './data/repository.js';
import { LIVE_MODEL } from './agent/liveAgent.js';
import { handleApproval, handleCustomerMessage, type RunDeps } from './agent/runtime.js';
import { SessionStore } from './agent/session.js';

const PORT = Number(process.env.PORT ?? 8787);
const store = new InMemoryStore();
const tickets = new InMemoryTickets();
const sessions = new SessionStore();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const deps: RunDeps = { store, tickets, planner: { delay: sleep } };

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

/**
 * Picks the mode for one request. A key pasted in the UI arrives in the
 * x-openai-key header, is used for this request only and is never stored or logged.
 */
function resolveMode(req: Request): { mode: Mode; apiKey?: string } {
  const header = req.header('x-openai-key')?.trim();
  if (req.header('x-agent-mode') === 'demo') return { mode: 'demo' };
  if (header) return { mode: 'live', apiKey: header };
  if (process.env.OPENAI_API_KEY) return { mode: 'live' };
  return { mode: 'demo' };
}

function streamTo(res: Response): (e: TraceEvent) => void {
  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  return (e) => {
    if (!res.writableEnded) res.write(`${JSON.stringify(e)}\n`);
  };
}

const chatBody = z.object({ sessionId: z.string().min(8).max(64), message: z.string().trim().min(1).max(2000) });
const approvalBody = z.object({ sessionId: z.string().min(8).max(64), decision: z.enum(['approved', 'rejected']) });
const replyBody = z.object({ text: z.string().trim().min(1).max(2000), author: z.string().trim().min(1).max(60).default('Sam from Northwind') });
const statusBody = z.object({ status: z.enum(['open', 'pending_customer', 'resolved']) });

app.get('/api/meta', (_req, res) => {
  const body: MetaResponse = { serverHasKey: !!process.env.OPENAI_API_KEY, model: LIVE_MODEL };
  res.json(body);
});

app.post('/api/chat', async (req, res) => {
  const parsed = chatBody.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'sessionId and message are required' });
  const session = sessions.getOrCreate(parsed.data.sessionId);
  const write = streamTo(res);
  await handleCustomerMessage({ session, write, ...resolveMode(req) }, deps, parsed.data.message);
  res.end();
});

app.post('/api/approvals/:id', async (req, res) => {
  const parsed = approvalBody.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'sessionId and decision are required' });
  const session = sessions.get(parsed.data.sessionId);
  if (!session) return void res.status(404).json({ error: 'Unknown session' });
  const write = streamTo(res);
  await handleApproval({ session, write, ...resolveMode(req) }, deps, req.params.id, parsed.data.decision);
  res.end();
});

/** Messages a human teammate sent from the inbox, polled by the chat widget. */
app.get('/api/sessions/:id/human-messages', (req, res) => {
  const session = sessions.get(req.params.id);
  res.json({ messages: session?.humanMessages ?? [] });
});

app.get('/api/tickets', async (_req, res) => {
  res.json({ tickets: await tickets.list() });
});

app.get('/api/tickets/:id', async (req, res) => {
  const t = await tickets.get(req.params.id);
  if (!t) return void res.status(404).json({ error: 'Ticket not found' });
  res.json({ ticket: t });
});

app.post('/api/tickets/:id/reply', async (req, res) => {
  const parsed = replyBody.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Reply text is required' });
  const t = await tickets.get(req.params.id);
  if (!t) return void res.status(404).json({ error: 'Ticket not found' });
  const at = new Date().toISOString();
  const ticket = await tickets.appendTranscript(t.id, { role: 'human', text: parsed.data.text, author: parsed.data.author, at });
  const session = sessions.get(t.sessionId);
  if (session) {
    session.transcript.push({ role: 'human', text: parsed.data.text, author: parsed.data.author, at });
    session.humanMessages.push({ id: `hm_${session.humanMessages.length + 1}`, text: parsed.data.text, author: parsed.data.author, at });
  }
  res.json({ ticket });
});

app.post('/api/tickets/:id/status', async (req, res) => {
  const parsed = statusBody.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Invalid status' });
  try {
    res.json({ ticket: await tickets.setStatus(req.params.id, parsed.data.status as TicketStatus) });
  } catch {
    res.status(404).json({ error: 'Ticket not found' });
  }
});

app.post('/api/reset', (_req, res) => {
  store.reset();
  tickets.reset();
  sessions.clear();
  res.json({ ok: true });
});

// Production: serve the built frontend from the same origin.
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../dist');
if (process.env.NODE_ENV === 'production' && existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.listen(PORT, (err?: Error) => {
  if (err) {
    console.error(`[api] could not start on port ${PORT}: ${err.message}`);
    process.exit(1);
  }
  const mode = process.env.OPENAI_API_KEY ? `live (${LIVE_MODEL})` : 'demo (no OPENAI_API_KEY on the server)';
  console.log(`[api] listening on http://localhost:${PORT} · default mode: ${mode}`);
});
