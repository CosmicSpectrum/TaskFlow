/**
 * Scripted replies for the answer graph's fake models. Grading refers to sources by number and the
 * answer cites version ids, so these replies read them from the prompt the graph actually built.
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
  return [...prompt.matchAll(/<source article="([^"]+)" version="[^"]+" updated="([^"]+)">/g)].map(
    (m) => ({ articleId: m[1] ?? '', updated: m[2] ?? '' }),
  );
}

/** Grade reply: the given articles are relevant, every other source is not. */
export function gradeRelevant(...articleIds: string[]): ScriptedReply {
  return (messages) => ({
    questionType: 'support',
    grades: gradedArticleIds(messages).map((articleId, i) => {
      const relevant = articleIds.includes(articleId);
      return { source: i + 1, relevant, answers: relevant ? 'the question' : null };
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
  /** [articleId, quote]: the version id is read from the answer prompt. */
  cites?: [articleId: string, quote: string][];
  missingPart?: string | null;
  declineReason?: 'not_covered' | 'off_topic' | 'injection' | null;
}

/** Answer reply citing the version of each article that the prompt gave the model. */
export function draft(spec: DraftSpec): ScriptedReply {
  return (messages) => {
    const prompt = promptText(messages);
    return {
      status: spec.status ?? 'answered',
      answer: spec.answer ?? 'See the cited article [1].',
      citations: (spec.cites ?? []).map(([articleId, quote]) => {
        const version = new RegExp(`<source article="${articleId}" version="([^"]+)"`).exec(
          prompt,
        )?.[1];
        return { articleId, versionId: version ?? 'not-in-prompt', quote };
      }),
      missingPart: spec.missingPart ?? null,
      declineReason: spec.declineReason ?? null,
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
