import { KeyRound, Moon, RotateCcw, Sun } from 'lucide-react';
import type { Mode } from '../../shared/types';

function Mark() {
  // Authored mark: a coffee bean whose center seam doubles as a speech-bubble tail.
  return (
    <svg className="mark" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="9" fill="var(--accent)" />
      <ellipse cx="16" cy="15.5" rx="7.2" ry="9.4" transform="rotate(28 16 15.5)" fill="none" stroke="var(--accent-ink)" strokeWidth="2" />
      <path d="M12.6 8.6c3.2 2.4 4.6 5 3.6 7.6-.9 2.4-.3 4.6 2.4 7.4" fill="none" stroke="var(--accent-ink)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

interface Props {
  mode: Mode;
  model: string;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onReset: () => void;
}

export function Header({ mode, model, theme, onToggleTheme, onOpenSettings, onReset }: Props) {
  return (
    <header className="topbar">
      <div className="brand">
        <Mark />
        <div className="brand-text">
          <strong>Northwind Roasters</strong>
          <span>Support agent console</span>
        </div>
      </div>
      <div className="topbar-actions">
        <button type="button" className={`mode-pill mode-${mode}`} onClick={onOpenSettings} title="Change mode">
          <span className="mode-dot" aria-hidden />
          {mode === 'demo' ? (
            <>
              <span className="mode-name">Demo mode</span>
              <span className="mode-sub">scripted planner, same tools</span>
            </>
          ) : (
            <>
              <span className="mode-name">Live</span>
              <span className="mode-sub">{model}</span>
            </>
          )}
        </button>
        <button type="button" className="icon-btn" onClick={onReset} aria-label="Reset demo data" title="Reset demo data">
          <RotateCcw size={17} strokeWidth={1.75} />
        </button>
        <button type="button" className="icon-btn" onClick={onToggleTheme} aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} title="Theme">
          {theme === 'dark' ? <Sun size={17} strokeWidth={1.75} /> : <Moon size={17} strokeWidth={1.75} />}
        </button>
        <button type="button" className="icon-btn" onClick={onOpenSettings} aria-label="Settings and API key" title="Settings">
          <KeyRound size={17} strokeWidth={1.75} />
        </button>
      </div>
    </header>
  );
}
