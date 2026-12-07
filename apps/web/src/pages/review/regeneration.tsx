import { type ReactNode, createContext, useContext, useState } from 'react';

/** A regeneration the reviewer asked for. It runs in the worker, so the UI follows it by polling. */
export interface Regeneration {
  /** The change's `updatedAt` when asked: a later one with an error means the job failed. */
  changeUpdatedAt: string | null;
  error: string | null;
}

interface RegenerationStore {
  entries: Readonly<Record<string, Regeneration>>;
  set: (proposalId: string, entry: Regeneration | null) => void;
}

const RegenerationContext = createContext<RegenerationStore | null>(null);

/** App-wide, so closing the drawer doesn't forget that a redraft is running. */
export function RegenerationProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Record<string, Regeneration>>({});
  const set = (proposalId: string, entry: Regeneration | null) =>
    setEntries((current) => {
      const next = { ...current };
      if (entry) next[proposalId] = entry;
      else delete next[proposalId];
      return next;
    });
  return <RegenerationContext value={{ entries, set }}>{children}</RegenerationContext>;
}

export function useRegenerationStore(): RegenerationStore {
  const store = useContext(RegenerationContext);
  if (!store) throw new Error('useRegenerationStore needs <RegenerationProvider>');
  return store;
}
