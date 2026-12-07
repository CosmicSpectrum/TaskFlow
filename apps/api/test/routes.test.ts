/**
 * Every route of the shared route map through `inject()`: happy path (what reaches core, what comes
 * back), validation, and each error the contract says it can return. Core is replaced by doubles.
 */
import {
  LlmNotConfiguredError,
  NotFoundError,
  NotPendingError,
  OutdatedError,
  answer,
  indexing,
  intake,
  kb,
} from '@kb/core';
import type * as Core from '@kb/core';
import {
  API_ROUTES,
  ERROR_HTTP_STATUS,
  type ErrorCode,
  type ErrorEnvelope,
  type RouteName,
  type ValidationErrorDetails,
} from '@kb/shared';
import type { InjectOptions } from 'fastify';
import { type Mock, beforeEach, describe, expect, it, vi } from 'vitest';

import { testApp } from './support/app.ts';
import {
  OTHER_UUID,
  UUID,
  articleDetail,
  articleVersion,
  askResponse,
  productChange,
  proposal,
} from './support/fixtures.ts';

vi.mock('@kb/core', async (importOriginal) => {
  const actual = await importOriginal<typeof Core>();
  /** The namespace with every function replaced by a mock. */
  const doubles = (namespace: object) =>
    Object.fromEntries(
      Object.entries(namespace).map(([name, value]) => [
        name,
        typeof value === 'function' ? vi.fn() : (value as unknown),
      ]),
    );
  return {
    ...actual,
    kb: doubles(actual.kb),
    answer: doubles(actual.answer),
    intake: doubles(actual.intake),
    indexing: { ...actual.indexing, countPendingEmbeddings: vi.fn() },
  };
});

interface RouteCase {
  url: string;
  payload?: object;
  /** The core function behind the route; none for `/health`. */
  core?: () => unknown;
  /** Arguments after `deps`. */
  args?: unknown[];
  /** What core returns and the route must send back unchanged. */
  result: unknown;
  /** A request the contract rejects, and the path the issue must point at. */
  invalid?: { url?: string; payload?: object; path: string };
}

const write = { baseVersionId: UUID, author: 'Dana' };
const content = { title: 'Boards', category: 'Boards', tags: ['a'], bodyMd: 'Body' };

const CASES: Record<RouteName, RouteCase> = {
  listArticles: {
    url: '/api/articles?q=board&page=2',
    core: () => kb.listArticles,
    args: [{ q: 'board', page: 2, pageSize: 20 }],
    result: { items: [], total: 0, page: 2, pageSize: 20 },
    invalid: { url: '/api/articles?pageSize=1000', path: 'query.pageSize' },
  },
  getArticle: {
    url: '/api/articles/kb-001',
    core: () => kb.getArticle,
    args: ['kb-001'],
    result: articleDetail,
    invalid: { url: '/api/articles/nope', path: 'params.id' },
  },
  updateArticle: {
    url: '/api/articles/kb-001',
    payload: { ...write, ...content },
    core: () => kb.editArticle,
    args: ['kb-001', { ...write, ...content }],
    result: articleDetail,
    invalid: { payload: { ...write, ...content, title: ' ' }, path: 'body.title' },
  },
  archiveArticle: {
    url: '/api/articles/kb-001/archive',
    payload: write,
    core: () => kb.archiveArticle,
    args: ['kb-001', write],
    result: articleDetail,
    invalid: { payload: { author: 'Dana' }, path: 'body.baseVersionId' },
  },
  rollbackArticle: {
    url: '/api/articles/kb-001/rollback',
    payload: { ...write, toVersionId: OTHER_UUID },
    core: () => kb.rollbackArticle,
    args: ['kb-001', { ...write, toVersionId: OTHER_UUID }],
    result: articleDetail,
    invalid: { payload: write, path: 'body.toVersionId' },
  },
  listArticleVersions: {
    url: '/api/articles/kb-001/versions',
    core: () => kb.listArticleVersions,
    args: ['kb-001'],
    result: { items: [] },
    invalid: { url: '/api/articles/nope/versions', path: 'params.id' },
  },
  getArticleVersion: {
    url: `/api/articles/kb-001/versions/${UUID}`,
    core: () => kb.getArticleVersion,
    args: ['kb-001', UUID],
    result: articleVersion,
    invalid: { url: '/api/articles/kb-001/versions/1', path: 'params.versionId' },
  },
  listChanges: {
    url: '/api/changes?status=failed',
    core: () => kb.listChanges,
    args: [{ status: 'failed' }],
    result: { items: [productChange] },
    invalid: { url: '/api/changes?status=done', path: 'query.status' },
  },
  getChange: {
    url: `/api/changes/${UUID}`,
    core: () => kb.getChange,
    args: [UUID],
    result: productChange,
    invalid: { url: '/api/changes/CHG-001', path: 'params.id' },
  },
  createChange: {
    url: '/api/changes',
    payload: { text: 'Guests are now free.', author: 'Dana' },
    core: () => intake.submitManualChange,
    args: [{ text: 'Guests are now free.', author: 'Dana' }],
    result: productChange,
    invalid: { payload: { text: '', author: 'Dana' }, path: 'body.text' },
  },
  listProposals: {
    url: '/api/proposals?status=pending&articleId=kb-001',
    core: () => kb.listProposals,
    args: [{ status: 'pending', articleId: 'kb-001' }],
    result: { items: [proposal] },
    invalid: { url: '/api/proposals?type=delete', path: 'query.type' },
  },
  getProposal: {
    url: `/api/proposals/${UUID}`,
    core: () => kb.getProposal,
    args: [UUID],
    result: proposal,
    invalid: { url: '/api/proposals/1', path: 'params.id' },
  },
  acceptProposal: {
    url: `/api/proposals/${UUID}/accept`,
    // An empty reason counts as absent.
    payload: { reviewer: 'Dana', reason: '' },
    core: () => kb.acceptProposal,
    args: [UUID, { reviewer: 'Dana' }],
    result: proposal,
    invalid: { payload: {}, path: 'body.reviewer' },
  },
  rejectProposal: {
    url: `/api/proposals/${UUID}/reject`,
    payload: { reviewer: 'Dana', reason: 'Too broad' },
    core: () => kb.rejectProposal,
    args: [UUID, { reviewer: 'Dana', reason: 'Too broad' }],
    result: proposal,
    invalid: { payload: { reviewer: '' }, path: 'body.reviewer' },
  },
  regenerateProposal: {
    url: `/api/proposals/${UUID}/regenerate`,
    payload: { reviewer: 'Dana' },
    core: () => kb.requestRegenerate,
    args: [UUID, { reviewer: 'Dana' }],
    result: { proposalId: UUID, queued: true },
    invalid: { payload: {}, path: 'body.reviewer' },
  },
  ask: {
    url: '/api/ask',
    payload: { question: 'Can guests edit boards?' },
    core: () => answer.answerQuestion,
    args: [{ question: 'Can guests edit boards?' }],
    result: askResponse,
    invalid: { payload: { question: 'Hi', conversationId: 'x' }, path: 'body.conversationId' },
  },
  getConversation: {
    url: `/api/conversations/${UUID}`,
    core: () => answer.getConversation,
    args: [UUID],
    result: { id: UUID, turns: [] },
    invalid: { url: '/api/conversations/1', path: 'params.id' },
  },
  listGaps: {
    url: '/api/gaps',
    core: () => answer.listGaps,
    args: [],
    result: { items: [] },
  },
  getStatus: {
    url: '/api/status',
    core: () => indexing.countPendingEmbeddings,
    result: { llmConfigured: true, embeddingsPending: 3, changesProcessing: 2, version: '0.0.0' },
  },
  health: { url: '/health', result: { status: 'ok' } },
};

const THROWN: Partial<Record<ErrorCode, { error: Error; details?: unknown }>> = {
  NOT_FOUND: { error: new NotFoundError('article', 'kb-999') },
  OUTDATED: {
    error: new OutdatedError('kb-001', {
      baseVersionId: UUID,
      currentVersionId: OTHER_UUID,
      currentVersionNo: 4,
    }),
    details: { baseVersionId: UUID, currentVersionId: OTHER_UUID, currentVersionNo: 4 },
  },
  NOT_PENDING: { error: new NotPendingError(UUID, 'accepted'), details: { status: 'accepted' } },
  LLM_NOT_CONFIGURED: { error: new LlmNotConfiguredError('answer') },
};

function request(name: RouteName, override: Partial<InjectOptions> = {}): InjectOptions {
  const { url, payload } = CASES[name];
  return { method: API_ROUTES[name].method, url, ...(payload && { payload }), ...override };
}

/** Makes the core function behind `name` answer; `getStatus` returns a count, not the body. */
function coreMock(name: RouteName): Mock {
  const mock = CASES[name].core?.() as Mock;
  mock.mockResolvedValue(name === 'getStatus' ? 3 : CASES[name].result);
  return mock;
}

beforeEach(() => {
  vi.resetAllMocks();
});

it('covers every route of the contract', () => {
  expect(Object.keys(CASES).sort()).toEqual(Object.keys(API_ROUTES).sort());
});

describe.each(Object.keys(API_ROUTES) as RouteName[])('%s', (name) => {
  const contract = API_ROUTES[name];
  const { core, args, result, invalid } = CASES[name];

  it(`${contract.method} ${contract.path} answers ${contract.successStatus}`, async () => {
    const mock = core ? coreMock(name) : undefined;

    const response = await testApp().inject(request(name));

    expect(response.statusCode).toBe(contract.successStatus);
    expect(response.json()).toEqual(result);
    if (mock && args) {
      expect(mock).toHaveBeenCalledOnce();
      expect(mock.mock.calls[0]?.slice(1)).toEqual(args);
    }
  });

  if (invalid) {
    it(`rejects an invalid ${invalid.path} without calling core`, async () => {
      const mock = coreMock(name);

      const response = await testApp().inject(
        request(name, {
          ...(invalid.url && { url: invalid.url }),
          ...(invalid.payload && { payload: invalid.payload }),
        }),
      );

      expect(response.statusCode).toBe(400);
      const { error } = response.json<ErrorEnvelope>();
      expect(error.code).toBe('VALIDATION_ERROR');
      const { issues } = error.details as ValidationErrorDetails;
      expect(issues.map((issue) => issue.path)).toContain(invalid.path);
      expect(mock).not.toHaveBeenCalled();
    });
  }

  for (const code of contract.errors as readonly ErrorCode[]) {
    it(`answers ${ERROR_HTTP_STATUS[code]} ${code}`, async () => {
      const thrown = THROWN[code];
      if (!thrown) throw new Error(`No test error for ${code}`);
      coreMock(name).mockRejectedValue(thrown.error);

      const response = await testApp().inject(request(name));

      expect(response.statusCode).toBe(ERROR_HTTP_STATUS[code]);
      expect(response.json()).toEqual({
        error: {
          code,
          message: thrown.error.message,
          ...(thrown.details !== undefined && { details: thrown.details }),
        },
      });
    });
  }

  if (core) {
    it('answers 500 without leaking an unexpected error', async () => {
      coreMock(name).mockRejectedValue(new Error('password=hunter2 at db:5432'));

      const response = await testApp().inject(request(name));

      expect(response.statusCode).toBe(500);
      expect(response.json()).toEqual({
        error: { code: 'INTERNAL', message: 'Internal server error' },
      });
    });
  }
});

describe('route specifics', () => {
  it('gives core the request logger and the shared dependencies', async () => {
    coreMock('getArticle');

    await testApp().inject(request('getArticle'));

    const deps = vi.mocked(kb.getArticle).mock.calls[0]?.[0];
    expect(Object.keys(deps ?? {}).sort()).toEqual(
      ['clock', 'config', 'db', 'logger', 'models', 'queue'].sort(),
    );
    expect(deps?.logger).toHaveProperty('child');
  });

  it('limits the question length from QUESTION_MAX_CHARS', async () => {
    coreMock('ask');

    const response = await testApp({ QUESTION_MAX_CHARS: '5' }).inject(request('ask'));

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: { details: { issues: [{ path: 'body.question' }] } },
    });
  });

  it('does not send fields that are not part of the response contract', async () => {
    coreMock('getArticle').mockResolvedValue({ ...articleDetail, internalNote: 'secret' });

    const response = await testApp().inject(request('getArticle'));

    expect(response.json()).toEqual(articleDetail);
  });

  it('answers 500 when core returns something outside the contract', async () => {
    coreMock('getArticle').mockResolvedValue({ id: 'kb-001' });

    const response = await testApp().inject(request('getArticle'));

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: { code: 'INTERNAL', message: 'Internal server error' },
    });
  });
});
