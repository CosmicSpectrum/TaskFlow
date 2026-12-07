import { loadSeedArticles } from '@kb/db';
import { describe, expect, it } from 'vitest';

import {
  CHUNK_MAX_TOKENS,
  chunkEmbeddingText,
  prepareChunks,
  splitArticleBody,
} from '../../src/indexing/index.ts';
import { markdownBlocks } from '../../src/indexing/chunker.ts';
import { estimateTokens } from '../../src/llm/tokens.ts';

const version = (bodyMd: string, status: 'active' | 'archived' = 'active') => ({
  articleId: 'kb-999',
  versionId: '00000000-0000-4000-8000-000000000001',
  title: 'Test article',
  bodyMd,
  status,
});

const paragraph = (n: number, words = 60) =>
  Array.from({ length: words }, (_, i) => `word${n}x${i}`).join(' ') + '.';

describe('prepareChunks', () => {
  it('makes exactly one chunk per seed article, prefixed with the title for embedding', async () => {
    for (const article of await loadSeedArticles()) {
      const chunks = await prepareChunks({
        articleId: article.id,
        versionId: '00000000-0000-4000-8000-000000000001',
        title: article.title,
        bodyMd: article.body,
        status: 'active',
      });
      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toMatchObject({ ordinal: 0, content: article.body.trim(), heading: null });
      expect(chunks[0]?.embeddingText).toBe(`${article.title}\n\n${article.body.trim()}`);
    }
  });

  it('gives archived versions no chunks', async () => {
    expect(await prepareChunks(version('Some text', 'archived'))).toEqual([]);
  });

  it('returns no chunks for an empty body', async () => {
    expect(await prepareChunks(version('   \n  '))).toEqual([]);
  });

  it('splits an article above the cap into ordered chunks under the cap', async () => {
    const body = Array.from({ length: 12 }, (_, i) => paragraph(i)).join('\n\n');
    expect(estimateTokens(body)).toBeGreaterThan(CHUNK_MAX_TOKENS);
    const chunks = await prepareChunks(version(body));
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map((c) => c.ordinal)).toEqual(chunks.map((_, i) => i));
    for (const chunk of chunks) {
      expect(estimateTokens(chunk.content)).toBeLessThanOrEqual(CHUNK_MAX_TOKENS);
      expect(chunk.embeddingText).toBe(chunkEmbeddingText('Test article', chunk.content));
    }
    // Nothing is lost.
    for (let i = 0; i < 12; i++) {
      expect(chunks.some((c) => c.content.includes(`word${i}x59.`))).toBe(true);
    }
  });

  it('splits one huge paragraph with a small overlap between pieces', async () => {
    const words = Array.from({ length: 1200 }, (_, i) => `w${i}`);
    const chunks = await splitArticleBody(words.join(' '), { maxTokens: 200, overlapTokens: 20 });
    expect(chunks.length).toBeGreaterThan(1);
    const first = chunks[0]?.split(' ') ?? [];
    const second = chunks[1]?.split(' ') ?? [];
    expect(second[0]).not.toBe('w0');
    expect(first).toContain(second[0]); // overlap: the next piece starts inside the previous one
  });

  it('never splits inside a code block or a table, even when they exceed the cap', async () => {
    const code = [
      '```ts',
      ...Array.from({ length: 80 }, (_, i) => `const v${i} = ${i}; // line`),
      '```',
    ].join('\n');
    const table = [
      '| Plan | Actions per month |',
      '| --- | --- |',
      ...Array.from({ length: 60 }, (_, i) => `| Plan ${i} | ${i * 1000} actions |`),
    ].join('\n');
    const body = [paragraph(1), code, paragraph(2), table, paragraph(3)].join('\n\n');
    const chunks = await splitArticleBody(body, { maxTokens: 300 });
    expect(chunks.some((c) => c.includes(code))).toBe(true);
    expect(chunks.some((c) => c.includes(table))).toBe(true);
    // No chunk holds part of the code block without its fences.
    for (const chunk of chunks) {
      const fences = chunk.match(/```/g)?.length ?? 0;
      expect(fences % 2).toBe(0);
    }
  });

  it('treats messy Markdown deterministically (unclosed fence, pipe-less table)', () => {
    const blocks = markdownBlocks(
      'Intro\n\nName | Value\n--- | ---\na | 1\n\n```\nnever closed\n\nstill code',
    );
    expect(blocks).toEqual([
      { text: 'Intro', atomic: false },
      { text: 'Name | Value\n--- | ---\na | 1', atomic: true },
      { text: '```\nnever closed\n\nstill code', atomic: true },
    ]);
  });
});
