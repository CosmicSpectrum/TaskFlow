/**
 * One handler per entry of the `@kb/shared` route map. All logic lives in `@kb/core`; by the time a
 * handler runs, its input is validated.
 */
import { type CoreDeps, answer, indexing, intake, kb } from '@kb/core';
import { productChanges } from '@kb/db';
import { eq } from '@kb/db/orm';
import {
  type RouteBody,
  type RouteName,
  type RouteParams,
  type RouteQuery,
  type RouteResponse,
  isLlmConfigured,
} from '@kb/shared';

import { DatabaseUnreachableError } from './errors.ts';
import { APP_VERSION } from './version.ts';

export interface RouteInput<N extends RouteName> {
  params: RouteParams<N>;
  query: RouteQuery<N>;
  body: RouteBody<N>;
}

/** The mapped type makes the compiler require exactly one handler per route, with matching types. */
export type Handlers = {
  [N in RouteName]: (deps: CoreDeps, input: RouteInput<N>) => Promise<RouteResponse<N>>;
};

export const handlers: Handlers = {
  // Articles
  listArticles: (deps, { query }) => kb.listArticles(deps, query),
  getArticle: (deps, { params }) => kb.getArticle(deps, params.id),
  updateArticle: (deps, { params, body }) => kb.editArticle(deps, params.id, body),
  archiveArticle: (deps, { params, body }) => kb.archiveArticle(deps, params.id, body),
  rollbackArticle: (deps, { params, body }) => kb.rollbackArticle(deps, params.id, body),
  listArticleVersions: (deps, { params }) => kb.listArticleVersions(deps, params.id),
  getArticleVersion: (deps, { params }) => kb.getArticleVersion(deps, params.id, params.versionId),

  // Product changes
  listChanges: (deps, { query }) => kb.listChanges(deps, query),
  getChange: (deps, { params }) => kb.getChange(deps, params.id),
  createChange: (deps, { body }) => intake.submitManualChange(deps, body),

  // Proposals
  listProposals: (deps, { query }) => kb.listProposals(deps, query),
  getProposal: (deps, { params }) => kb.getProposal(deps, params.id),
  acceptProposal: (deps, { params, body }) => kb.acceptProposal(deps, params.id, body),
  rejectProposal: (deps, { params, body }) => kb.rejectProposal(deps, params.id, body),
  regenerateProposal: (deps, { params, body }) => kb.requestRegenerate(deps, params.id, body),

  // Answering
  ask: (deps, { body }) => answer.answerQuestion(deps, body),
  getConversation: (deps, { params }) => answer.getConversation(deps, params.id),
  listGaps: (deps) => answer.listGaps(deps),

  // System
  getStatus: async ({ db, config }) => ({
    llmConfigured: isLlmConfigured(config),
    embeddingsPending: await indexing.countPendingEmbeddings(db),
    changesProcessing: await db.$count(productChanges, eq(productChanges.status, 'processing')),
    version: APP_VERSION,
  }),
  health: async ({ db }) => {
    try {
      await db.$client.query('SELECT 1');
    } catch (error) {
      throw new DatabaseUnreachableError(error);
    }
    return { status: 'ok' };
  },
};
