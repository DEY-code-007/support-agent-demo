import { useState, type FormEvent } from 'react';
import { ArrowLeft, BadgeCheck, CircleCheck, CircleX, Lightbulb, Send, ShieldQuestion } from 'lucide-react';
import type { Sentiment, Ticket } from '../../shared/types';
import { api } from '../lib/api';
import { clock, humanize, timeAgo } from '../lib/format';

const SENTIMENT_LABEL: Record<Sentiment, string> = {
  positive: 'Positive',
  neutral: 'Neutral',
  frustrated: 'Frustrated',
  angry: 'Angry',
};

const STATUS_LABEL: Record<Ticket['status'], string> = {
  open: 'Open',
  pending_customer: 'Waiting on customer',
  resolved: 'Resolved',
};

function Sent({ s }: { s: Sentiment }) {
  return <span className={`sentiment sentiment-${s}`}>{SENTIMENT_LABEL[s]}</span>;
}

function TicketDetail({ ticket, onBack, onChanged }: { ticket: Ticket; onBack: () => void; onChanged: () => void }) {
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!reply.trim()) return;
    setSending(true);
    setError(null);
    try {
      await api.reply(ticket.id, reply.trim(), 'Sam from Northwind');
      setReply('');
      onChanged();
    } catch {
      setError("Couldn't send. Check that the server is running and try again.");
    } finally {
      setSending(false);
    }
  };

  const toggleResolved = async () => {
    await api.setStatus(ticket.id, ticket.status === 'resolved' ? 'open' : 'resolved');
    onChanged();
  };

  return (
    <div className="ticket">
      <div className="pane-head ticket-head">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back to inbox">
          <ArrowLeft size={17} strokeWidth={1.75} />
        </button>
        <div className="pane-title">
          <h2>
            <span className="num">{ticket.id}</span> · {ticket.customer.name}
          </h2>
          <p>
            {STATUS_LABEL[ticket.status]} · opened {timeAgo(ticket.createdAt)}
          </p>
        </div>
        <button type="button" className="btn btn-small" onClick={toggleResolved}>
          {ticket.status === 'resolved' ? 'Reopen' : 'Resolve'}
        </button>
      </div>

      <div className="ticket-scroll">
        <section className="ticket-section">
          <div className="customer-line">
            {ticket.customer.verified ? (
              <BadgeCheck size={16} strokeWidth={2} className="ok-ink" aria-label="Verified" />
            ) : (
              <ShieldQuestion size={16} strokeWidth={2} className="warn-ink" aria-label="Not verified" />
            )}
            <span>
              <strong>{ticket.customer.name}</strong>
              <span className="muted"> · {ticket.customer.verified ? ticket.customer.email : 'identity not verified'}</span>
            </span>
          </div>
          <dl className="facts">
            <div>
              <dt>Intent</dt>
              <dd>{humanize(ticket.intent)}</dd>
            </div>
            <div>
              <dt>Sentiment</dt>
              <dd>
                <Sent s={ticket.sentiment} />
              </dd>
            </div>
            <div>
              <dt>Priority</dt>
              <dd className={ticket.priority === 'high' ? 'bad-ink' : undefined}>{ticket.priority === 'high' ? 'High' : 'Normal'}</dd>
            </div>
            <div>
              <dt>Why handed off</dt>
              <dd>{ticket.reason}</dd>
            </div>
          </dl>
        </section>

        <section className="ticket-section">
          <h3 className="section-title">AI summary</h3>
          <p className="summary">{ticket.summary}</p>
        </section>

        <section className="ticket-section">
          <h3 className="section-title">Actions already taken</h3>
          {ticket.actionsTaken.length === 0 ? (
            <p className="muted small">None. The agent handed off before taking any action.</p>
          ) : (
            <ul className="actions">
              {ticket.actionsTaken.map((a, i) => (
                <li key={`${a.at}-${i}`}>
                  {a.ok ? <CircleCheck size={15} strokeWidth={2} className="ok-ink" aria-label="Succeeded" /> : <CircleX size={15} strokeWidth={2} className="bad-ink" aria-label="Failed" />}
                  <span>{a.label}</span>
                  <span className="num muted">{clock(a.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="ticket-section next-step">
          <h3 className="section-title">
            <Lightbulb size={14} strokeWidth={2} aria-hidden /> Suggested next step
          </h3>
          <p>{ticket.suggestedNextStep}</p>
        </section>

        <section className="ticket-section">
          <h3 className="section-title">Conversation</h3>
          <ol className="transcript">
            {ticket.transcript.map((l, i) => (
              <li key={`${l.at}-${i}`} className={`line line-${l.role}`}>
                <span className="line-who">{l.role === 'customer' ? 'Customer' : l.role === 'agent' ? 'AI agent' : (l.author ?? 'Teammate')}</span>
                <p>{l.text}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>

      <form className="reply" onSubmit={send}>
        <label htmlFor="reply-input" className="reply-label">
          Reply to the customer as <strong>Sam from Northwind</strong>
        </label>
        <div className="reply-row">
          <textarea
            id="reply-input"
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            rows={2}
            placeholder={ticket.suggestedNextStep ? 'Write a reply. It appears in the storefront chat.' : 'Write a reply…'}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send(e);
            }}
          />
          <button type="submit" className="btn btn-primary" disabled={!reply.trim() || sending}>
            <Send size={15} strokeWidth={2} aria-hidden /> Send
          </button>
        </div>
        {error && <p className="form-error">{error}</p>}
      </form>
    </div>
  );
}

interface Props {
  tickets: Ticket[];
  openCount: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onChanged: () => void;
  onTryPrompt: (prompt: string) => void;
  canTry: boolean;
}

export function InboxPane({ tickets, openCount, selectedId, onSelect, onChanged, onTryPrompt, canTry }: Props) {
  const selected = tickets.find((t) => t.id === selectedId);
  if (selected) return <TicketDetail ticket={selected} onBack={() => onSelect(null)} onChanged={onChanged} />;

  return (
    <div className="inbox">
      <div className="pane-head">
        <div className="pane-title">
          <h2>Inbox</h2>
          <p>{tickets.length === 0 ? 'Human handoffs land here' : `${openCount} open · ${tickets.length} total`}</p>
        </div>
      </div>
      <div className="inbox-scroll">
        {tickets.length === 0 ? (
          <div className="inbox-empty">
            <h3>No handoffs yet</h3>
            <p>
              When the agent can't or shouldn't finish a conversation, it hands it to a person. The ticket arrives with a summary, the actions already taken and a suggested next step, so nobody has to
              reread the chat.
            </p>
            <button
              type="button"
              className="btn"
              disabled={!canTry}
              onClick={() => onTryPrompt('This is ridiculous. Order #1042 is late and nobody answers my emails. I want a real person NOW.')}
            >
              Send an angry customer message
            </button>
          </div>
        ) : (
          <ul className="tickets">
            {tickets.map((t) => (
              <li key={t.id}>
                <button type="button" className={`ticket-row ${t.status === 'resolved' ? 'is-resolved' : ''}`} onClick={() => onSelect(t.id)}>
                  <span className="row-top">
                    <span className={`prio prio-${t.priority}`} aria-label={`${t.priority} priority`} />
                    <strong className="row-name">{t.customer.name}</strong>
                    <span className="row-time num">{timeAgo(t.createdAt)}</span>
                  </span>
                  <span className="row-reason">
                    {t.reason} · <span className="num">{t.id}</span>
                  </span>
                  <span className="row-summary">{t.summary}</span>
                  <span className="row-tags">
                    <Sent s={t.sentiment} />
                    <span className="tag">{humanize(t.intent)}</span>
                    <span className={`tag status-${t.status}`}>{STATUS_LABEL[t.status]}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
