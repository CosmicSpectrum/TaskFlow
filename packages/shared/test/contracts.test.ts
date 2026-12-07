import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  API_ROUTES,
  AcceptProposalRequestSchema,
  AskRequestSchema,
  ErrorEnvelopeSchema,
  ERROR_HTTP_STATUS,
  ListArticlesQuerySchema,
  ProposalSchema,
  RejectProposalRequestSchema,
  UpdateArticleRequestSchema,
  buildPath,
  errorEnvelope,
  isGapReason,
  makeAskRequestSchema,
  parseConfig,
  isLlmConfigured,
} from '../src/index.ts';

const uuid = '0b9c6f7e-3f4a-4c2b-9d1e-2a3b4c5d6e7f';

describe('AskRequest', () => {
  it('accepts a question up to the default limit of 1,000 characters', () => {
    expect(AskRequestSchema.safeParse({ question: 'a'.repeat(1000) }).success).toBe(true);
  });

  it('refuses a question of 1,001 characters', () => {
    expect(AskRequestSchema.safeParse({ question: 'a'.repeat(1001) }).success).toBe(false);
  });

  it('refuses an empty or whitespace-only question', () => {
    expect(AskRequestSchema.safeParse({ question: '   ' }).success).toBe(false);
  });

  it('uses the configured limit', () => {
    const schema = makeAskRequestSchema(10);
    expect(schema.safeParse({ question: 'a'.repeat(11) }).success).toBe(false);
  });

  it('accepts an optional uuid conversationId', () => {
    expect(AskRequestSchema.safeParse({ question: 'Hi?', conversationId: uuid }).success).toBe(
      true,
    );
    expect(AskRequestSchema.safeParse({ question: 'Hi?', conversationId: 'abc' }).success).toBe(
      false,
    );
  });
});

describe('RejectProposalRequest (C8: reason is optional)', () => {
  it('accepts a rejection without a reason', () => {
    expect(RejectProposalRequestSchema.parse({ reviewer: 'Dana' })).toEqual({ reviewer: 'Dana' });
  });

  it('treats an empty reason as no reason', () => {
    expect(
      RejectProposalRequestSchema.parse({ reviewer: 'Dana', reason: '  ' }).reason,
    ).toBeUndefined();
  });

  it('trims the reason', () => {
    expect(RejectProposalRequestSchema.parse({ reviewer: 'Dana', reason: ' Stale. ' }).reason).toBe(
      'Stale.',
    );
  });

  it('requires a reviewer name', () => {
    expect(RejectProposalRequestSchema.safeParse({ reviewer: ' ' }).success).toBe(false);
    expect(RejectProposalRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('AcceptProposalRequest', () => {
  it('accepts reviewer-edited content (edit-and-accept)', () => {
    const parsed = AcceptProposalRequestSchema.parse({
      reviewer: 'Dana',
      edited: { title: 'T', category: 'Automations', tags: ['a'], bodyMd: 'Yes.' },
    });
    expect(parsed.edited?.category).toBe('Automations');
  });

  it('refuses an unknown category', () => {
    const result = AcceptProposalRequestSchema.safeParse({
      reviewer: 'Dana',
      edited: { title: 'T', category: 'Billing', tags: [], bodyMd: 'x' },
    });
    expect(result.success).toBe(false);
  });
});

describe('UpdateArticleRequest', () => {
  const valid = {
    baseVersionId: uuid,
    author: 'Noa',
    title: 'Status column',
    category: 'Boards',
    tags: ['status'],
    bodyMd: 'Up to 40 labels.',
  };

  it('requires the base version (optimistic lock)', () => {
    expect(UpdateArticleRequestSchema.safeParse(valid).success).toBe(true);
    const { baseVersionId: _omit, ...withoutBase } = valid;
    expect(UpdateArticleRequestSchema.safeParse(withoutBase).success).toBe(false);
  });

  it('limits tags', () => {
    const tags = Array.from({ length: 21 }, (_, i) => `t${i}`);
    expect(UpdateArticleRequestSchema.safeParse({ ...valid, tags }).success).toBe(false);
  });
});

describe('ListArticlesQuery', () => {
  it('coerces pagination from the query string and applies defaults', () => {
    expect(ListArticlesQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(ListArticlesQuerySchema.parse({ page: '2', pageSize: '50' })).toMatchObject({
      page: 2,
      pageSize: 50,
    });
  });

  it('caps the page size', () => {
    expect(ListArticlesQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
  });

  it('accepts a category with spaces and ampersand', () => {
    expect(ListArticlesQuerySchema.parse({ category: 'Plans & Billing' }).category).toBe(
      'Plans & Billing',
    );
  });
});

describe('Error envelope', () => {
  it('maps codes to HTTP statuses', () => {
    expect(ERROR_HTTP_STATUS).toEqual({
      VALIDATION_ERROR: 400,
      NOT_FOUND: 404,
      OUTDATED: 409,
      NOT_PENDING: 409,
      RATE_LIMITED: 429,
      INTERNAL: 500,
      LLM_NOT_CONFIGURED: 503,
    });
  });

  it('builds envelopes that validate, with and without details', () => {
    const outdated = errorEnvelope('OUTDATED', 'Article changed', {
      baseVersionId: uuid,
      currentVersionId: uuid,
      currentVersionNo: 2,
    });
    expect(ErrorEnvelopeSchema.parse(outdated)).toEqual(outdated);
    expect(errorEnvelope('NOT_FOUND', 'No such article')).toEqual({
      error: { code: 'NOT_FOUND', message: 'No such article' },
    });
  });

  it('refuses unknown codes', () => {
    expect(ErrorEnvelopeSchema.safeParse({ error: { code: 'TEAPOT', message: 'x' } }).success).toBe(
      false,
    );
  });
});

describe('Knowledge gaps (C9)', () => {
  it('counts only not_covered and verification_failed as gaps', () => {
    expect(isGapReason('not_covered')).toBe(true);
    expect(isGapReason('verification_failed')).toBe(true);
    expect(isGapReason('off_topic')).toBe(false);
    expect(isGapReason('injection')).toBe(false);
  });
});

describe('Proposal', () => {
  it('allows the trace to be omitted (list responses)', () => {
    const proposal = {
      id: uuid,
      type: 'archive',
      status: 'pending',
      change: { id: uuid, externalId: 'manual-1', title: null },
      article: { id: 'kb-009', title: 'Guests' },
      baseVersion: { id: uuid, versionNo: 1 },
      currentVersion: { id: uuid, versionNo: 1 },
      isOutdated: false,
      proposed: null,
      base: { title: 'Guests', category: 'Boards', tags: [], bodyMd: 'x' },
      edits: [],
      rationale: 'Stale.',
      evidence: [{ source: 'change', quote: 'guests can edit' }],
      appliedLessons: [],
      warnings: [],
      reviewer: null,
      reviewReason: null,
      reviewerEdited: false,
      reviewedAt: null,
      resultingVersionId: null,
      createdAt: '2026-12-07T10:00:00.000Z',
      updatedAt: '2026-12-07T10:00:00.000Z',
    };
    expect(ProposalSchema.safeParse(proposal).success).toBe(true);
    expect(
      ProposalSchema.safeParse({ ...proposal, evidence: [{ source: 'article', quote: 'x' }] })
        .success,
    ).toBe(false);
  });
});

describe('API route map', () => {
  it('has unique method + path pairs', () => {
    const keys = Object.values(API_ROUTES).map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('converts every schema to JSON Schema (OpenAPI)', () => {
    for (const contract of Object.values(API_ROUTES)) {
      for (const part of ['params', 'query', 'body'] as const) {
        const schema = (contract as Partial<Record<typeof part, z.ZodType>>)[part];
        if (schema) expect(() => z.toJSONSchema(schema, { io: 'input' })).not.toThrow();
      }
      expect(() => z.toJSONSchema(contract.response, { io: 'output' })).not.toThrow();
    }
  });

  it('declares path params for every placeholder', () => {
    for (const contract of Object.values(API_ROUTES)) {
      const placeholders = [...contract.path.matchAll(/:(\w+)/g)].map((m) => m[1]);
      const params = 'params' in contract ? Object.keys(contract.params.shape) : [];
      expect(params.sort()).toEqual(placeholders.sort());
    }
  });

  it('builds paths with encoded params', () => {
    expect(buildPath(API_ROUTES.getArticleVersion.path, { id: 'kb-001', versionId: uuid })).toBe(
      `/api/articles/kb-001/versions/${uuid}`,
    );
    expect(() => buildPath(API_ROUTES.getArticle.path)).toThrow(/Missing path parameter "id"/);
  });
});

describe('Config', () => {
  it('applies the .env.example defaults and boots without an API key', () => {
    const config = parseConfig({ GOOGLE_API_KEY: '' });
    expect(config).toMatchObject({
      LLM_PROVIDER: 'google',
      EMBEDDING_DIMENSIONS: 768,
      QUESTION_MAX_CHARS: 1000,
      CHAT_HISTORY_TURNS: 3,
      WORKER_CONCURRENCY: 2,
      FEED_POLL_CRON: '* * * * *',
      LANGSMITH_TRACING: false,
    });
    expect(config.GOOGLE_API_KEY).toBeUndefined();
    expect(isLlmConfigured(config)).toBe(false);
    expect(isLlmConfigured(parseConfig({ GOOGLE_API_KEY: 'k' }))).toBe(true);
  });

  it('coerces numbers and booleans', () => {
    const config = parseConfig({ WORKER_CONCURRENCY: '4', LANGSMITH_TRACING: 'true' });
    expect(config.WORKER_CONCURRENCY).toBe(4);
    expect(config.LANGSMITH_TRACING).toBe(true);
  });

  it('trusts one proxy hop by default; 0 disables it', () => {
    expect(parseConfig({}).TRUST_PROXY_HOPS).toBe(1);
    expect(parseConfig({ TRUST_PROXY_HOPS: '0' }).TRUST_PROXY_HOPS).toBe(0);
    expect(() => parseConfig({ TRUST_PROXY_HOPS: 'true' })).toThrow(/TRUST_PROXY_HOPS/);
  });

  it('fails fast when EMBEDDING_DIMENSIONS does not match the migrations', () => {
    expect(() => parseConfig({ EMBEDDING_DIMENSIONS: '1536' })).toThrow(/EMBEDDING_DIMENSIONS/);
  });
});
