import type { Proposal, SystemStatus } from '@kb/shared';

import { plural } from './format.ts';

export interface StatusSummary {
  label: string;
  color: string;
}

/** The header status indicator. */
export function summarizeStatus(status: SystemStatus | undefined, failed: boolean): StatusSummary {
  if (failed) return { label: 'API unreachable', color: '#C2413B' };
  if (!status) return { label: 'Connecting…', color: '#8A919C' };
  if (!status.llmConfigured) return { label: 'AI not configured', color: '#C77700' };
  if (status.changesProcessing > 0) {
    const label = `Working on ${plural(status.changesProcessing, 'change')}`;
    return { label, color: '#2F6FDB' };
  }
  if (status.embeddingsPending > 0) {
    return { label: 'Indexing articles', color: '#2F6FDB' };
  }
  return { label: 'AI ready', color: '#2E8B57' };
}

export interface NewProposals {
  change: Proposal['change'];
  count: number;
}

/** Pending proposals not seen before, grouped by the change that produced them (for toasts). */
export function newProposalsByChange(
  seen: ReadonlySet<string>,
  proposals: readonly Proposal[],
): NewProposals[] {
  const groups = new Map<string, NewProposals>();
  for (const { id, change } of proposals) {
    if (seen.has(id)) continue;
    const group = groups.get(change.id) ?? { change, count: 0 };
    group.count += 1;
    groups.set(change.id, group);
  }
  return [...groups.values()];
}
