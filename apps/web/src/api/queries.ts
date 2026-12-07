import type { ListArticlesQuery, RouteBodyInput } from '@kb/shared';
import {
  type QueryKey,
  QueryClient,
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import { ApiError, apiRequest } from './client.ts';

/** Polling only (C13): no websockets or server-sent events. */
export const POLL_MS = { changes: 5_000, proposals: 10_000, status: 10_000, regeneration: 3_000 };

/** Hierarchical keys, so a mutation can invalidate a whole family by its first element. */
export const keys = {
  articles: ['articles'],
  articleList: (query: Partial<ListArticlesQuery>) => ['articles', 'list', query],
  article: (id: string) => ['articles', 'detail', id],
  versions: (id: string) => ['articles', 'versions', id],
  // Versions are immutable, so they live outside the invalidated family.
  version: (id: string, versionId: string) => ['version', id, versionId],
  proposals: ['proposals'],
  proposalList: (scope: 'all' | 'pending') => ['proposals', 'list', scope],
  proposal: (id: string) => ['proposals', 'detail', id],
  changes: ['changes'],
  conversations: ['conversations'],
  conversation: (id: string) => ['conversations', id],
  gaps: ['gaps'],
  status: ['status'],
} as const;

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 2_000,
        // A 4xx will not fix itself; only retry network and server errors.
        retry: (failures, error) => {
          const clientError =
            error instanceof ApiError && error.status >= 400 && error.status < 500;
          return !clientError && failures < 1;
        },
      },
    },
  });
}

// --- Queries ------------------------------------------------------------------

export function useStatus() {
  return useQuery({
    queryKey: keys.status,
    queryFn: () => apiRequest('getStatus'),
    refetchInterval: POLL_MS.status,
  });
}

export function useArticles(query: Partial<ListArticlesQuery>) {
  return useQuery({
    queryKey: keys.articleList(query),
    queryFn: () => apiRequest('listArticles', { query }),
    placeholderData: keepPreviousData,
  });
}

export function useArticle(id: string | undefined) {
  return useQuery({
    queryKey: keys.article(id ?? ''),
    queryFn: () => apiRequest('getArticle', { params: { id: id! } }),
    enabled: id !== undefined,
  });
}

export function useVersions(id: string) {
  return useQuery({
    queryKey: keys.versions(id),
    queryFn: () => apiRequest('listArticleVersions', { params: { id } }),
  });
}

export function useVersion(id: string, versionId: string | undefined) {
  return useQuery({
    queryKey: keys.version(id, versionId ?? ''),
    queryFn: () => apiRequest('getArticleVersion', { params: { id, versionId: versionId! } }),
    enabled: versionId !== undefined,
    staleTime: Infinity,
  });
}

export function useChanges() {
  return useQuery({
    queryKey: keys.changes,
    queryFn: () => apiRequest('listChanges'),
    refetchInterval: POLL_MS.changes,
  });
}

/** `pending` feeds the badge and the new-proposal toast; `all` feeds the review queue. */
export function useProposals(scope: 'all' | 'pending') {
  return useQuery({
    queryKey: keys.proposalList(scope),
    queryFn: () =>
      apiRequest('listProposals', { query: scope === 'pending' ? { status: 'pending' } : {} }),
    refetchInterval: POLL_MS.proposals,
  });
}

export function useProposal(id: string | undefined, { fastPoll = false } = {}) {
  return useQuery({
    queryKey: keys.proposal(id ?? ''),
    queryFn: () => apiRequest('getProposal', { params: { id: id! } }),
    enabled: id !== undefined,
    refetchInterval: fastPoll ? POLL_MS.regeneration : POLL_MS.proposals,
  });
}

export function useConversation(id: string | undefined) {
  return useQuery({
    queryKey: keys.conversation(id ?? ''),
    queryFn: () => apiRequest('getConversation', { params: { id: id! } }),
    enabled: id !== undefined,
  });
}

export function useGaps() {
  return useQuery({ queryKey: keys.gaps, queryFn: () => apiRequest('listGaps') });
}

// --- Mutations ----------------------------------------------------------------

/** What each kind of write makes stale. */
const STALE_AFTER = {
  // A new version can outdate proposals and mark earlier citations "updated since".
  articleWrite: [keys.articles, keys.proposals, keys.conversations, keys.status],
  review: [keys.proposals, keys.articles, keys.changes, keys.conversations, keys.status],
  newChange: [keys.changes, keys.status],
  ask: [keys.gaps],
} satisfies Record<string, readonly QueryKey[]>;

/**
 * Invalidates on success *and* failure: a 409 means what is on screen is stale, so it has to be
 * refetched too.
 */
function useApiMutation<TVariables, TData>(
  mutationFn: (variables: TVariables) => Promise<TData>,
  stale: readonly QueryKey[],
) {
  const queryClient = useQueryClient();
  return useMutation<TData, ApiError, TVariables>({
    mutationFn,
    onSettled: () =>
      Promise.all(stale.map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });
}

export function useUpdateArticle(id: string) {
  return useApiMutation(
    (body: RouteBodyInput<'updateArticle'>) =>
      apiRequest('updateArticle', { params: { id }, body }),
    STALE_AFTER.articleWrite,
  );
}

export function useArchiveArticle(id: string) {
  return useApiMutation(
    (body: RouteBodyInput<'archiveArticle'>) =>
      apiRequest('archiveArticle', { params: { id }, body }),
    STALE_AFTER.articleWrite,
  );
}

export function useRollbackArticle(id: string) {
  return useApiMutation(
    (body: RouteBodyInput<'rollbackArticle'>) =>
      apiRequest('rollbackArticle', { params: { id }, body }),
    STALE_AFTER.articleWrite,
  );
}

export function useCreateChange() {
  return useApiMutation(
    (body: RouteBodyInput<'createChange'>) => apiRequest('createChange', { body }),
    STALE_AFTER.newChange,
  );
}

export function useAcceptProposal(id: string) {
  return useApiMutation(
    (body: RouteBodyInput<'acceptProposal'>) =>
      apiRequest('acceptProposal', { params: { id }, body }),
    STALE_AFTER.review,
  );
}

export function useRejectProposal(id: string) {
  return useApiMutation(
    (body: RouteBodyInput<'rejectProposal'>) =>
      apiRequest('rejectProposal', { params: { id }, body }),
    STALE_AFTER.review,
  );
}

export function useRegenerateProposal() {
  return useApiMutation(
    ({ id, reviewer }: { id: string; reviewer: string }) =>
      apiRequest('regenerateProposal', { params: { id }, body: { reviewer } }),
    STALE_AFTER.review,
  );
}

export function useAsk() {
  return useApiMutation(
    (body: RouteBodyInput<'ask'>) => apiRequest('ask', { body }),
    STALE_AFTER.ask,
  );
}
