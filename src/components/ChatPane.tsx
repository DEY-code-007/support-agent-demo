import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, Check, Headset, LockKeyhole, SquarePen, X } from 'lucide-react';
import type { PendingApproval } from '../../shared/types';
import { CHIP_LABELS } from '../App';

export type ChatItem =
  | { id: string; kind: 'customer'; text: string }
  | { id: string; kind: 'agent'; text: string }
  | { id: string; kind: 'human'; text: string; author: string }
  | { id: string; kind: 'notice'; text: string; ticketId: string }
  | { id: string; kind: 'approval'; approval: PendingApproval; state: 'pending' | 'approved' | 'rejected' | 'expired' };

interface Props {
  items: ChatItem[];
  suggestions: string[];
  busy: boolean;
  onSend: (text: string) => void;
  onDecide: (approvalId: string, decision: 'approved' | 'rejected') => void;
  onOpenTicket: (id: string) => void;
  onNewConversation: () => void;
}

function ConfirmCard({ item, busy, onDecide }: { item: Extract<ChatItem, { kind: 'approval' }>; busy: boolean; onDecide: Props['onDecide'] }) {
  const { approval, state } = item;
  return (
    <div className={`confirm confirm-${state}`} role="group" aria-label={`Confirm: ${approval.title}`}>
      <div className="confirm-head">
        <LockKeyhole size={14} strokeWidth={2} aria-hidden />
        <span>Secure action · needs your OK</span>
      </div>
      <h3 className="confirm-title">{approval.title}</h3>
      <dl className="confirm-details">
        {approval.details.map((d) => (
          <div key={d.label}>
            <dt>{d.label}</dt>
            <dd>{d.value}</dd>
          </div>
        ))}
      </dl>
      {state === 'pending' ? (
        <div className="confirm-actions">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onDecide(approval.id, 'approved')}>
            {approval.confirmLabel}
          </button>
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => onDecide(approval.id, 'rejected')}>
            Not now
          </button>
        </div>
      ) : (
        <p className={`confirm-stamp stamp-${state}`}>
          {state === 'approved' && (
            <>
              <Check size={14} strokeWidth={2.25} aria-hidden /> Confirmed by you
            </>
          )}
          {state === 'rejected' && (
            <>
              <X size={14} strokeWidth={2.25} aria-hidden /> Declined, nothing changed
            </>
          )}
          {state === 'expired' && 'Expired, nothing changed'}
        </p>
      )}
    </div>
  );
}

export function ChatPane({ items, suggestions, busy, onSend, onDecide, onOpenTicket, onNewConversation }: Props) {
  const [draft, setDraft] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const awaitingAgent = busy && items.at(-1)?.kind !== 'agent';

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [items.length, awaitingAgent]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim() || busy) return;
    onSend(draft);
    setDraft('');
  };

  return (
    <div className="chat">
      <div className="pane-head chat-head">
        <div className="store-avatar" aria-hidden>
          NR
        </div>
        <div className="pane-title">
          <h2>Northwind Roasters</h2>
          <p>Storefront chat · replies in seconds</p>
        </div>
        <button type="button" className="icon-btn" onClick={onNewConversation} disabled={busy || items.length === 0} aria-label="Start a new conversation as a new visitor" title="New conversation">
          <SquarePen size={17} strokeWidth={1.75} />
        </button>
      </div>

      <div className="chat-scroll" ref={scroller}>
        {items.length === 0 ? (
          <div className="chat-empty">
            <p className="chat-empty-title">Hi, I'm the Northwind assistant.</p>
            <p>I can track an order, change your subscription, start a return or answer questions about our coffee. Pick a scenario below or type your own.</p>
          </div>
        ) : (
          <ol className="messages">
            {items.map((item) => {
              switch (item.kind) {
                case 'customer':
                  return (
                    <li key={item.id} className="msg msg-customer">
                      <p>{item.text}</p>
                    </li>
                  );
                case 'agent':
                  return (
                    <li key={item.id} className="msg msg-agent">
                      <p>{item.text}</p>
                    </li>
                  );
                case 'human':
                  return (
                    <li key={item.id} className="msg msg-human">
                      <span className="msg-author">
                        <Headset size={13} strokeWidth={2} aria-hidden /> {item.author}
                      </span>
                      <p>{item.text}</p>
                    </li>
                  );
                case 'notice':
                  return (
                    <li key={item.id} className="msg-notice">
                      <span>{item.text}</span>
                      <button type="button" className="link-btn" onClick={() => onOpenTicket(item.ticketId)}>
                        {item.ticketId}
                      </button>
                    </li>
                  );
                case 'approval':
                  return (
                    <li key={item.id} className="msg msg-card">
                      <ConfirmCard item={item} busy={busy} onDecide={onDecide} />
                    </li>
                  );
              }
            })}
            {awaitingAgent && (
              <li className="msg msg-agent msg-typing" aria-label="Agent is working">
                <span />
                <span />
                <span />
              </li>
            )}
          </ol>
        )}
      </div>

      <div className="chat-foot">
        {suggestions.length > 0 && (
          <div className="chips" aria-label="Suggested messages">
            {suggestions.map((s) => (
              <button key={s} type="button" className="chip" disabled={busy} onClick={() => onSend(s)} title={`Sends: “${s}”`}>
                {CHIP_LABELS[s] ?? s}
              </button>
            ))}
          </div>
        )}
        <form className="composer" onSubmit={submit}>
          <label className="sr-only" htmlFor="composer-input">
            Message
          </label>
          <input
            id="composer-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Write a message…"
            autoComplete="off"
            maxLength={2000}
          />
          <button type="submit" className="send" disabled={!draft.trim() || busy} aria-label="Send message">
            <ArrowUp size={18} strokeWidth={2.25} />
          </button>
        </form>
      </div>
    </div>
  );
}
