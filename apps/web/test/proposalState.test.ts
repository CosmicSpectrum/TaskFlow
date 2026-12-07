import type { Proposal } from '@kb/shared';
import { beforeAll, describe, expect, it } from 'vitest';

import { apiRequest, setTransport } from '../src/api/client.ts';
import { uuid } from '../src/mock/fixtures.ts';
import { createMockFetch } from '../src/mock/server.ts';
import {
  filterProposals,
  findCorrection,
  findReplacement,
  groupByChange,
  moveSelection,
  navigableIds,
  reviewActions,
  reviewPhase,
  sameContent,
} from '../src/pages/review/proposalState.ts';

describe('review phase', () => {
  it.each([
    ['pending', false, false, 'pending'],
    ['pending', true, false, 'outdated'],
    ['pending', true, true, 'regenerating'],
    ['superseded', false, false, 'superseded'],
    ['superseded', false, true, 'superseded'],
    ['accepted', false, false, 'accepted'],
    ['rejected', false, false, 'rejected'],
  ] as const)('%s (outdated: %s, regenerating: %s) is %s', (status, isOutdated, busy, phase) => {
    expect(reviewPhase({ status, isOutdated }, busy)).toBe(phase);
  });

  const none = { accept: false, editAndAccept: false, reject: false, regenerate: false };

  it('allows accept, edit and reject on a fresh proposal', () => {
    expect(reviewActions('update', 'pending', true)).toEqual({
      accept: true,
      editAndAccept: true,
      reject: true,
      regenerate: false,
    });
  });

  it('never offers editing for an archive proposal', () => {
    expect(reviewActions('archive', 'pending', true).editAndAccept).toBe(false);
  });

  it('blocks accepting an outdated proposal but allows regenerating or rejecting it', () => {
    expect(reviewActions('update', 'outdated', true)).toEqual({
      ...none,
      reject: true,
      regenerate: true,
    });
  });

  it('cannot regenerate without an API key', () => {
    expect(reviewActions('update', 'outdated', false).regenerate).toBe(false);
  });

  it.each(['regenerating', 'superseded', 'accepted', 'rejected'] as const)(
    'disables everything when %s',
    (phase) => {
      expect(reviewActions('update', phase, true)).toEqual(none);
    },
  );
});

describe('queue', () => {
  let proposals: Proposal[];
  let changes: Awaited<ReturnType<typeof apiRequest<'listChanges'>>>['items'];
  beforeAll(async () => {
    setTransport(createMockFetch({ delayMs: 0 }));
    proposals = (await apiRequest('listProposals', { query: {} })).items;
    changes = (await apiRequest('listChanges')).items;
  });

  const everything = { status: 'all', type: null, changeId: null, articleId: null } as const;
  const byId = (n: number) => proposals.find((p) => p.id === uuid(5, n))!;

  it('shows pending and superseded proposals by default', () => {
    const shown = filterProposals(proposals, { ...everything, status: 'review' });
    expect(new Set(shown.map((p) => p.status))).toEqual(new Set(['pending', 'superseded']));
  });

  it('filters by type, change and article together', () => {
    const shown = filterProposals(proposals, {
      ...everything,
      type: 'update',
      changeId: uuid(3, 4),
      articleId: 'kb-024',
    });
    expect(shown.map((p) => p.id)).toEqual([uuid(5, 1)]);
  });

  it('groups by change, newest published change first', () => {
    const groups = groupByChange(proposals, changes);
    const published = groups.map((group) => group.change!.publishedAt);
    expect(published).toEqual([...published].sort().reverse());
    expect(groups.flatMap((group) => group.proposals)).toHaveLength(proposals.length);
  });

  it('skips superseded cards with J/K and stops at both ends', () => {
    const ids = navigableIds(groupByChange(proposals, changes));
    expect(ids).not.toContain(uuid(5, 3));
    expect(moveSelection(ids, null, 1)).toBe(ids[0]);
    expect(moveSelection(ids, ids[0]!, 1)).toBe(ids[1]);
    expect(moveSelection(ids, ids[0]!, -1)).toBe(ids[0]);
    expect(moveSelection(ids, ids.at(-1)!, 1)).toBe(ids.at(-1));
    expect(moveSelection([], null, 1)).toBeNull();
  });

  it('finds the correcting change of a superseded proposal', () => {
    expect(findCorrection(byId(3), changes)?.externalId).toBe('CHG-004');
    expect(findCorrection(byId(1), changes)).toBeUndefined();
  });

  it('finds the newer draft for the same change and article', () => {
    const old = { ...byId(5), status: 'superseded' as const };
    const newer = { ...byId(5), id: uuid(9, 1), createdAt: new Date().toISOString() };
    expect(findReplacement(old, [...proposals, newer])?.id).toBe(newer.id);
    expect(findReplacement(old, [old])).toBeUndefined();
  });

  it('treats unchanged text as unchanged', () => {
    const content = byId(1).proposed!;
    expect(sameContent(content, { ...content, tags: [...content.tags] })).toBe(true);
    expect(sameContent(content, { ...content, bodyMd: `${content.bodyMd}\n` })).toBe(true);
    expect(sameContent(content, { ...content, title: 'Other' })).toBe(false);
  });
});
