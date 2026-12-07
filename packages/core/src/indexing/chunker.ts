import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';

import { estimateTokens } from '../llm/tokens.ts';

/**
 * Chunking per D7 (revised after seeing the data). Design note: `./README.md`.
 *
 * - One chunk per article while the body fits the cap (every seed article does: 95–173 words).
 * - Above the cap, the body is cut into blocks; fenced code blocks and tables are atomic (never
 *   split), prose is split with LangChain's `RecursiveCharacterTextSplitter` (Markdown separators,
 *   small overlap), then pieces are packed greedily back up to the cap.
 */

/** Default chunk size cap in approximate tokens (see README for the reasoning). */
export const CHUNK_MAX_TOKENS = 512;
/** Default overlap between consecutive prose pieces, in approximate tokens. */
export const CHUNK_OVERLAP_TOKENS = 64;

export interface ChunkerOptions {
  maxTokens?: number;
  overlapTokens?: number;
}

interface Block {
  text: string;
  /** Code blocks and tables: kept whole even when larger than the cap. */
  atomic: boolean;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function isTableRow(line: string): boolean {
  return line.includes('|') && line.trim() !== '';
}

/** Splits Markdown into prose paragraphs and atomic blocks (fenced code, tables). */
export function markdownBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let prose: string[] = [];
  const flushProse = () => {
    const text = prose.join('\n').trim();
    if (text !== '') blocks.push({ text, atomic: false });
    prose = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const fence = FENCE.exec(line);
    if (fence?.[1]) {
      flushProse();
      const marker = fence[1];
      const closing = new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`);
      const code = [line];
      while (++i < lines.length) {
        const next = lines[i] ?? '';
        code.push(next);
        if (closing.test(next)) break;
      }
      blocks.push({ text: code.join('\n'), atomic: true });
      continue;
    }
    const next = lines[i + 1];
    const startsTable =
      isTableRow(line) &&
      (line.trim().startsWith('|') || (next !== undefined && TABLE_DELIMITER.test(next)));
    if (startsTable) {
      flushProse();
      const table = [line];
      while (i + 1 < lines.length && isTableRow(lines[i + 1] ?? '')) table.push(lines[++i] ?? '');
      blocks.push({ text: table.join('\n'), atomic: true });
      continue;
    }
    if (line.trim() === '') {
      flushProse();
      continue;
    }
    prose.push(line);
  }
  flushProse();
  return blocks;
}

/**
 * Splits an article body into chunk texts (without the title prefix). Pure and deterministic (async
 * only because LangChain's splitter API is). Returns `[]` for an empty body.
 */
export async function splitArticleBody(
  bodyMd: string,
  options: ChunkerOptions = {},
): Promise<string[]> {
  const maxTokens = options.maxTokens ?? CHUNK_MAX_TOKENS;
  const overlapTokens = Math.min(options.overlapTokens ?? CHUNK_OVERLAP_TOKENS, maxTokens / 4);
  const body = bodyMd.trim();
  if (body === '') return [];
  if (estimateTokens(body) <= maxTokens) return [body];

  const splitter = RecursiveCharacterTextSplitter.fromLanguage('markdown', {
    chunkSize: maxTokens,
    chunkOverlap: overlapTokens,
    lengthFunction: estimateTokens,
  });

  // 1. Units no larger than the cap, except oversized atomic blocks.
  const units: Block[] = [];
  for (const block of markdownBlocks(body)) {
    if (block.atomic || estimateTokens(block.text) <= maxTokens) {
      units.push(block);
    } else {
      for (const piece of await splitter.splitText(block.text)) {
        if (piece.trim() !== '') units.push({ text: piece.trim(), atomic: false });
      }
    }
  }

  // 2. Greedy packing back up to the cap. A new chunk starts with the previous chunk's last prose
  //    unit when it is small enough to serve as overlap.
  const chunks: string[] = [];
  let current: Block[] = [];
  const size = (parts: Block[]) => estimateTokens(parts.map((p) => p.text).join('\n\n'));
  for (const unit of units) {
    if (current.length > 0 && size([...current, unit]) > maxTokens) {
      chunks.push(current.map((p) => p.text).join('\n\n'));
      const last = current[current.length - 1];
      current =
        last && !last.atomic && estimateTokens(last.text) <= overlapTokens && !unit.atomic
          ? [last]
          : [];
      if (current.length > 0 && size([...current, unit]) > maxTokens) current = [];
    }
    current.push(unit);
  }
  if (current.length > 0) chunks.push(current.map((p) => p.text).join('\n\n'));
  return chunks;
}

/** Text that gets embedded for a chunk: the article title, a blank line, then the chunk content. */
export function chunkEmbeddingText(title: string, content: string): string {
  return `${title}\n\n${content}`;
}
