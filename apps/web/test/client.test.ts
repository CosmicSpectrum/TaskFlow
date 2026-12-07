import { errorEnvelope } from '@kb/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, apiRequest, retryAfterSeconds, setTransport } from '../src/api/client.ts';

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const status = { llmConfigured: true, embeddingsPending: 0, changesProcessing: 0, version: '1' };

describe('apiRequest', () => {
  const transport = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  beforeEach(() => {
    transport.mockReset();
    setTransport(transport);
  });

  const failure = () =>
    apiRequest('getStatus').then(
      () => expect.unreachable('expected a failure'),
      (error: unknown) => error as ApiError,
    );

  it('builds method, path and query from the route map, skipping empty values', async () => {
    transport.mockResolvedValue(reply(200, { items: [], total: 0, page: 2, pageSize: 20 }));

    await apiRequest('listArticles', { query: { q: '', category: 'Plans & Billing', page: 2 } });

    expect(transport).toHaveBeenCalledWith('/api/articles?category=Plans+%26+Billing&page=2', {
      method: 'GET',
    });
  });

  it('fills path parameters and sends the body as JSON', async () => {
    transport.mockResolvedValue(reply(404, errorEnvelope('NOT_FOUND', 'Article not found')));

    await expect(
      apiRequest('archiveArticle', {
        params: { id: 'kb-001' },
        body: { baseVersionId: 'v', author: 'Dana' },
      }),
    ).rejects.toThrow('Article not found');

    expect(transport).toHaveBeenCalledWith('/api/articles/kb-001/archive', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"baseVersionId":"v","author":"Dana"}',
    });
  });

  it('returns the validated response', async () => {
    transport.mockResolvedValue(reply(200, status));
    await expect(apiRequest('getStatus')).resolves.toEqual(status);
  });

  it('turns an error envelope into an ApiError with its code and details', async () => {
    transport.mockResolvedValue(
      reply(429, errorEnvelope('RATE_LIMITED', 'Slow down', { retryAfterSeconds: 42 })),
    );

    const error = await failure();

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'RATE_LIMITED', status: 429, message: 'Slow down' });
    expect(retryAfterSeconds(error)).toBe(42);
  });

  it('copes with a failure that has no envelope, such as a proxy error page', async () => {
    transport.mockResolvedValue(new Response('<html>Bad gateway</html>', { status: 502 }));
    expect(await failure()).toMatchObject({ code: 'INTERNAL', status: 502 });
  });

  it('reports an unreachable server with status 0', async () => {
    transport.mockRejectedValue(new TypeError('fetch failed'));
    expect(await failure()).toMatchObject({ status: 0 });
  });

  it('rejects a response that does not match the contract', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    transport.mockResolvedValue(reply(200, { llmConfigured: 'yes' }));
    expect((await failure()).message).toBe('The server sent an unexpected response.');
  });
});
