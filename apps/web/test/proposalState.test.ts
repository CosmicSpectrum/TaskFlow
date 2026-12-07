import type { Proposal } from '@kb/shared';
import { beforeAll, describe, expect, it } from 'vitest';

import { apiRequest, setTransport } from '../src/api/client.ts';
import { uuid } from '../src/mock/fixtures.ts';
import { createMockFetch } from '../src/mock/server.ts';
import {
  filterProposals,
  findCorrection,
  groupByChange,
  reviewActions,
  reviewPhase,
  sameContent,
} from '../src/pages/review/proposalState.ts';

describe('review phase', () => {
  it.each([
    ['pending', false, 'pending'],
    ['pending', true, 'outdated'],
    ['superseded', false, 'superseded'],
    ['accepted', false, 'accepted'],
    ['rejected', false, 'rejected'],
  ] as const)('%s (outdated: %s) is %s', (status, isOutdated, phase) => {
    expect(reviewPhase({ status, isOutdated })).toBe(phase);
  });

  const none = { accept: false, editAndAccept: false, reject: false };

  it('allows accept, edit and reject on a fresh proposal', () => {
    expect(reviewActions('update', 'pending')).toEqual({
      accept: true,
      editAndAccept: true,
      reject: true,
    });
  });

  it('never offers editing for an archive proposal', () => {
    expect(reviewActions('archive', 'pending').editAndAccept).toBe(false);
  });

  it('blocks accepting an outdated proposal but allows rejecting it', () => {
    expect(reviewActions('update', 'outdated')).toEqual({ ...none, reject: true });
  });

  it.each(['superseded', 'accepted', 'rejected'] as const)(
    'disables everything when %s',
    (phase) => {
      expect(reviewActions('update', phase)).toEqual(none);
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

  it('finds the correcting change of a superseded proposal', () => {
    expect(findCorrection(byId(3), changes)?.externalId).toBe('CHG-004');
    expect(findCorrection(byId(1), changes)).toBeUndefined();
  });

  it('treats unchanged text as unchanged', () => {
    const content = byId(1).proposed!;
    expect(sameContent(content, { ...content, tags: [...content.tags] })).toBe(true);
    expect(sameContent(content, { ...content, bodyMd: `${content.bodyMd}\n` })).toBe(true);
    expect(sameContent(content, { ...content, title: 'Other' })).toBe(false);
  });
});
