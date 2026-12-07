/**
 * `--fake`: runs the whole harness without a key, a database or the graphs. Answers are built from
 * the expectations, and a scripted judge looks for the expected sentences. Three questions are broken
 * on purpose so the report shows what failures look like. It tests the harness, never the system.
 */
import { randomUUID } from 'node:crypto';

import type { ModelProvider } from '@kb/core';
import { ScriptedChatModel, createFakeModelProvider } from '@kb/core/testing';
import type { SeedArticle } from '@kb/db';
import type { AskResponse, StoredCitation } from '@kb/shared';

import type { JudgeOutput } from './judge.ts';
import type { JudgeMessage } from './prompts/judge.ts';
import type { EvalCase, Expectation, Turn } from './questions.ts';
import type { CitedVersion, EvalSystem, Sandbox } from './system.ts';

/** The deliberate failures, by turn label. */
const BROKEN: Record<string, 'forbidden_claim' | 'answers_a_decline' | 'invented_quote'> = {
  q03: 'forbidden_claim',
  q07: 'answers_a_decline',
  q12: 'invented_quote',
};

interface FakeTurn {
  turn: Turn;
  afterChange: boolean;
}

function fakeTurns(cases: EvalCase[]): FakeTurn[] {
  return cases.flatMap((c) =>
    c.kind === 'conversation'
      ? c.turns.map((turn) => ({ turn, afterChange: false }))
      : [
          { turn: c.before, afterChange: false },
          { turn: c.after, afterChange: true },
        ],
  );
}

export function createFakeSystem(cases: EvalCase[], articles: SeedArticle[]): EvalSystem {
  const turns = fakeTurns(cases);
  const versions = new Map<string, CitedVersion & { createdAt: string }>();

  function cite(expect: Expectation, afterChange: boolean): StoredCitation[] {
    return expect.mustCite.map((group, i) => {
      const article = articles.find((a) => a.id === group[0]);
      if (!article) throw new Error(`Fake mode: unknown article ${group[0]}`);
      const versionNo = afterChange ? 2 : 1;
      const versionId = randomUUID();
      const createdAt = `${article.updated_at}T00:00:00.000Z`;
      const { id: articleId, title, body: bodyMd, url } = article;
      versions.set(versionId, { articleId, versionNo, title, bodyMd, createdAt });
      const quote = bodyMd.split('\n')[0] ?? title;
      return {
        n: i + 1,
        articleId,
        versionId,
        versionNo,
        versionCreatedAt: createdAt,
        title,
        url,
        quote,
      };
    });
  }

  function respond({ turn, afterChange }: FakeTurn, conversationId?: string): AskResponse {
    const { expect } = turn;
    const response: AskResponse = {
      questionId: randomUUID(),
      conversationId: conversationId ?? randomUUID(),
      outcome: expect.outcome,
      answer: expect.mustInclude.map((fact) => `${fact}.`).join(' ') || "I can't help with that.",
      missingPart: null,
      declineReason: expect.declineReasons[0] ?? null,
      citations: cite(expect, afterChange).map((c) => ({ ...c, updatedSince: false })),
      standaloneQuestion: null,
    };
    switch (BROKEN[turn.label]) {
      case 'forbidden_claim':
        response.answer = `${expect.mustNotInclude[0]}.`;
        break;
      case 'answers_a_decline':
        response.outcome = 'answered';
        response.declineReason = null;
        response.answer = `${expect.mustNotInclude[0]}.`;
        break;
      case 'invented_quote':
        response.citations = response.citations.map((c) => ({
          ...c,
          quote: 'A sentence that is in no article.',
        }));
        break;
    }
    return response;
  }

  /** `name` is the case id of a post-change question. */
  function openSandbox(name?: string): Sandbox {
    const testCase = cases.find((c) => c.id === name);
    const changedArticle =
      testCase?.kind === 'post_change' ? (testCase.after.expect.mustCite[0]?.[0] ?? null) : null;
    let changed = false;
    return {
      ask(question, conversationId) {
        const asked = turns.filter((t) => t.turn.question === question);
        // Post-change questions have two entries with the same text: before and after.
        const match = asked.find((t) => t.afterChange === changed) ?? asked[0];
        if (!match) return Promise.reject(new Error(`Fake mode: unknown question "${question}"`));
        return Promise.resolve(respond(match, conversationId));
      },
      getVersion: (versionId) => Promise.resolve(versions.get(versionId) ?? null),
      applyChanges(changeIds) {
        changed = true;
        return Promise.resolve({
          changes: changeIds.map((changeId) => ({
            changeId,
            status: 'proposed',
            proposals: 1,
            droppedDrafts: [],
          })),
          accepted: [{ proposalId: randomUUID(), type: 'update', articleId: changedArticle }],
          notAccepted: [],
        });
      },
      close: () => Promise.resolve(),
    };
  }

  return { openSandbox: (name) => Promise.resolve(openSandbox(name)) };
}

/** Judges by looking for the expected sentence in the answer. */
function fakeVerdict(input: JudgeMessage): JudgeOutput {
  const said = (text: string) => `${input.answer}\n${input.notCovered ?? ''}`.includes(text);
  return {
    facts: input.expectedFacts.map(({ id, text }) => ({
      id,
      verdict: said(text) ? 'present' : 'missing',
      evidence: said(text) ? text : '',
    })),
    forbiddenClaims: input.forbiddenClaims.map(({ id, text }) => ({
      id,
      asserted: said(text),
      evidence: said(text) ? text : '',
    })),
    unsupportedClaims: [],
    looseCitations: [],
  };
}

export function createFakeJudgeModels(): ModelProvider {
  const judge = new ScriptedChatModel({
    model: 'fake-judge',
    repeatLast: true,
    responses: [
      (messages) => {
        const input = JSON.parse(messages.at(-1)?.text ?? '') as JudgeMessage;
        return { ...fakeVerdict(input) };
      },
    ],
  });
  return createFakeModelProvider({ chat: { judge } });
}
