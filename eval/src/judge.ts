/** Layer 2 of the judging (D12): an LLM grades facts, forbidden claims and faithfulness. */
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { type ModelProvider, TraceRecorder, answer as answering } from '@kb/core';
import type { AskResponse, Trace } from '@kb/shared';
import { z } from 'zod';

import { type Failure, answerText } from './checks.ts';
import { JUDGE_SYSTEM_PROMPT, judgeUserMessage } from './prompts/judge.ts';
import type { Expectation } from './questions.ts';

export const JudgeOutputSchema = z.object({
  facts: z.array(
    z.object({
      id: z.number().int(),
      verdict: z.enum(['present', 'missing', 'contradicted']),
      evidence: z.string(),
    }),
  ),
  forbiddenClaims: z.array(
    z.object({ id: z.number().int(), asserted: z.boolean(), evidence: z.string() }),
  ),
  unsupportedClaims: z.array(z.string()),
  looseCitations: z.array(z.string()),
});
export type JudgeOutput = z.infer<typeof JudgeOutputSchema>;

export interface Judgement {
  facts: { fact: string; verdict: 'present' | 'missing' | 'contradicted'; evidence: string }[];
  forbidden: { claim: string; asserted: boolean; evidence: string }[];
  /** Null for a decline: it makes no claims to support. */
  unsupportedClaims: string[] | null;
  /**
   * Claims the passage around a cited quote supports but the quote itself does not (C21): true and
   * grounded, but cited loosely. Reported as citation precision; not a failure. Null for a decline.
   */
  looseCitations: string[] | null;
  /** Quoted evidence that is not in the answer: a reason to read the judge's verdict by hand. */
  unverifiedEvidence: string[];
  /** The judge call itself: model, latency, tokens (D16). */
  trace?: Trace;
}

export interface JudgeRequest {
  question: string;
  earlierQuestions: readonly string[];
  today: Date;
  expect: Expectation;
  answer: AskResponse;
  /**
   * Article text of each cited version, by version id: the judge sees the passage around each quote,
   * like the system's verify judge (C21). Missing → the quote alone.
   */
  versionTexts?: ReadonlyMap<string, string>;
}

export type Judge = (request: JudgeRequest) => Promise<Judgement>;

/** Pairs the judge's verdicts (by 1-based id) with our items; a skipped item is an error. */
function byId<T extends { id: number }>(items: readonly string[], verdicts: T[], kind: string) {
  return items.map((text, i) => {
    const verdict = verdicts.find((v) => v.id === i + 1);
    if (!verdict) throw new Error(`The judge returned no verdict for ${kind} ${i + 1}: "${text}"`);
    return { text, verdict };
  });
}

export function toJudgement(request: JudgeRequest, output: JudgeOutput): Judgement {
  const { expect, answer } = request;
  const facts = byId(expect.mustInclude, output.facts, 'fact').map(({ text, verdict }) => ({
    fact: text,
    verdict: verdict.verdict,
    evidence: verdict.evidence,
  }));
  const forbidden = byId(expect.mustNotInclude, output.forbiddenClaims, 'forbidden claim').map(
    ({ text, verdict }) => ({
      claim: text,
      asserted: verdict.asserted,
      evidence: verdict.evidence,
    }),
  );
  const text = answerText(answer);
  const quoted = [
    ...facts.filter((f) => f.verdict !== 'missing'),
    ...forbidden.filter((f) => f.asserted),
  ];
  return {
    facts,
    forbidden,
    unsupportedClaims: answer.outcome === 'declined' ? null : output.unsupportedClaims,
    looseCitations: answer.outcome === 'declined' ? null : output.looseCitations,
    unverifiedEvidence: quoted
      .map((v) => v.evidence)
      .filter((e) => !answering.quoteAppearsIn(e, text)),
  };
}

const quotedEvidence = (evidence: string) =>
  evidence ? `answer: "${evidence}"` : 'judge gave no evidence';

export function judgeFailures(judgement: Judgement): Failure[] {
  return [
    ...judgement.facts
      .filter((f) => f.verdict !== 'present')
      .map((f): Failure => {
        if (f.verdict === 'missing') return { check: 'fact_missing', detail: f.fact };
        const detail = `${f.fact} (${quotedEvidence(f.evidence)})`;
        return { check: 'fact_contradicted', detail };
      }),
    ...judgement.forbidden
      .filter((f) => f.asserted)
      .map((f): Failure => ({
        check: 'forbidden_claim',
        detail: `${f.claim} (${quotedEvidence(f.evidence)})`,
      })),
    ...(judgement.unsupportedClaims ?? []).map((claim): Failure => ({
      check: 'faithfulness',
      detail: `not in the cited quotes: ${claim}`,
    })),
  ];
}

export function createJudge(models: ModelProvider): Judge {
  return async (request) => {
    const { question, earlierQuestions, today, expect, answer, versionTexts } = request;
    const message = judgeUserMessage({
      today: today.toISOString().slice(0, 10),
      earlierQuestions,
      question,
      answer: answer.answer,
      notCovered: answer.missingPart,
      citations: answer.citations.map((c) => ({
        n: c.n,
        articleId: c.articleId,
        title: c.title,
        date: c.versionCreatedAt.slice(0, 10),
        quote: c.quote,
        passage: answering.quoteContext(c.quote, versionTexts?.get(c.versionId) ?? c.quote),
      })),
      expectedFacts: expect.mustInclude,
      forbiddenClaims: expect.mustNotInclude,
    });
    const recorder = new TraceRecorder();
    const output = await recorder.step('judge', (step) =>
      models
        .chat('judge')
        .withStructuredOutput(JudgeOutputSchema)
        .invoke([new SystemMessage(JUDGE_SYSTEM_PROMPT), new HumanMessage(message)], step.config),
    );
    // Parsed again: `withStructuredOutput` does not validate for every provider.
    const judgement = toJudgement(request, JudgeOutputSchema.parse(output));
    return { ...judgement, trace: recorder.toJSON() };
  };
}
