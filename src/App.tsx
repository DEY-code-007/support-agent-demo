import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MessagesSquare, Inbox as InboxIcon, Waypoints } from 'lucide-react';
import type { MetaResponse, Mode, Ticket, TraceEvent } from '../shared/types';
import { api, type RunAuth } from './lib/api';
import { ChatPane, type ChatItem } from './components/ChatPane';
import { TracePane, type Run } from './components/TracePane';
import { InboxPane } from './components/InboxPane';
import { Header } from './components/Header';
import { SettingsDrawer } from './components/SettingsDrawer';

export const SCENARIOS = [
  'Where is my order #1042?',
  'Skip my next subscription delivery',
  'I want to return the grinder, it arrived broken',
  'This is ridiculous. Order #1042 is late and nobody answers my emails. I want a real person NOW.',
  'I want a full refund for order #0991, the decaf tasted stale',
  'Do you sell coffee ground for espresso?',
];

/** Short chip labels; the chip sends the full, realistic customer message. */
export const CHIP_LABELS: Record<string, string> = {
  'Where is my order #1042?': 'Where is order #1042?',
  'Skip my next subscription delivery': 'Skip my next delivery',
  'I want to return the grinder, it arrived broken': 'Return a broken grinder',
  'This is ridiculous. Order #1042 is late and nobody answers my emails. I want a real person NOW.': 'Angry customer',
  'I want a full refund for order #0991, the decaf tasted stale': 'Refund outside policy',
  'Do you sell coffee ground for espresso?': 'Grind options (FAQ)',
  'maya@example.org': 'maya@example.org (wrong email)',
};

type Theme = 'light' | 'dark';
type Tab = 'chat' | 'trace' | 'inbox';

const newSessionId = () => crypto.randomUUID();
let localId = 0;
const nextId = (p: string) => `${p}_${++localId}`;

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem('nw-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* storage unavailable: fall through to the OS preference */
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export default function App() {
  const [sessionId, setSessionId] = useState(newSessionId);
  const [chat, setChat] = useState<ChatItem[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>(SCENARIOS);
  const [busy, setBusy] = useState(false);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [selectedTicket, setSelectedTicket] = useState<string | null>(null);
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [forceDemo, setForceDemo] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [tab, setTab] = useState<Tab>('chat');
  const [unseen, setUnseen] = useState<{ trace: number; inbox: number }>({ trace: 0, inbox: 0 });
  const seenHuman = useRef(new Set<string>());
  const knownTickets = useRef(new Set<string>());
  const tabRef = useRef<Tab>('chat');
  tabRef.current = tab;

  const auth: RunAuth = useMemo(() => ({ apiKey, forceDemo }), [apiKey, forceDemo]);
  const mode: Mode = forceDemo ? 'demo' : apiKey || meta?.serverHasKey ? 'live' : 'demo';

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('nw-theme', theme);
    } catch {
      /* non-essential */
    }
  }, [theme]);

  useEffect(() => {
    api.meta().then(setMeta).catch(() => setMeta({ serverHasKey: false, model: 'unknown' }));
  }, []);

  const refreshTickets = useCallback(async () => {
    try {
      const list = await api.tickets();
      const fresh = list.filter((t) => !knownTickets.current.has(t.id));
      fresh.forEach((t) => knownTickets.current.add(t.id));
      if (fresh.length && tabRef.current !== 'inbox') setUnseen((u) => ({ ...u, inbox: u.inbox + fresh.length }));
      setTickets(list);
    } catch {
      /* the next poll retries */
    }
  }, []);

  useEffect(() => {
    void refreshTickets();
    const t = window.setInterval(refreshTickets, 2500);
    return () => window.clearInterval(t);
  }, [refreshTickets]);

  // Teammate replies from the inbox show up in the storefront chat.
  const hasHandoff = tickets.some((t) => t.sessionId === sessionId);
  useEffect(() => {
    if (!hasHandoff) return;
    const poll = async () => {
      try {
        const msgs = await api.humanMessages(sessionId);
        const fresh = msgs.filter((m) => !seenHuman.current.has(m.id));
        if (!fresh.length) return;
        fresh.forEach((m) => seenHuman.current.add(m.id));
        setChat((c) => [...c, ...fresh.map((m): ChatItem => ({ id: m.id, kind: 'human', text: m.text, author: m.author }))]);
      } catch {
        /* retry on next tick */
      }
    };
    void poll();
    const t = window.setInterval(poll, 2000);
    return () => window.clearInterval(t);
  }, [hasHandoff, sessionId]);

  const onEvent = useCallback(
    (e: TraceEvent) => {
      setRuns((rs) => {
        if (e.kind === 'run_started') {
          return [...rs, { runId: e.runId, input: e.input, mode: e.mode, model: e.model, events: [e], done: false }];
        }
        return rs.map((r) =>
          r.runId === e.runId
            ? { ...r, events: [...r.events, e], done: e.kind === 'run_completed' ? true : r.done, durationMs: e.kind === 'run_completed' ? e.durationMs : r.durationMs }
            : r,
        );
      });
      if (tabRef.current !== 'trace' && e.kind !== 'run_started' && e.kind !== 'run_completed') {
        setUnseen((u) => ({ ...u, trace: u.trace + 1 }));
      }
      switch (e.kind) {
        case 'message':
          setChat((c) => [...c, { id: e.id, kind: 'agent', text: e.text }]);
          break;
        case 'approval_required':
          setChat((c) => [...c, { id: e.id, kind: 'approval', approval: e.approval, state: 'pending' }]);
          break;
        case 'handoff':
          setChat((c) =>
            c.some((i) => i.kind === 'notice' && i.ticketId === e.ticketId)
              ? c
              : [...c, { id: e.id, kind: 'notice', text: 'Conversation handed to the support team', ticketId: e.ticketId }],
          );
          void refreshTickets();
          break;
        case 'run_completed':
          setSuggestions(e.suggestions);
          break;
        default:
          break;
      }
    },
    [refreshTickets],
  );

  const send = useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message || busy) return;
      setChat((c) => [
        ...c.map((i) => (i.kind === 'approval' && i.state === 'pending' ? { ...i, state: 'expired' as const } : i)),
        { id: nextId('cus'), kind: 'customer', text: message },
      ]);
      setSuggestions([]);
      setBusy(true);
      try {
        await api.chat(sessionId, message, auth, onEvent);
      } catch {
        setChat((c) => [...c, { id: nextId('err'), kind: 'agent', text: "I couldn't reach the support server. Is `npm run dev` still running?" }]);
        setSuggestions(SCENARIOS);
      } finally {
        setBusy(false);
      }
    },
    [auth, busy, onEvent, sessionId],
  );

  const decide = useCallback(
    async (approvalId: string, decision: 'approved' | 'rejected') => {
      if (busy) return;
      setChat((c) => c.map((i) => (i.kind === 'approval' && i.approval.id === approvalId ? { ...i, state: decision } : i)));
      setBusy(true);
      try {
        await api.decide(sessionId, approvalId, decision, auth, onEvent);
      } catch {
        setChat((c) => [...c, { id: nextId('err'), kind: 'agent', text: "I couldn't reach the support server to apply that." }]);
      } finally {
        setBusy(false);
      }
    },
    [auth, busy, onEvent, sessionId],
  );

  const reset = useCallback(async () => {
    await api.reset();
    seenHuman.current.clear();
    knownTickets.current.clear();
    setSessionId(newSessionId());
    setChat([]);
    setRuns([]);
    setTickets([]);
    setSelectedTicket(null);
    setSuggestions(SCENARIOS);
    setUnseen({ trace: 0, inbox: 0 });
  }, []);

  // A new visitor: fresh session and chat; trace and inbox keep their history.
  const newConversation = useCallback(() => {
    seenHuman.current.clear();
    setSessionId(newSessionId());
    setChat([]);
    setSuggestions(SCENARIOS);
  }, []);

  const openTicket = useCallback((id: string) => {
    setSelectedTicket(id);
    setTab('inbox');
    setUnseen((u) => ({ ...u, inbox: 0 }));
  }, []);

  const switchTab = (t: Tab) => {
    setTab(t);
    if (t !== 'chat') setUnseen((u) => ({ ...u, [t]: 0 }));
  };

  const openCount = tickets.filter((t) => t.status !== 'resolved').length;

  return (
    <div className="app" data-tab={tab}>
      <Header
        mode={mode}
        model={meta?.model ?? ''}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onOpenSettings={() => setSettingsOpen(true)}
        onReset={reset}
      />
      <main className="workspace">
        <section className="pane pane-chat" aria-label="Storefront chat">
          <ChatPane items={chat} suggestions={suggestions} busy={busy} onSend={send} onDecide={decide} onOpenTicket={openTicket} onNewConversation={newConversation} />
        </section>
        <section className="pane pane-trace" aria-label="Agent trace">
          <TracePane runs={runs} busy={busy} mode={mode} onOpenTicket={openTicket} />
        </section>
        <section className="pane pane-inbox" aria-label="Agent inbox">
          <InboxPane
            tickets={tickets}
            openCount={openCount}
            selectedId={selectedTicket}
            onSelect={setSelectedTicket}
            onChanged={refreshTickets}
            onTryPrompt={(p) => {
              setTab('chat');
              void send(p);
            }}
            canTry={!busy}
          />
        </section>
      </main>
      <nav className="tabbar" aria-label="Panels">
        {(
          [
            ['chat', 'Chat', MessagesSquare, 0],
            ['trace', 'Trace', Waypoints, unseen.trace],
            ['inbox', 'Inbox', InboxIcon, unseen.inbox],
          ] as const
        ).map(([key, label, Icon, count]) => (
          <button key={key} type="button" className="tab" aria-current={tab === key ? 'page' : undefined} onClick={() => switchTab(key)}>
            <Icon size={18} strokeWidth={1.75} aria-hidden />
            <span>{label}</span>
            {count > 0 && <span className="tab-badge">{count > 9 ? '9+' : count}</span>}
          </button>
        ))}
      </nav>
      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        mode={mode}
        meta={meta}
        hasKey={!!apiKey}
        forceDemo={forceDemo}
        onSetKey={setApiKey}
        onForceDemo={setForceDemo}
      />
    </div>
  );
}
