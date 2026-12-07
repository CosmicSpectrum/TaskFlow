import { type ReactNode, createContext, useContext, useState } from 'react';

const NAME_KEY = 'kb.reviewerName';

interface Preferences {
  /** Free-text name stored in this browser; there is no login (D11). Null until first set. */
  reviewer: string | null;
  setReviewer: (name: string) => void;
}

const PreferencesContext = createContext<Preferences | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [reviewer, setName] = useState(() => localStorage.getItem(NAME_KEY));
  const setReviewer = (name: string) => {
    localStorage.setItem(NAME_KEY, name);
    setName(name);
  };
  return <PreferencesContext value={{ reviewer, setReviewer }}>{children}</PreferencesContext>;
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
