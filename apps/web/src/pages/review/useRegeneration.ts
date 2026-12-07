import type { ProductChange, Proposal } from '@kb/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent } from 'react';

import { apiRequest } from '../../api/client.ts';
import { keys, useRegenerateProposal } from '../../api/queries.ts';
import { useReviewer } from '../../lib/preferences.tsx';
import { findReplacement } from './proposalState.ts';
import { useRegenerationStore } from './regeneration.tsx';

const GIVE_UP_AFTER_MS = 120_000;

/**
 * "Regenerate against latest": queue the job, then watch for the old proposal turning `superseded`
 * (success) or the change recording a new error (failure). `onReplaced` receives the new draft.
 */
export function useRegeneration(
  proposal: Proposal | undefined,
  change: ProductChange | undefined,
  onReplaced: (replacement: Proposal) => void,
) {
  const { entries, set } = useRegenerationStore();
  const reviewer = useReviewer();
  const queryClient = useQueryClient();
  const regenerate = useRegenerateProposal();
  const id = proposal?.id;
  const entry = id ? entries[id] : undefined;
  const running = entry !== undefined && entry.error === null;

  const start = () => {
    if (!proposal) return;
    const changeUpdatedAt = change?.updatedAt ?? null;
    set(proposal.id, { changeUpdatedAt, error: null });
    regenerate.mutate(
      { id: proposal.id, reviewer },
      {
        onError: (error) => set(proposal.id, { changeUpdatedAt, error: error.message }),
      },
    );
  };

  const fail = useEffectEvent((error: string) => {
    if (id && entry) set(id, { ...entry, error });
  });

  const finish = useEffectEvent(async (old: Proposal) => {
    const all = await queryClient.fetchQuery({
      queryKey: keys.proposalList('all'),
      queryFn: () => apiRequest('listProposals', { query: {} }),
      staleTime: 0,
    });
    set(old.id, null);
    const replacement = findReplacement(old, all.items);
    if (replacement) onReplaced(replacement);
  });

  useEffect(() => {
    if (!running || !proposal) return;
    if (proposal.status === 'superseded') void finish(proposal);
  }, [running, proposal]);

  const changeFailed =
    running && change?.error && change.updatedAt !== entry.changeUpdatedAt ? change.error : null;
  useEffect(() => {
    if (changeFailed) fail(changeFailed);
  }, [changeFailed]);

  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(
      () => fail('It is taking longer than expected. The old proposal is untouched.'),
      GIVE_UP_AFTER_MS,
    );
    return () => clearTimeout(timer);
  }, [running, id]);

  return { running, error: entry?.error ?? null, start };
}
