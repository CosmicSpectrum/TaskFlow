/** Cross-cutting HTTP behaviour: rate limits, CORS, security headers, malformed requests, docs. */
import { API_ROUTES } from '@kb/shared';
import { describe, expect, it } from 'vitest';

import { MAX_BODY_BYTES } from '../src/app.ts';
import { stubDb, testApp } from './support/app.ts';

// Rate limits count requests before validation, so an empty (invalid) body is enough here.
const ask = { method: 'POST', url: '/api/ask', payload: {} } as const;
const change = { method: 'POST', url: '/api/changes', payload: {} } as const;

describe('rate limits', () => {
  const limits = {
    RATE_LIMIT_ASK_PER_MIN: '2',
    RATE_LIMIT_CHANGES_PER_MIN: '1',
    RATE_LIMIT_DEFAULT_PER_MIN: '3',
  };

  it('answers 429 with Retry-After once /api/ask is over its limit', async () => {
    const app = testApp(limits);
    await app.inject(ask);
    await app.inject(ask);

    const response = await app.inject(ask);

    expect(response.statusCode).toBe(429);
    const retryAfter = Number(response.headers['retry-after']);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(response.json()).toMatchObject({
      error: { code: 'RATE_LIMITED', details: { retryAfterSeconds: retryAfter } },
    });
  });

  it('limits POST /api/changes separately from reading changes', async () => {
    const app = testApp(limits);
    await app.inject(change);

    expect((await app.inject(change)).statusCode).toBe(429);
    // A validation error, not a 429: GET uses the default bucket.
    expect((await app.inject('/api/changes?status=nope')).statusCode).toBe(400);
  });

  it('shares the changes budget between manual changes and regenerate, per client', async () => {
    const app = testApp({ ...limits, RATE_LIMIT_CHANGES_PER_MIN: '2' });
    const regenerate = {
      method: 'POST',
      url: '/api/proposals/not-a-uuid/regenerate',
      payload: {},
    } as const;

    expect((await app.inject(change)).statusCode).toBe(400);
    expect((await app.inject(regenerate)).statusCode).toBe(400);
    const response = await app.inject(regenerate);

    expect(response.statusCode).toBe(429);
    expect(response.headers['retry-after']).toBeDefined();
    expect(response.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect((await app.inject(change)).statusCode).toBe(429);
    const elsewhere = { ...regenerate, headers: { 'x-forwarded-for': '203.0.113.9' } };
    expect((await app.inject(elsewhere)).statusCode).toBe(400);
    // The other reviewer actions stay on the default budget.
    const reject = { ...regenerate, url: '/api/proposals/not-a-uuid/reject' };
    expect((await app.inject(reject)).statusCode).toBe(400);
  });

  it('shares one default bucket across the other routes, unknown URLs included', async () => {
    const app = testApp(limits);
    await app.inject('/health');
    await app.inject('/api/status');
    await app.inject('/api/nothing-here');

    expect((await app.inject('/health')).statusCode).toBe(429);
    // The LLM routes keep their own buckets.
    expect((await app.inject(ask)).statusCode).toBe(400);
  });

  it('counts each client behind the proxy separately, and ignores spoofed entries', async () => {
    const app = testApp(limits);
    const from = (forwardedFor: string) =>
      app.inject({ ...change, headers: { 'x-forwarded-for': forwardedFor } });
    await from('203.0.113.1');

    expect((await from('203.0.113.2')).statusCode).toBe(400);
    // The proxy appends the real address last; whatever the client put before it does not count.
    expect((await from('198.51.100.7, 203.0.113.1')).statusCode).toBe(429);
  });
});

describe('CORS', () => {
  const origin = 'http://localhost:5173';

  it('allows the web origin, including PUT preflights', async () => {
    const response = await testApp({ WEB_ORIGIN: `${origin}/` }).inject({
      method: 'OPTIONS',
      url: '/api/articles/kb-001',
      headers: { origin, 'access-control-request-method': 'PUT' },
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(origin);
    expect(response.headers['access-control-allow-methods']).toContain('PUT');
  });

  it('gives no CORS permission to another origin', async () => {
    const response = await testApp().inject({
      url: '/health',
      headers: { origin: 'https://evil.example' },
    });

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('hardening', () => {
  it('sets the helmet headers', async () => {
    const { headers } = await testApp().inject('/health');

    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['content-security-policy']).toContain("default-src 'self'");
    expect(headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
  });

  it.each([
    ['a body over the limit', 413, 'application/json', `"${'a'.repeat(MAX_BODY_BYTES)}"`],
    ['malformed JSON', 400, 'application/json', '{'],
    ['an unsupported content type', 415, 'application/xml', '<a/>'],
  ])('answers %s with %i and the error envelope', async (_what, status, contentType, payload) => {
    const response = await testApp().inject({
      ...ask,
      headers: { 'content-type': contentType },
      payload,
    });

    expect(response.statusCode).toBe(status);
    expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });

  it('answers unknown URLs with the error envelope', async () => {
    const response = await testApp().inject('/api/nothing-here');

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  it('reports an unreachable database as 503', async () => {
    const db = stubDb({ ping: () => Promise.reject(new Error('ECONNREFUSED db:5432')) });

    const response = await testApp({}, db).inject('/health');

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: { code: 'INTERNAL', message: 'Database unreachable' },
    });
  });
});

describe('API docs', () => {
  interface Operation {
    operationId?: string;
    responses: Record<string, { description?: string }>;
  }

  async function openApi() {
    const response = await testApp().inject('/api/docs/json');
    expect(response.statusCode).toBe(200);
    return response.json<{ paths: Record<string, Record<string, Operation>> }>();
  }

  it('documents every route of the contract', async () => {
    const { paths } = await openApi();

    const documented = Object.values(paths)
      .flatMap((path) => Object.values(path))
      .map((operation) => operation.operationId);
    expect(documented.sort()).toEqual(Object.keys(API_ROUTES).sort());
  });

  it('documents the error codes of a route', async () => {
    const { paths } = await openApi();

    const accept = paths['/api/proposals/{id}/accept']?.post?.responses;
    expect(accept?.['409']?.description).toBe('NOT_PENDING or OUTDATED');
    expect(accept?.['429']?.description).toBe('RATE_LIMITED');
  });

  it('serves Swagger UI', async () => {
    const app = testApp();
    const page = await app.inject('/api/docs');
    const script = await app.inject('/api/docs/static/swagger-ui-bundle.js');

    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(script.statusCode).toBe(200);
  });
});
