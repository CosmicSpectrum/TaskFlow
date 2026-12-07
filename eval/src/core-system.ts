/** The system under test: `@kb/core` called in-process, one database per sandbox (D12). */
import {
  type Clock,
  type CoreDeps,
  type Logger,
  type ModelProvider,
  answer,
  changes,
  indexing,
  intake,
  kb,
} from '@kb/core';
import { InMemoryJobQueue } from '@kb/core/testing';
import {
  articleVersions,
  createDb,
  productChanges,
  resetDatabase,
  seedArticles,
  resolveDataDir,
} from '@kb/db';
import { and, eq } from '@kb/db/orm';
import type { Config } from '@kb/shared';

import type { EvalSystem, Sandbox } from './system.ts';

/** The services the eval drives. Overridable so the flow can be tested without the graphs. */
export interface CoreServices {
  answerQuestion: typeof answer.answerQuestion;
  ingestFeedItems: typeof intake.ingestFeedItems;
  processChange: typeof changes.processChange;
  listProposals: typeof kb.listProposals;
  acceptProposal: typeof kb.acceptProposal;
}

const CORE_SERVICES: CoreServices = {
  answerQuestion: answer.answerQuestion,
  ingestFeedItems: intake.ingestFeedItems,
  processChange: changes.processChange,
  listProposals: kb.listProposals,
  acceptProposal: kb.acceptProposal,
};

const REVIEWER = 'eval';

const databaseName = (url: string) => decodeURIComponent(new URL(url).pathname.slice(1));

/** `…/knowledge_brain_eval` → `…/knowledge_brain_eval_q14` for the sandbox `q14`. */
export function sandboxUrl(baseUrl: string, name?: string): string {
  if (!name) return baseUrl;
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname}_${name}`;
  return url.toString();
}

/** The eval drops every table of its database, so it must never be the application's. */
export function assertSafeEvalDatabase(
  config: Pick<Config, 'DATABASE_URL' | 'EVAL_DATABASE_URL'>,
): void {
  const evalName = databaseName(config.EVAL_DATABASE_URL);
  if (!evalName || evalName === databaseName(config.DATABASE_URL)) {
    throw new Error(
      'EVAL_DATABASE_URL must name a database other than the one in DATABASE_URL: the eval erases it.',
    );
  }
}

/** Chunks and embeds the knowledge base; the eval must not run on a keyword-only index. */
async function indexAll(deps: CoreDeps): Promise<void> {
  const { pending } = await indexing.backfill(deps);
  if (pending > 0) {
    throw new Error(`${pending} chunks have no embedding (check the API key and MODEL_EMBEDDINGS)`);
  }
}

export interface CoreSystemOptions {
  config: Config;
  models: ModelProvider;
  clock: Clock;
  logger: Logger;
  feed: readonly intake.FeedItem[];
  services?: CoreServices;
}

export function createCoreSystem(options: CoreSystemOptions): EvalSystem {
  const { config, models, clock, logger, feed, services = CORE_SERVICES } = options;
  assertSafeEvalDatabase(config);

  return {
    async openSandbox(name) {
      const url = sandboxUrl(config.EVAL_DATABASE_URL, name);
      await resetDatabase(url);
      const db = createDb(url, { applicationName: 'kb-eval' });
      // The eval runs the jobs itself (processChange, backfill), so queued jobs are only recorded.
      const queue = new InMemoryJobQueue();
      const deps: CoreDeps = { db, models, queue, config, logger, clock };
      try {
        await seedArticles(db, { dataDir: resolveDataDir({ DATA_DIR: config.DATA_DIR }) });
        await indexAll(deps);
      } catch (error) {
        await db.$client.end();
        throw error;
      }
      return createSandbox(deps, feed, services);
    },
  };
}

function createSandbox(
  deps: CoreDeps,
  feed: readonly intake.FeedItem[],
  services: CoreServices,
): Sandbox {
  const { db } = deps;
  return {
    ask: (question, conversationId) => services.answerQuestion(deps, { question, conversationId }),

    async getVersion(versionId) {
      const [version] = await db
        .select({
          articleId: articleVersions.articleId,
          versionNo: articleVersions.versionNo,
          title: articleVersions.title,
          bodyMd: articleVersions.bodyMd,
        })
        .from(articleVersions)
        .where(eq(articleVersions.id, versionId));
      return version ?? null;
    },

    async applyChanges(changeIds) {
      const processed = [];
      // One at a time, as the feed delivers them: a correction supersedes what is already pending.
      for (const changeId of changeIds) {
        const item = feed.find((f) => f.changeId === changeId);
        if (!item) throw new Error(`${changeId} is not in the product changes file`);
        await services.ingestFeedItems(deps, [item]);
        const [stored] = await db
          .select({ id: productChanges.id })
          .from(productChanges)
          .where(and(eq(productChanges.source, 'feed'), eq(productChanges.externalId, changeId)));
        if (!stored) throw new Error(`${changeId} was not stored`);
        const result = await services.processChange(deps, stored.id);
        processed.push({
          changeId,
          status: result.status,
          proposals: result.proposalIds.length,
          droppedDrafts: result.droppedDrafts.map((d) => `${d.articleId ?? 'new'}: ${d.error}`),
        });
      }

      const { items } = await services.listProposals(deps, { status: 'pending' });
      const accepted = [];
      const notAccepted = [];
      for (const proposal of items) {
        const entry = {
          proposalId: proposal.id,
          type: proposal.type,
          articleId: proposal.article?.id ?? null,
        };
        try {
          await services.acceptProposal(deps, proposal.id, {
            reviewer: REVIEWER,
            reason: undefined,
          });
          accepted.push(entry);
        } catch (error) {
          // Reported, not thrown: the "after" question still shows what the knowledge base says.
          const reason = error instanceof Error ? error.message : String(error);
          notAccepted.push({ ...entry, error: reason });
        }
      }
      // Accepting stores chunks without embeddings (C14); the worker would do this next.
      await indexAll(deps);
      return { changes: processed, accepted, notAccepted };
    },

    close: () => db.$client.end(),
  };
}
