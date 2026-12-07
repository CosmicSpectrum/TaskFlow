/**
 * The real system on real Postgres with fake models. The graphs and KB services are other builders'
 * code, so they are replaced here by small stand-ins; everything the eval itself does is real.
 */
import { noopLogger } from '@kb/core';
import {
  createFakeModelProvider,
  fixedClock,
  publishVersionFixture,
  testConfig,
} from '@kb/core/testing';
import {
  DEFAULT_DATA_DIR,
  articleChunks,
  articleVersions,
  articles,
  createDb,
  productChanges,
} from '@kb/db';
import { count, eq, isNull } from '@kb/db/orm';
import { type TestDatabase, startTestDatabase } from '@kb/db/testing';
import type { Proposal } from '@kb/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadChanges } from '../src/changes.ts';
import {
  type CoreServices,
  assertSafeEvalDatabase,
  createCoreSystem,
  sandboxUrl,
} from '../src/core-system.ts';
import { answer } from './helpers.ts';

describe('database safety', () => {
  it('refuses to erase the application database', () => {
    const app = 'postgres://kb:kb@localhost:5432/knowledge_brain';
    expect(() => assertSafeEvalDatabase({ DATABASE_URL: app, EVAL_DATABASE_URL: app })).toThrow(
      /erases/,
    );
    // The same database under another host name is still refused.
    expect(() =>
      assertSafeEvalDatabase({
        DATABASE_URL: app,
        EVAL_DATABASE_URL: app.replace('localhost', '127.0.0.1'),
      }),
    ).toThrow(/erases/);
    expect(() =>
      assertSafeEvalDatabase({ DATABASE_URL: app, EVAL_DATABASE_URL: `${app}_eval` }),
    ).not.toThrow();
  });

  it('gives each named sandbox its own database', () => {
    const base = 'postgres://kb:kb@localhost:5432/kb_eval';
    expect(sandboxUrl(base)).toBe(base);
    expect(sandboxUrl(base, 'q14')).toBe(`${base}_q14`);
  });
});

describe('core system', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await startTestDatabase();
  });
  afterAll(async () => {
    await database.stop();
  });

  const calls: string[] = [];
  const services: CoreServices = {
    answerQuestion: (_deps, request) => {
      calls.push(`ask ${request.question}`);
      return Promise.resolve(answer());
    },
    async ingestFeedItems(deps, items) {
      for (const item of items) {
        calls.push(`ingest ${item.changeId}`);
        await deps.db.insert(productChanges).values({
          source: 'feed',
          externalId: item.changeId,
          description: item.description,
          publishedAt: new Date(item.publishedAt),
        });
      }
      return { inserted: items.map((i) => i.changeId), skipped: [] };
    },
    async processChange(deps, changeId) {
      const [change] = await deps.db
        .select()
        .from(productChanges)
        .where(eq(productChanges.id, changeId));
      calls.push(`process ${change?.externalId}`);
      return { status: 'proposed', proposalIds: ['p1'], droppedDrafts: [] };
    },
    listProposals: (_deps, query) => {
      calls.push(`list ${query.status}`);
      const proposal = { id: 'p1', type: 'update', article: { id: 'kb-024' } };
      return Promise.resolve({ items: [proposal as Proposal] });
    },
    async acceptProposal(deps, proposalId) {
      calls.push(`accept ${proposalId}`);
      await publishVersionFixture(
        // Without embeddings, as a real accept (C14).
        { ...deps, models: createFakeModelProvider({ configured: false }) },
        { articleId: 'kb-024', replace: [['250 actions', '1,500 actions']] },
      );
      return {} as Proposal;
    },
  };

  const evalUrl = () => database.url.replace('knowledge_brain_test', 'kb_eval');

  async function system(overrides: CoreServices = services) {
    return createCoreSystem({
      config: testConfig({ env: { EVAL_DATABASE_URL: evalUrl() } }),
      models: createFakeModelProvider(),
      clock: fixedClock(),
      logger: noopLogger,
      feed: await loadChanges(DEFAULT_DATA_DIR),
      services: overrides,
    });
  }

  it('gives a named sandbox a database of its own', async () => {
    const sandbox = await (await system()).openSandbox('q99');
    await sandbox.close();

    const db = createDb(sandboxUrl(evalUrl(), 'q99'));
    try {
      expect((await db.select({ n: count() }).from(articles))[0]?.n).toBe(30);
    } finally {
      await db.$client.end();
    }
    // The server's other databases are left alone.
    expect((await database.db.select({ n: count() }).from(articles))[0]?.n).toBe(0);
  });

  it('applies changes in order, accepts what is pending and re-indexes', async () => {
    const sandbox = await (await system()).openSandbox();
    calls.length = 0;

    const applied = await sandbox.applyChanges(['CHG-001', 'CHG-004']);

    expect(calls).toEqual([
      'ingest CHG-001',
      'process CHG-001',
      'ingest CHG-004',
      'process CHG-004',
      'list pending',
      'accept p1',
    ]);
    expect(applied.changes.map((c) => [c.changeId, c.status, c.proposals])).toEqual([
      ['CHG-001', 'proposed', 1],
      ['CHG-004', 'proposed', 1],
    ]);
    expect(applied.accepted).toEqual([{ proposalId: 'p1', type: 'update', articleId: 'kb-024' }]);
    expect(applied.notAccepted).toEqual([]);
    await expect(sandbox.applyChanges(['CHG-999'])).rejects.toThrow(/CHG-999/);
    await sandbox.close();
  });

  it('lists a proposal that cannot be accepted and accepts the others', async () => {
    const outdated = { id: 'old', type: 'update', article: { id: 'kb-030' } };
    const fine = { id: 'p1', type: 'update', article: { id: 'kb-024' } };
    const sandbox = await (
      await system({
        ...services,
        listProposals: () => Promise.resolve({ items: [outdated, fine] as Proposal[] }),
        acceptProposal: (deps, id, request) =>
          id === 'old'
            ? Promise.reject(new Error('kb-030 has changed since drafting'))
            : services.acceptProposal(deps, id, request),
      })
    ).openSandbox();

    const applied = await sandbox.applyChanges(['CHG-001']);
    await sandbox.close();

    expect(applied.accepted.map((p) => p.proposalId)).toEqual(['p1']);
    expect(applied.notAccepted).toEqual([
      {
        proposalId: 'old',
        type: 'update',
        articleId: 'kb-030',
        error: 'kb-030 has changed since drafting',
      },
    ]);
  });

  it('starts from the untouched seed again and reads cited versions', async () => {
    const sandbox = await (await system()).openSandbox();
    const db = createDb(evalUrl());
    try {
      const versions = await db
        .select()
        .from(articleVersions)
        .where(eq(articleVersions.articleId, 'kb-024'));
      expect(versions.map((v) => v.versionNo)).toEqual([1]);
      await expect(sandbox.getVersion(versions[0]?.id ?? '')).resolves.toMatchObject({
        articleId: 'kb-024',
        versionNo: 1,
        title: 'Automation actions and monthly limits',
      });
      await expect(sandbox.getVersion('00000000-0000-4000-8000-000000000000')).resolves.toBeNull();

      const chunks = await db.select({ n: count() }).from(articleChunks);
      const unembedded = await db
        .select({ n: count() })
        .from(articleChunks)
        .where(isNull(articleChunks.embedding));
      expect(chunks[0]?.n).toBeGreaterThanOrEqual(30);
      expect(unembedded[0]?.n).toBe(0);
    } finally {
      await db.$client.end();
      await sandbox.close();
    }
  });
});
