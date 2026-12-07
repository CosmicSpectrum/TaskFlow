/** OpenAPI document generated from the route schemas, with Swagger UI at `/api/docs`. */
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { FastifyInstance } from 'fastify';
import { jsonSchemaTransform } from 'fastify-type-provider-zod';

import { APP_VERSION } from './version.ts';

/** Must be registered before the routes: swagger only sees routes added after it. */
export function registerDocs(app: FastifyInstance): void {
  void app.register(swagger, {
    openapi: { info: { title: 'Knowledge Brain API', version: APP_VERSION } },
    transform: jsonSchemaTransform,
  });
  // Under /api so the nginx proxy (and the Vite dev proxy) serve it without extra rules.
  void app.register(swaggerUi, { routePrefix: '/api/docs' });
}
