/**
 * The real core (intake, change graph, review, indexing, answer graph) on real Postgres, with
 * scripted fake models. Only the model replies are made up.
 */
import type { BaseMessage } from '@langchain/core/messages';
import { type changes, noopLogger } from '@kb/core';
import {
  ScriptedChatModel,
  type StructuredReply,
  createFakeModelProvider,
  fixedClock,
  testConfig,
} from '@kb/core/testing';
import {
  DEFAULT_DATA_DIR,
  articleChunks,
  articleVersions,
  articles,
  createDb,
  proposals,
} from '@kb/db';
import { count, eq, isNull } from '@kb/db/orm';
import { type TestDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadChanges } from '../src/changes.ts';
import { checkAnswer } from '../src/checks.ts';
import { assertSafeEvalDatabase, createCoreSystem, sandboxUrl } from '../src/core-system.ts';
import { expectation } from './helpers.ts';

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

const promptText = (messages: BaseMessage[]) => messages.map((m) => m.text).join('\n');

/** A fake model that answers every call from the prompt it is given. */
const scripted = (reply: (prompt: string) => StructuredReply) =>
  new ScriptedChatModel({
    responses: [(messages) => reply(promptText(messages))],
    repeatLast: true,
  });

/** The number the answer graph's prompt gave to an article. */
const sourceNumber = (prompt: string, articleId: string) =>
  Number(new RegExp(`<source n="(\\d+)" article="${articleId}"`).exec(prompt)?.[1] ?? 0);

const NEW_LINE = '**Standard:** 1,500 actions per month';

/** Normalize reply, as the model returns it ("" = corrects nothing). */
function normalized(correctsChangeId: string): changes.NormalizedChangeOutput {
  return {
    title: 'Higher monthly automation limits',
    changeType: 'update',
    summary: 'The Standard plan limit rises.',
    facts: ['The Standard plan includes 1,500 automation actions per month.'],
    features: ['automations'],
    renames: [],
    plans: ['Standard'],
    limitsChanged: [{ plan: 'Standard', limit: 'actions per month', from: '250', to: '1,500' }],
    effectiveDates: [{ date: '2026-12-01', what: 'new limits apply' }],
    searchQueries: ['automation actions monthly limits'],
    correctsChangeId,
  };
}

/** Both graphs, deciding that only kb-024 is affected: its Standard limit becomes 1,500. */
function fakeModels() {
  return createFakeModelProvider({
    chat: {
      normalize: scripted((prompt) =>
        normalized(prompt.includes('Correction to') ? 'CHG-001' : ''),
      ),
      screen: scripted((prompt) =>
        /^id: kb-024$/m.test(prompt)
          ? { how: 'contradicts', evidenceQuote: '250 actions per month', reason: 'old limit' }
          : { how: 'unrelated', evidenceQuote: '', reason: 'about something else' },
      ),
      plan: scripted(() => ({
        actions: [
          {
            type: 'update',
            articleId: 'kb-024',
            title: '',
            category: 'none',
            replacementArticleId: '',
            changeQuote: 'monthly automation and integration action limits are increasing',
            rationale: 'kb-024 states the old limit.',
          },
        ],
      })),
      draft: scripted(() => ({
        edits: [
          { find: '**Standard:** 250 actions per month', replace: NEW_LINE, reason: 'new limit' },
        ],
      })),
      grade: scripted((prompt) => ({
        questionType: 'support',
        grades: [
          { source: sourceNumber(prompt, 'kb-024'), relevant: true, answers: 'the question' },
        ],
      })),
      answer: scripted((prompt) => ({
        status: 'answered',
        answer: 'The Standard plan includes 1,500 actions per month [1].',
        citations: [
          { source: sourceNumber(prompt, 'kb-024'), quote: 'Standard: 1,500 actions per month' },
        ],
        missingPart: '',
      })),
      verify: scripted(() => ({ supported: true, unsupportedClaims: [] })),
    },
  });
}

describe('core system', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await startTestDatabase();
  });
  afterAll(async () => {
    await database.stop();
  });

  const evalUrl = () => database.url.replace('knowledge_brain_test', 'kb_eval');

  async function system() {
    return createCoreSystem({
      config: testConfig({ env: { EVAL_DATABASE_URL: evalUrl() } }),
      models: fakeModels(),
      clock: fixedClock(),
      logger: noopLogger,
      feed: await loadChanges(DEFAULT_DATA_DIR),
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

  it('applies a change and its correction, accepts, re-indexes and answers from it', async () => {
    const sandbox = await (await system()).openSandbox();
    const applied = await sandbox.applyChanges(['CHG-001', 'CHG-004']);

    expect(applied.changes.map((c) => [c.changeId, c.status, c.proposals])).toEqual([
      ['CHG-001', 'proposed', 1],
      ['CHG-004', 'proposed', 1],
    ]);
    // The correction superseded the first proposal, so only its own is accepted.
    expect(applied.accepted.map((p) => [p.type, p.articleId])).toEqual([['update', 'kb-024']]);
    expect(applied.notAccepted).toEqual([]);

    const reply = await sandbox.ask('How many actions does the Standard plan include?');
    const cited = new Map(
      await Promise.all(
        reply.citations.map(
          async (c) => [c.versionId, await sandbox.getVersion(c.versionId)] as const,
        ),
      ),
    );
    const after = expectation({ requiresUpdatedCitation: true, forbiddenTokens: ['1,000'] });
    expect(checkAnswer(after, reply, cited)).toEqual([]);
    expect([...cited.values()].map((v) => v?.versionNo)).toEqual([2]);

    const db = createDb(evalUrl());
    try {
      const statuses = await db.select({ status: proposals.status }).from(proposals);
      expect(statuses.map((p) => p.status).sort()).toEqual(['accepted', 'superseded']);
      const unembedded = await db
        .select({ n: count() })
        .from(articleChunks)
        .where(isNull(articleChunks.embedding));
      expect(unembedded[0]?.n).toBe(0);
    } finally {
      await db.$client.end();
    }
    await expect(sandbox.applyChanges(['CHG-999'])).rejects.toThrow(/CHG-999/);
    await sandbox.close();
  });

  it('lists a proposal that became outdated and accepts the other', async () => {
    const sandbox = await (await system()).openSandbox();
    // Two unrelated changes, both drafted against version 1 of kb-024.
    const applied = await sandbox.applyChanges(['CHG-001', 'CHG-002']);
    await sandbox.close();

    expect(applied.accepted).toHaveLength(1);
    expect(applied.notAccepted).toHaveLength(1);
    expect(applied.notAccepted[0]).toMatchObject({ type: 'update', articleId: 'kb-024' });
    expect(applied.notAccepted[0]?.error).toMatch(/kb-024|changed|outdated|version/i);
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
