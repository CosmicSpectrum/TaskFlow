import type {
  ProductChange,
  Proposal,
  ProposalStatus,
  ProposalType,
  ProposedContent,
} from '@kb/shared';

/* The rules of the review screens, kept free of React so they can be tested directly. */

/** What the drawer is showing. `outdated` and `regenerating` refine a pending proposal. */
export type ReviewPhase =
  'pending' | 'outdated' | 'regenerating' | 'superseded' | 'accepted' | 'rejected';

export function reviewPhase(
  proposal: Pick<Proposal, 'status' | 'isOutdated'>,
  regenerating: boolean,
): ReviewPhase {
  if (proposal.status !== 'pending') return proposal.status;
  if (regenerating) return 'regenerating';
  return proposal.isOutdated ? 'outdated' : 'pending';
}

export interface ReviewActions {
  accept: boolean;
  editAndAccept: boolean;
  reject: boolean;
  regenerate: boolean;
}

export function reviewActions(
  type: ProposalType,
  phase: ReviewPhase,
  llmConfigured: boolean,
): ReviewActions {
  return {
    accept: phase === 'pending',
    // Archiving has no content to edit (the API rejects `edited` for it).
    editAndAccept: phase === 'pending' && type !== 'archive',
    // An outdated proposal can still be turned down without redrafting it.
    reject: phase === 'pending' || phase === 'outdated',
    regenerate: phase === 'outdated' && llmConfigured,
  };
}

/** Compares as the API stores it (title and body trimmed). */
export function sameContent(a: ProposedContent, b: ProposedContent): boolean {
  return (
    a.title.trim() === b.title.trim() &&
    a.category === b.category &&
    a.bodyMd.trim() === b.bodyMd.trim() &&
    a.tags.join('\n') === b.tags.join('\n')
  );
}

/** The newer draft for the same change and article, if this one was replaced (C4). */
export function findReplacement(
  proposal: Proposal,
  all: readonly Proposal[],
): Proposal | undefined {
  if (!proposal.article) return undefined;
  return all.find(
    (other) =>
      other.id !== proposal.id &&
      other.change.id === proposal.change.id &&
      other.article?.id === proposal.article?.id &&
      other.status !== 'superseded' &&
      other.createdAt >= proposal.createdAt,
  );
}

/** The later change that corrected the one behind this proposal (D9). */
export function findCorrection(
  proposal: Proposal,
  changes: readonly ProductChange[],
): ProductChange | undefined {
  return changes.find((change) => change.supersedes?.id === proposal.change.id);
}

// --- Queue --------------------------------------------------------------------

/** `review` is the default view: what is waiting, plus superseded cards shown struck through. */
export type StatusFilter = 'review' | 'all' | ProposalStatus;

export interface QueueFilters {
  status: StatusFilter;
  type: ProposalType | null;
  changeId: string | null;
  articleId: string | null;
}

export function filterProposals(proposals: readonly Proposal[], filters: QueueFilters): Proposal[] {
  const { status, type, changeId, articleId } = filters;
  return proposals.filter(
    (p) =>
      (status === 'all' ||
        (status === 'review'
          ? p.status === 'pending' || p.status === 'superseded'
          : p.status === status)) &&
      (type === null || p.type === type) &&
      (changeId === null || p.change.id === changeId) &&
      (articleId === null || p.article?.id === articleId),
  );
}

export interface ChangeGroup {
  ref: Proposal['change'];
  /** Full change record (source, publish date); undefined until loaded. */
  change: ProductChange | undefined;
  proposals: Proposal[];
}

/** Groups by triggering change, newest change first. */
export function groupByChange(
  proposals: readonly Proposal[],
  changes: readonly ProductChange[],
): ChangeGroup[] {
  const groups = new Map<string, ChangeGroup>();
  for (const proposal of proposals) {
    const group = groups.get(proposal.change.id) ?? {
      ref: proposal.change,
      change: changes.find((c) => c.id === proposal.change.id),
      proposals: [],
    };
    group.proposals.push(proposal);
    groups.set(proposal.change.id, group);
  }
  const published = (group: ChangeGroup) =>
    group.change?.publishedAt ?? group.proposals[0]!.createdAt;
  return [...groups.values()].sort((a, b) => published(b).localeCompare(published(a)));
}

/** Ids reachable with J/K, in screen order: superseded cards are skipped. */
export function navigableIds(groups: readonly ChangeGroup[]): string[] {
  return groups.flatMap((group) =>
    group.proposals.filter((p) => p.status !== 'superseded').map((p) => p.id),
  );
}

export function moveSelection(ids: readonly string[], current: string | null, step: 1 | -1) {
  if (ids.length === 0) return null;
  const index = current === null ? -1 : ids.indexOf(current);
  if (index === -1) return ids[0]!;
  return ids[Math.min(Math.max(index + step, 0), ids.length - 1)]!;
}
