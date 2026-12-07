/**
 * Scripted replies for the answer graph's fake models. Grading and the answer refer to sources by
 * number, so these replies read the numbers from the prompt the graph actually built.
 */
import type { BaseMessage } from '@langchain/core/messages';

import { backfill } from '../../src/indexing/index.ts';
import type { ScriptedReply, TestDeps } from '../../src/testing/index.ts';

/** All text of a model call (system + user message). */
export function promptText(messages: readonly BaseMessage[]): string {
  return messages
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    .join('\n');
}

/** The prompts a task's fake model received, one string per call. */
export function promptsOf(deps: TestDeps, task: Parameters<TestDeps['models']['model']>[0]) {
  return deps.models.model(task).calls.map(promptText);
}

/** Article ids of the grade prompt's sources, in their numbered order. */
export function gradedArticleIds(messages: readonly BaseMessage[]): string[] {
  return [...promptText(messages).matchAll(/<source n="\d+" article="([^"]+)">/g)].map(
    (m) => m[1] ?? '',
  );
}

/** Article ids of the answer prompt's sources, in the order the model sees them. */
export function answerSourceOrder(prompt: string): { articleId: string; updated: string }[] {
  return [...prompt.matchAll(/<source n="\d+" article="([^"]+)" updated="([^"]+)">/g)].map((m) => ({
    articleId: m[1] ?? '',
    updated: m[2] ?? '',
  }));
}

/** Grade reply: the given articles are relevant, every other source is not. */
export function gradeRelevant(...articleIds: string[]): ScriptedReply {
  return (messages) => ({
    questionType: 'support',
    grades: gradedArticleIds(messages).map((articleId, i) => {
      const relevant = articleIds.includes(articleId);
      return { source: i + 1, relevant, answers: relevant ? 'the question' : '' };
    }),
  });
}

/** Grade reply: a support question, but nothing retrieved is relevant. */
export const gradeNothing: ScriptedReply = gradeRelevant();

/** Grade reply for an off-topic request or an injection. */
export function gradeAs(questionType: 'off_topic' | 'injection'): ScriptedReply {
  return { questionType, grades: [] };
}

export interface DraftSpec {
  status?: 'answered' | 'partial' | 'declined';
  answer?: string;
  /** [articleId, quote]: the source number is read from the answer prompt. */
  cites?: [articleId: string, quote: string][];
  missingPart?: string | null;
}

/** Answer reply citing each article by the source number the prompt gave it. */
export function draft(spec: DraftSpec): ScriptedReply {
  return (messages) => {
    const prompt = promptText(messages);
    return {
      status: spec.status ?? 'answered',
      answer: spec.answer ?? 'See the cited article [1].',
      citations: (spec.cites ?? []).map(([articleId, quote]) => {
        const n = new RegExp(`<source n="(\\d+)" article="${articleId}"`).exec(prompt)?.[1];
        return { source: Number(n ?? 99), quote };
      }),
      missingPart: spec.missingPart ?? '',
    };
  };
}

/**
 * A scripted `trim` reply (C22): the given answer, keeping the last draft's citations as the trim
 * prompt lists them (`[n] source s: "quote"`).
 */
export function trimmed(spec: {
  answer: string;
  status?: 'answered' | 'partial';
  missingPart?: string;
}): ScriptedReply {
  return (messages) => {
    const prompt = promptText(messages);
    const citations = [...prompt.matchAll(/^\[\d+\] source (\d+): "(.*)"$/gm)].map((m) => ({
      source: Number(m[1]),
      quote: m[2] ?? '',
    }));
    return {
      status: spec.status ?? 'answered',
      answer: spec.answer,
      citations,
      missingPart: spec.missingPart ?? '',
    };
  };
}

export const supported: ScriptedReply = { supported: true, unsupportedClaims: [] };

/** Seeds chunks and fake embeddings for the 30 seeded articles (what the worker does at start). */
export async function indexKnowledgeBase(deps: TestDeps): Promise<void> {
  const result = await backfill(deps);
  if (result.embedded !== 30)
    throw new Error(`expected 30 embedded chunks, got ${result.embedded}`);
}
