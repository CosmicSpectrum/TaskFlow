import type { z } from 'zod';

import {
  ArchiveArticleRequestSchema,
  ArticleDetailSchema,
  ArticleListResponseSchema,
  ArticleVersionParamsSchema,
  ArticleVersionSchema,
  ArticleVersionsResponseSchema,
  ListArticlesQuerySchema,
  RollbackArticleRequestSchema,
  UpdateArticleRequestSchema,
} from './articles.ts';
import {
  AskRequestSchema,
  AskResponseSchema,
  ConversationSchema,
  GapListResponseSchema,
} from './ask.ts';
import {
  ChangeListResponseSchema,
  CreateChangeRequestSchema,
  ListChangesQuerySchema,
  ProductChangeSchema,
} from './changes.ts';
import { ArticleIdParamsSchema, UuidParamsSchema } from './common.ts';
import type { ErrorCode } from './errors.ts';
import {
  AcceptProposalRequestSchema,
  ListProposalsQuerySchema,
  ProposalListResponseSchema,
  ProposalSchema,
  RegenerateProposalRequestSchema,
  RegenerateProposalResponseSchema,
  RejectProposalRequestSchema,
} from './proposals.ts';
import { HealthResponseSchema, SystemStatusSchema } from './status.ts';

/**
 * The HTTP API contract: one entry per route. `api` registers handlers from it (validation,
 * serialization, OpenAPI), `web` builds typed fetchers from it.
 *
 * Every non-2xx response has the `ErrorEnvelope` body. Errors any route can return are listed in
 * `COMMON_ERRORS`; `errors` lists the route-specific ones.
 */
export type HttpMethod = 'GET' | 'POST' | 'PUT';

export interface RouteContract {
  method: HttpMethod;
  /** Fastify-style path with `:param` placeholders. */
  path: string;
  summary: string;
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
  successStatus: 200 | 201 | 202;
  response: z.ZodType;
  errors: readonly ErrorCode[];
}

/** Errors every route can return in addition to its own `errors`. */
export const COMMON_ERRORS = [
  'VALIDATION_ERROR',
  'RATE_LIMITED',
  'INTERNAL',
] as const satisfies readonly ErrorCode[];

function route<const T extends RouteContract>(contract: T): T {
  return contract;
}

export const API_ROUTES = {
  // --- Articles -----------------------------------------------------------------
  listArticles: route({
    method: 'GET',
    path: '/api/articles',
    summary: 'List and search articles (current versions), paginated.',
    query: ListArticlesQuerySchema,
    successStatus: 200,
    response: ArticleListResponseSchema,
    errors: [],
  }),
  getArticle: route({
    method: 'GET',
    path: '/api/articles/:id',
    summary: 'Get an article with its current version.',
    params: ArticleIdParamsSchema,
    successStatus: 200,
    response: ArticleDetailSchema,
    errors: ['NOT_FOUND'],
  }),
  updateArticle: route({
    method: 'PUT',
    path: '/api/articles/:id',
    summary: 'Manual edit: creates a new version (optimistic lock on baseVersionId).',
    params: ArticleIdParamsSchema,
    body: UpdateArticleRequestSchema,
    successStatus: 200,
    response: ArticleDetailSchema,
    errors: ['NOT_FOUND', 'OUTDATED'],
  }),
  archiveArticle: route({
    method: 'POST',
    path: '/api/articles/:id/archive',
    summary: 'Archive: creates a new version with status archived; it can no longer be cited.',
    params: ArticleIdParamsSchema,
    body: ArchiveArticleRequestSchema,
    successStatus: 200,
    response: ArticleDetailSchema,
    errors: ['NOT_FOUND', 'OUTDATED'],
  }),
  rollbackArticle: route({
    method: 'POST',
    path: '/api/articles/:id/rollback',
    summary: 'Rollback: creates a new version copied from an older one.',
    params: ArticleIdParamsSchema,
    body: RollbackArticleRequestSchema,
    successStatus: 200,
    response: ArticleDetailSchema,
    errors: ['NOT_FOUND', 'OUTDATED'],
  }),
  listArticleVersions: route({
    method: 'GET',
    path: '/api/articles/:id/versions',
    summary: 'Version history, newest first.',
    params: ArticleIdParamsSchema,
    successStatus: 200,
    response: ArticleVersionsResponseSchema,
    errors: ['NOT_FOUND'],
  }),
  getArticleVersion: route({
    method: 'GET',
    path: '/api/articles/:id/versions/:versionId',
    summary: 'One version with its full content.',
    params: ArticleVersionParamsSchema,
    successStatus: 200,
    response: ArticleVersionSchema,
    errors: ['NOT_FOUND'],
  }),

  // --- Product changes ----------------------------------------------------------
  listChanges: route({
    method: 'GET',
    path: '/api/changes',
    summary: 'Product changes and their processing status, newest first.',
    query: ListChangesQuerySchema,
    successStatus: 200,
    response: ChangeListResponseSchema,
    errors: [],
  }),
  getChange: route({
    method: 'GET',
    path: '/api/changes/:id',
    summary: 'One product change.',
    params: UuidParamsSchema,
    successStatus: 200,
    response: ProductChangeSchema,
    errors: ['NOT_FOUND'],
  }),
  createChange: route({
    method: 'POST',
    path: '/api/changes',
    summary: 'Submit a manual product change (stored even without an LLM key, C2).',
    body: CreateChangeRequestSchema,
    successStatus: 201,
    response: ProductChangeSchema,
    errors: [],
  }),

  // --- Proposals ----------------------------------------------------------------
  listProposals: route({
    method: 'GET',
    path: '/api/proposals',
    summary: 'Review queue, newest first (without traces).',
    query: ListProposalsQuerySchema,
    successStatus: 200,
    response: ProposalListResponseSchema,
    errors: [],
  }),
  getProposal: route({
    method: 'GET',
    path: '/api/proposals/:id',
    summary: 'One proposal, including its trace.',
    params: UuidParamsSchema,
    successStatus: 200,
    response: ProposalSchema,
    errors: ['NOT_FOUND'],
  }),
  acceptProposal: route({
    method: 'POST',
    path: '/api/proposals/:id/accept',
    summary: 'Accept (or edit-and-accept) a pending proposal: publishes a new version.',
    params: UuidParamsSchema,
    body: AcceptProposalRequestSchema,
    successStatus: 200,
    response: ProposalSchema,
    errors: ['NOT_FOUND', 'NOT_PENDING', 'OUTDATED'],
  }),
  rejectProposal: route({
    method: 'POST',
    path: '/api/proposals/:id/reject',
    summary: 'Reject a pending proposal; the reason is optional.',
    params: UuidParamsSchema,
    body: RejectProposalRequestSchema,
    successStatus: 200,
    response: ProposalSchema,
    errors: ['NOT_FOUND', 'NOT_PENDING'],
  }),
  regenerateProposal: route({
    method: 'POST',
    path: '/api/proposals/:id/regenerate',
    summary: 'Queue a re-draft against the latest version; the old proposal becomes superseded.',
    params: UuidParamsSchema,
    body: RegenerateProposalRequestSchema,
    successStatus: 202,
    response: RegenerateProposalResponseSchema,
    errors: ['NOT_FOUND', 'NOT_PENDING', 'LLM_NOT_CONFIGURED'],
  }),

  // --- Answering ----------------------------------------------------------------
  ask: route({
    method: 'POST',
    path: '/api/ask',
    summary: 'Ask a support question (optionally a follow-up in a conversation).',
    body: AskRequestSchema,
    successStatus: 200,
    response: AskResponseSchema,
    errors: ['NOT_FOUND', 'LLM_NOT_CONFIGURED'],
  }),
  getConversation: route({
    method: 'GET',
    path: '/api/conversations/:id',
    summary: 'A conversation, oldest turn first.',
    params: UuidParamsSchema,
    successStatus: 200,
    response: ConversationSchema,
    errors: ['NOT_FOUND'],
  }),
  listGaps: route({
    method: 'GET',
    path: '/api/gaps',
    summary:
      'Knowledge gaps: declined (not covered / not verified) and partially answered questions.',
    successStatus: 200,
    response: GapListResponseSchema,
    errors: [],
  }),

  // --- System -------------------------------------------------------------------
  getStatus: route({
    method: 'GET',
    path: '/api/status',
    summary: 'LLM configuration and indexing status.',
    successStatus: 200,
    response: SystemStatusSchema,
    errors: [],
  }),
  health: route({
    method: 'GET',
    path: '/health',
    summary: 'Liveness check.',
    successStatus: 200,
    response: HealthResponseSchema,
    errors: [],
  }),
} as const;

export type ApiRoutes = typeof API_ROUTES;
export type RouteName = keyof ApiRoutes;

type SchemaOf<R, K extends 'params' | 'query' | 'body'> =
  R extends Record<K, infer S extends z.ZodType> ? S : never;

/** Parsed (server-side) types of a route's parts. `never` when the route has no such part. */
export type RouteParams<N extends RouteName> = z.output<SchemaOf<ApiRoutes[N], 'params'>>;
export type RouteQuery<N extends RouteName> = z.output<SchemaOf<ApiRoutes[N], 'query'>>;
export type RouteBody<N extends RouteName> = z.output<SchemaOf<ApiRoutes[N], 'body'>>;
/** What a client sends (before defaults/coercion). */
export type RouteQueryInput<N extends RouteName> = z.input<SchemaOf<ApiRoutes[N], 'query'>>;
export type RouteBodyInput<N extends RouteName> = z.input<SchemaOf<ApiRoutes[N], 'body'>>;
/** Success response body. */
export type RouteResponse<N extends RouteName> = z.output<ApiRoutes[N]['response']>;

/** Fills `:param` placeholders, URL-encoding values: `buildPath('/api/articles/:id', { id: 'kb-001' })`. */
export function buildPath(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:([A-Za-z]\w*)/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`Missing path parameter "${name}" for ${path}`);
    return encodeURIComponent(value);
  });
}
