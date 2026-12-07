import { type ReactNode, createContext, useContext, useState } from 'react';

import type { ThemeMode } from '../theme.ts';

const NAME_KEY = 'kb.reviewerName';
const THEME_KEY = 'kb.theme';

interface Preferences {
  /** Free-text name stored in this browser; there is no login (D11). Null until first set. */
  reviewer: string | null;
  setReviewer: (name: string) => void;
  mode: ThemeMode;
  toggleMode: () => void;
}

const PreferencesContext = createContext<Preferences | null>(null);

function initialMode(): ThemeMode {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [reviewer, setName] = useState(() => localStorage.getItem(NAME_KEY));
  const [mode, setMode] = useState(initialMode);

  const value: Preferences = {
    reviewer,
    setReviewer: (name) => {
      localStorage.setItem(NAME_KEY, name);
      setName(name);
    },
    mode,
    toggleMode: () => {
      const next = mode === 'light' ? 'dark' : 'light';
      localStorage.setItem(THEME_KEY, next);
      setMode(next);
    },
  };
  return <PreferencesContext value={value}>{children}</PreferencesContext>;
}

export function usePreferences(): Preferences {
  const preferences = useContext(PreferencesContext);
  if (!preferences) throw new Error('usePreferences needs <PreferencesProvider>');
  return preferences;
}

/** Reviewer name for write requests. The name modal blocks the app until it is set. */
export function useReviewer(): string {
  return usePreferences().reviewer ?? 'Anonymous';
}
