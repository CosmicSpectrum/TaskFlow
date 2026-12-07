/**
 * Registers every route of the `@kb/shared` route map. The same zod schemas validate the request,
 * serialize the response and generate the OpenAPI docs, so the three cannot drift apart (D1).
 */
import type { CoreDeps } from '@kb/core';
import {
  API_ROUTES,
  COMMON_ERRORS,
  type Config,
  ERROR_HTTP_STATUS,
  type ErrorCode,
  ErrorEnvelopeSchema,
  type RouteContract,
  type RouteName,
  makeAskRequestSchema,
} from '@kb/shared';
import type { FastifyInstance, RouteShorthandOptions } from 'fastify';

import { type RouteInput, handlers } from './handlers.ts';

/** Everything a handler needs except the logger, which is the request's own (carries the request id). */
export type SharedDeps = Omit<CoreDeps, 'logger'>;

export function registerRoutes(app: FastifyInstance, shared: SharedDeps): void {
  const { config } = shared;
  const options = routeOptions(app, config);

  for (const name of Object.keys(API_ROUTES) as RouteName[]) {
    const contract: RouteContract = API_ROUTES[name];
    // Two casts below, because TypeScript cannot follow which route `name` is inside a loop:
    // 1. the handler: safe because `Handlers` has already type-checked each handler against its own
    //    route, and `handlers[name]` only ever serves route `name`;
    // 2. its input: safe because Fastify has validated and parsed params, query and body with the
    //    schemas of that same route before the handler runs.
    const handler = handlers[name] as (
      deps: CoreDeps,
      input: RouteInput<RouteName>,
    ) => Promise<unknown>;

    app.route({
      ...options[name],
      method: contract.method,
      url: contract.path,
      schema: routeSchema(name, contract, config),
      handler: async (request, reply) => {
        const input = { params: request.params, query: request.query, body: request.body };
        const result = await handler(
          { ...shared, logger: request.log },
          input as RouteInput<RouteName>,
        );
        return reply.code(contract.successStatus).send(result);
      },
    });
  }
}

/** Per-route settings. Routes without a rate limit here share the per-IP default one. */
function routeOptions(
  app: FastifyInstance,
  config: Config,
): Partial<Record<RouteName, RouteShorthandOptions>> {
  // Manual changes and regenerations both queue LLM work in the worker and draw from one budget
  // (C16). One limiter instance means one counter; `rateLimit: false` keeps the default one off.
  const changes: RouteShorthandOptions = {
    config: { rateLimit: false },
    onRequest: app.rateLimit({ max: config.RATE_LIMIT_CHANGES_PER_MIN }),
  };
  return {
    ask: { config: { rateLimit: { max: config.RATE_LIMIT_ASK_PER_MIN } } },
    createChange: changes,
    regenerateProposal: changes,
    // The 10s healthcheck would otherwise flood the logs.
    health: { logLevel: 'warn' },
  };
}

function routeSchema(name: RouteName, contract: RouteContract, config: Config) {
  // The question length limit is configurable, so this one body schema is built from config.
  const body = name === 'ask' ? makeAskRequestSchema(config.QUESTION_MAX_CHARS) : contract.body;
  return {
    operationId: name,
    summary: contract.summary,
    // `/api/articles/:id` → `articles`; `/health` → `health`.
    tags: [contract.path.split('/')[2] ?? 'health'],
    ...(contract.params && { params: contract.params }),
    ...(contract.query && { querystring: contract.query }),
    ...(body && { body }),
    response: {
      [contract.successStatus]: contract.response,
      ...errorResponses([...COMMON_ERRORS, ...contract.errors]),
    },
  };
}

/** One documented response per error status; the description lists the codes that use it. */
function errorResponses(codes: readonly ErrorCode[]) {
  const byStatus = Map.groupBy(codes, (code) => ERROR_HTTP_STATUS[code]);
  return Object.fromEntries(
    [...byStatus].map(([status, group]) => [
      status,
      ErrorEnvelopeSchema.describe(group.join(' or ')),
    ]),
  );
}
