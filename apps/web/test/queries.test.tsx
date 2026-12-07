import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import { setTransport } from '../src/api/client.ts';
import {
  keys,
  useAcceptProposal,
  useCreateChange,
  useProposals,
  useUpdateArticle,
} from '../src/api/queries.ts';
import { uuid } from '../src/mock/fixtures.ts';
import { createMockFetch } from '../src/mock/server.ts';
import { testQueryClient } from './render.tsx';

describe('query hooks', () => {
  const urls: string[] = [];
  beforeEach(() => {
    urls.length = 0;
    const mock = createMockFetch({ delayMs: 0 });
    setTransport((url, init) => {
      urls.push(url);
      return mock(url, init);
    });
  });

  const watched = {
    articles: keys.article('kb-024'),
    proposals: keys.proposal(uuid(5, 1)),
    changes: keys.changes,
    conversations: keys.conversation('c'),
    gaps: keys.gaps,
  };

  function setup<T>(hook: () => T) {
    const client = testQueryClient();
    for (const key of Object.values(watched)) client.setQueryData(key, {});
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const stale = () =>
      Object.entries(watched)
        .filter(([, key]) => client.getQueryState(key)?.isInvalidated)
        .map(([name]) => name);
    return { ...renderHook(hook, { wrapper }), stale };
  }

  it('asks only for pending proposals for the badge and toast', async () => {
    const { result } = setup(() => useProposals('pending'));
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(urls).toContain('/api/proposals?status=pending');
    expect(result.current.data!.items.every((p) => p.status === 'pending')).toBe(true);
  });

  it('refreshes queue, article, changes and answers after accepting', async () => {
    const { result, stale } = setup(() => useAcceptProposal(uuid(5, 1)));
    result.current.mutate({ reviewer: 'Dana' });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(stale()).toEqual(['articles', 'proposals', 'changes', 'conversations']);
  });

  it('refreshes after a 409 too, because what is on screen is stale', async () => {
    const { result, stale } = setup(() => useUpdateArticle('kb-024'));
    result.current.mutate({
      baseVersionId: uuid(1, 999),
      author: 'Dana',
      title: 't',
      category: 'Boards',
      tags: [],
      bodyMd: 'b',
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.code).toBe('OUTDATED');
    expect(stale()).toEqual(['articles', 'proposals', 'conversations']);
  });

  it('only refreshes the feed after submitting a change', async () => {
    const { result, stale } = setup(() => useCreateChange());
    result.current.mutate({ text: 'Guests can comment', author: 'Dana' });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(stale()).toEqual(['changes']);
  });
});
