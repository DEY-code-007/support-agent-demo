import { useEffect, useRef } from 'react';
import {
  CircleAlert,
  CircleCheck,
  CircleX,
  Hand,
  LockKeyhole,
  MessageSquareText,
  ShieldCheck,
  ShieldX,
  Sparkles,
  UserRoundCheck,
  Wrench,
} from 'lucide-react';
import type { Mode, PendingApproval, ToolName, TraceEvent } from '../../shared/types';
import { humanize, seconds } from '../lib/format';

export interface Run {
  runId: string;
  input: string;
  mode: Mode;
  model: string;
  events: TraceEvent[];
  done: boolean;
  durationMs?: number;
}

type Guard = { id: string; t: number; name: string; passed: boolean; detail: string };

type Step =
  | { kind: 'reasoning'; id: string; t: number; source: 'planner' | 'model'; text: string }
  | { kind: 'guardrail'; id: string; t: number; guard: Guard }
  | {
      kind: 'tool';
      id: string;
      t: number;
      tool: ToolName;
      args: Record<string, unknown>;
      secure: boolean;
      guards: Guard[];
      result?: { ok: boolean; value: unknown; durationMs: number };
    }
  | { kind: 'approval'; id: string; t: number; approval: PendingApproval }
  | { kind: 'decision'; id: string; t: number; decision: 'approved' | 'rejected' }
  | { kind: 'handoff'; id: string; t: number; ticketId: string; reason: string }
  | { kind: 'message'; id: string; t: number; text: string }
  | { kind: 'error'; id: string; t: number; message: string };

/** Folds the flat event stream into steps; guardrails raised inside a tool attach to it. */
function toSteps(events: TraceEvent[]): Step[] {
  const steps: Step[] = [];
  const open = new Map<string, Extract<Step, { kind: 'tool' }>>();
  let current: Extract<Step, { kind: 'tool' }> | null = null;
  for (const e of events) {
    switch (e.kind) {
      case 'reasoning':
        steps.push({ kind: 'reasoning', id: e.id, t: e.t, source: e.source, text: e.text });
        break;
      case 'tool_call': {
        const step: Extract<Step, { kind: 'tool' }> = { kind: 'tool', id: e.id, t: e.t, tool: e.tool, args: e.args, secure: e.secure, guards: [] };
        open.set(e.callId, step);
        current = step;
        steps.push(step);
        break;
      }
      case 'tool_result': {
        const step = open.get(e.callId);
        if (step) step.result = { ok: e.ok, value: e.result, durationMs: e.durationMs };
        open.delete(e.callId);
        if (current === step) current = null;
        break;
      }
      case 'guardrail': {
        const guard = { id: e.id, t: e.t, name: e.name, passed: e.passed, detail: e.detail };
        if (current) current.guards.push(guard);
        else steps.push({ kind: 'guardrail', id: e.id, t: e.t, guard });
        break;
      }
      case 'approval_required':
        steps.push({ kind: 'approval', id: e.id, t: e.t, approval: e.approval });
        break;
      case 'approval_resolved':
        steps.push({ kind: 'decision', id: e.id, t: e.t, decision: e.decision });
        break;
      case 'handoff':
        steps.push({ kind: 'handoff', id: e.id, t: e.t, ticketId: e.ticketId, reason: e.reason });
        break;
      case 'message':
        steps.push({ kind: 'message', id: e.id, t: e.t, text: e.text });
        break;
      case 'error':
        steps.push({ kind: 'error', id: e.id, t: e.t, message: e.message });
        break;
      default:
        break;
    }
  }
  return steps;
}

function formatValue(v: unknown): string {
  if (v === null) return 'null';
  if (typeof v === 'string') return `"${v}"`;
  return JSON.stringify(v);
}

function Args({ args }: { args: Record<string, unknown> }) {
  const entries = Object.entries(args);
  if (!entries.length) return null;
  return (
    <dl className="kv">
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd className={v === null ? 'is-null' : undefined}>{formatValue(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

function GuardRow({ g }: { g: Guard }) {
  return (
    <div className={`guard ${g.passed ? 'guard-pass' : 'guard-fail'}`}>
      {g.passed ? <ShieldCheck size={14} strokeWidth={2} aria-hidden /> : <ShieldX size={14} strokeWidth={2} aria-hidden />}
      <code>{g.name}</code>
      <span className="guard-verdict">{g.passed ? (g.name === 'escalation_policy' ? 'clear' : 'pass') : g.name === 'escalation_policy' ? 'escalate' : 'blocked'}</span>
      <span className="guard-detail">{g.detail}</span>
    </div>
  );
}

function StepView({ step, onOpenTicket }: { step: Step; onOpenTicket: (id: string) => void }) {
  switch (step.kind) {
    case 'reasoning':
      return (
        <div className="step-body">
          <p className="step-label">
            <Sparkles size={14} strokeWidth={2} aria-hidden /> {step.source === 'planner' ? 'Plan' : 'Model'}
          </p>
          <p className="step-text muted">{step.text}</p>
        </div>
      );
    case 'guardrail':
      return (
        <div className="step-body">
          <GuardRow g={step.guard} />
        </div>
      );
    case 'tool': {
      const r = step.result;
      return (
        <div className={`step-body tool ${step.secure ? 'tool-secure' : ''}`}>
          <div className="tool-head">
            <Wrench size={14} strokeWidth={2} aria-hidden />
            <code className="tool-name">{step.tool}</code>
            {step.secure && (
              <span className="badge badge-secure">
                <LockKeyhole size={11} strokeWidth={2.25} aria-hidden /> secure
              </span>
            )}
            <span className="tool-status">
              {!r && <span className="spinner" aria-label="Running" />}
              {r && (
                <>
                  <span className={`badge ${r.ok ? 'badge-ok' : 'badge-fail'}`}>{r.ok ? 'ok' : 'not ok'}</span>
                  <span className="num">{r.durationMs} ms</span>
                </>
              )}
            </span>
          </div>
          <Args args={step.args} />
          {step.guards.length > 0 && (
            <div className="tool-guards">
              {step.guards.map((g) => (
                <GuardRow key={g.id} g={g} />
              ))}
            </div>
          )}
          {r && (
            <details className="result">
              <summary>Result</summary>
              <pre>{JSON.stringify(r.value, null, 2)}</pre>
            </details>
          )}
        </div>
      );
    }
    case 'approval':
      return (
        <div className="step-body approval-step">
          <p className="step-label warn">
            <Hand size={14} strokeWidth={2} aria-hidden /> Paused for customer confirmation
          </p>
          <p className="step-text">
            <code>{step.approval.tool}</code> · {step.approval.title}
          </p>
          <Args args={step.approval.args} />
        </div>
      );
    case 'decision':
      return (
        <div className="step-body">
          <p className={`step-label ${step.decision === 'approved' ? 'ok' : 'bad'}`}>
            <UserRoundCheck size={14} strokeWidth={2} aria-hidden /> Customer {step.decision === 'approved' ? 'confirmed' : 'declined'}
          </p>
        </div>
      );
    case 'handoff':
      return (
        <div className="step-body">
          <p className="step-label accent">
            <CircleAlert size={14} strokeWidth={2} aria-hidden /> Handed off to a human
          </p>
          <p className="step-text">
            {humanize(step.reason)} ·{' '}
            <button type="button" className="link-btn" onClick={() => onOpenTicket(step.ticketId)}>
              open {step.ticketId} in inbox
            </button>
          </p>
        </div>
      );
    case 'message':
      return (
        <div className="step-body">
          <p className="step-label">
            <MessageSquareText size={14} strokeWidth={2} aria-hidden /> Reply to customer
          </p>
          <blockquote className="final">{step.text}</blockquote>
        </div>
      );
    case 'error':
      return (
        <div className="step-body">
          <p className="step-label bad">
            <CircleX size={14} strokeWidth={2} aria-hidden /> Error
          </p>
          <p className="step-text">{step.message}</p>
        </div>
      );
  }
}

const LEGEND: [string, string][] = [
  ['Plan', 'what the agent decided to do and why'],
  ['Tool calls', 'arguments, result and timing for each call'],
  ['Guardrails', 'checks enforced in code, pass or blocked'],
  ['Confirmations', 'secure actions pause until the customer says yes'],
];

export function TracePane({ runs, busy, mode, onOpenTicket }: { runs: Run[]; busy: boolean; mode: Mode; onOpenTicket: (id: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const eventCount = runs.reduce((n, r) => n + r.events.length, 0);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [eventCount]);

  const toolCalls = runs.reduce((n, r) => n + r.events.filter((e) => e.kind === 'tool_call').length, 0);

  return (
    <div className="trace">
      <div className="pane-head">
        <div className="pane-title">
          <h2>Agent trace</h2>
          <p>
            {runs.length === 0
              ? 'Every step, as it happens'
              : `${runs.length} ${runs.length === 1 ? 'run' : 'runs'} · ${toolCalls} tool ${toolCalls === 1 ? 'call' : 'calls'}`}
          </p>
        </div>
        <span className={`live-dot ${busy ? 'is-on' : ''}`} aria-live="polite">
          {busy ? 'Running' : 'Idle'}
        </span>
      </div>
      <div className="trace-scroll" ref={scroller}>
        {runs.length === 0 ? (
          <div className="trace-empty">
            <h3>Nothing traced yet</h3>
            <p>Send a message in the chat. Each step the agent takes shows up here while it runs.</p>
            <dl className="legend">
              {LEGEND.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            <p className="trace-empty-mode">
              {mode === 'demo'
                ? 'Demo mode: a scripted planner drives the same tools and guardrails the live agent uses.'
                : 'Live mode: the OpenAI Agents SDK picks the tools.'}
            </p>
          </div>
        ) : (
          runs.map((run, i) => {
            const steps = toSteps(run.events);
            return (
              <article key={run.runId} className="run">
                <header className="run-head">
                  <span className="run-index num">#{i + 1}</span>
                  <p className="run-input" title={run.input}>
                    {run.input}
                  </p>
                  <span className="run-meta">
                    <span className="num">{run.done && run.durationMs !== undefined ? seconds(run.durationMs) : '…'}</span>
                    {run.done ? <CircleCheck size={14} strokeWidth={2} aria-label="Finished" /> : <span className="spinner" aria-label="Running" />}
                  </span>
                </header>
                <ol className="steps">
                  {steps.map((step) => (
                    <li key={step.id} className={`step step-${step.kind}${step.kind === 'guardrail' && !step.guard.passed ? ' is-flagged' : ''}`}>
                      <span className="step-time num">+{seconds(step.t)}</span>
                      <span className="step-node" aria-hidden />
                      <StepView step={step} onOpenTicket={onOpenTicket} />
                    </li>
                  ))}
                </ol>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
