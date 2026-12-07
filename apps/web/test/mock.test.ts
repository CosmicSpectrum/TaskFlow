import { API_ROUTES, type RouteName } from '@kb/shared';
import { describe, expect, it } from 'vitest';

import { ApiError, apiRequest, setTransport } from '../src/api/client.ts';
import { uuid } from '../src/mock/fixtures.ts';
import { createMockFetch } from '../src/mock/server.ts';

// `apiRequest` validates every response against the shared schema, so passing means the mock data is
// shaped exactly like the contract.
describe('mock mode', () => {
  it('answers every route in the contract with a valid response', async () => {
    let clock = Date.now();
    setTransport(createMockFetch({ delayMs: 0, now: () => clock }));
    const called = new Set<RouteName>();
    const call: typeof apiRequest = (name, parts) => {
      called.add(name);
      return apiRequest(name, parts);
    };
    const id = 'kb-024';
    const author = 'Dana';

    await call('health');
    await call('getStatus');
    await call('listArticles', { query: { q: 'automation' } });
    const article = await call('getArticle', { params: { id } });
    const edited = await call('updateArticle', {
      params: { id },
      body: { ...article, baseVersionId: article.currentVersion.id, author, note: 'x' },
    });
    const archived = await call('archiveArticle', {
      params: { id },
      body: { baseVersionId: edited.currentVersion.id, author },
    });
    await call('rollbackArticle', {
      params: { id },
      body: {
        baseVersionId: archived.currentVersion.id,
        toVersionId: article.currentVersion.id,
        author,
      },
    });
    const history = await call('listArticleVersions', { params: { id } });
    expect(history.items.map((v) => v.versionNo)).toEqual([4, 3, 2, 1]);
    await call('getArticleVersion', { params: { id, versionId: article.currentVersion.id } });

    const changes = await call('listChanges');
    await call('getChange', { params: { id: changes.items[0]!.id } });
    const created = await call('createChange', { body: { text: 'New thing', author } });

    const proposals = await call('listProposals', { query: {} });
    for (const proposal of proposals.items) {
      await call('getProposal', { params: { id: proposal.id } });
    }
    await call('acceptProposal', { params: { id: uuid(5, 4) }, body: { reviewer: author } });
    await call('rejectProposal', { params: { id: uuid(5, 6) }, body: { reviewer: author } });
    await call('regenerateProposal', { params: { id: uuid(5, 5) }, body: { reviewer: author } });

    for (const question of [
      'What is the Standard limit?',
      'Can I export to PDF?',
      'Can guests edit?',
      'Pro price and SSO?',
      'Salesforce?',
      'Tell me a joke',
    ]) {
      const answer = await call('ask', { body: { question } });
      await call('getConversation', { params: { id: answer.conversationId } });
    }
    await call('listGaps');

    // Run the queued "worker" jobs and check what they leave behind.
    clock += 60_000;
    await expect(apiRequest('getChange', { params: { id: created.id } })).resolves.toMatchObject({
      status: 'proposed',
    });
    await apiRequest('listProposals', { query: {} });

    expect([...called].sort()).toEqual(Object.keys(API_ROUTES).sort());
  });

  it.each([
    ['nokey', 'LLM_NOT_CONFIGURED'],
    ['ratelimit', 'RATE_LIMITED'],
    ['error', 'INTERNAL'],
  ])('scenario %s makes asking fail with %s', async (scenario, code) => {
    setTransport(createMockFetch({ delayMs: 0, scenario }));
    const error = await apiRequest('ask', { body: { question: 'q' } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code });
  });

  it('refuses to act on a proposal that is no longer pending', async () => {
    setTransport(createMockFetch({ delayMs: 0 }));
    await expect(
      apiRequest('acceptProposal', { params: { id: uuid(5, 7) }, body: { reviewer: 'Dana' } }),
    ).rejects.toMatchObject({ code: 'NOT_PENDING', status: 409 });
  });
});
