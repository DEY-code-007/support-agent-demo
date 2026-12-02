import { useEffect, useRef, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { MetaResponse, Mode } from '../../shared/types';

interface Props {
  open: boolean;
  onClose: () => void;
  mode: Mode;
  meta: MetaResponse | null;
  hasKey: boolean;
  forceDemo: boolean;
  onSetKey: (key: string | null) => void;
  onForceDemo: (v: boolean) => void;
}

export function SettingsDrawer({ open, onClose, mode, meta, hasKey, forceDemo, onSetKey, onForceDemo }: Props) {
  const [draft, setDraft] = useState('');
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    panel.current?.querySelector<HTMLElement>('input, button')?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const key = draft.trim();
    if (!key) return;
    onSetKey(key);
    onForceDemo(false);
    setDraft('');
  };

  return (
    <div className={`drawer-root ${open ? 'is-open' : ''}`} aria-hidden={!open}>
      <div className="drawer-scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="settings-title" ref={panel} inert={!open}>
        <div className="drawer-head">
          <h2 id="settings-title">Agent mode</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close settings">
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        <div className="drawer-body">
          <p className="mode-now">
            Running in <strong>{mode === 'live' ? `live mode (${meta?.model ?? 'model'})` : 'demo mode'}</strong>.
          </p>

          <section>
            <h3>Demo mode</h3>
            <p>
              A deterministic local planner picks the tools instead of a model. It drives the same tool code, guardrails, confirm cards and handoffs, and emits the same trace events. It covers the
              suggested scenarios well and falls back to the help center or a human for anything else.
            </p>
            <label className="switch">
              <input type="checkbox" checked={forceDemo} onChange={(e) => onForceDemo(e.target.checked)} />
              <span>Always use demo mode</span>
            </label>
          </section>

          <section>
            <h3>Live mode</h3>
            <p>
              Uses the OpenAI Agents SDK with a real model. Turns on automatically when the server has <code>OPENAI_API_KEY</code>
              {meta ? (meta.serverHasKey ? ' (it does).' : ' (it doesn’t right now).') : '.'} You can also paste a key for this tab.
            </p>
            {hasKey ? (
              <div className="key-set">
                <span>A key is set for this tab.</span>
                <button type="button" className="btn btn-small" onClick={() => onSetKey(null)}>
                  Forget key
                </button>
              </div>
            ) : (
              <form onSubmit={save} className="key-form">
                <label htmlFor="api-key">OpenAI API key</label>
                <div className="key-row">
                  <input id="api-key" type="password" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="sk-…" autoComplete="off" spellCheck={false} />
                  <button type="submit" className="btn btn-primary" disabled={!draft.trim()}>
                    Use key
                  </button>
                </div>
              </form>
            )}
            <p className="fine">
              The key stays in this tab’s memory. It is sent with each chat request in a header, used for that request only, and never written to disk, storage or logs. Reloading the page forgets it.
            </p>
          </section>
        </div>
      </aside>
    </div>
  );
}
