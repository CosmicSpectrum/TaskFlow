import { randomUUID } from 'node:crypto';

import { articleVersions, questions, seedArticles } from '@kb/db';
import { and, eq } from '@kb/db/orm';
import { type TestDatabase, resetDatabase, startTestDatabase } from '@kb/db/testing';
import type { AskResponse, StoredCitation } from '@kb/shared';
import { afterAll, beforeAll, expect } from 'vitest';

import { answerQuestion } from '../../src/answer/index.ts';
import { estimateTokens } from '../../src/llm/index.ts';
import { SPEC_TODAY, type TestDeps, createTestDeps } from '../../src/testing/index.ts';
import {
  draft,
  gradeRelevant,
  indexKnowledgeBase,
  promptsOf,
  supported,
} from '../support/answer-scripts.ts';
import { describeSpec, loadSpec } from './support/harness.ts';

const feature = await loadSpec('follow-ups');

/**
 * Step definitions for specs/follow-ups.feature (see specs/README.md, "Running the specs"): the
 * history window, the rewrite step and server-owned history.
 */

let testDb: TestDatabase;
beforeAll(async () => {
  testDb = await startTestDatabase();
});
afterAll(async () => {
  await testDb?.stop();
});

const FOLLOW_UP = 'And on Pro?';
const STANDALONE = 'How many automation actions does the Pro plan include per month?';

interface StoredTurn {
  question: string;
  answer: string;
  citations?: StoredCitation[];
}

/** Stores earlier turns directly, one minute apart, as `answerQuestion` would have. */
async function storeTurns(conversationId: string, turns: readonly StoredTurn[]): Promise<void> {
  await testDb.db.insert(questions).values(
    turns.map((turn, i) => ({
      conversationId,
      question: turn.question,
      answer: turn.answer,
      outcome: 'answered' as const,
      citations: turn.citations ?? [],
      createdAt: new Date(SPEC_TODAY.getTime() + i * 60_000),
    })),
  );
}

/** Scripts one full follow-up run: rewrite → grade (kb-024) → answer citing kb-024 → judge. */
function scriptFollowUpRun(deps: TestDeps): void {
  deps.models.script('rewrite', { standaloneQuestion: STANDALONE });
  deps.models.script('grade', gradeRelevant('kb-024'));
  deps.models.script(
    'answer',
    draft({
      answer: 'The Pro plan includes 25,000 actions per month [1].',
      cites: [['kb-024', '**Pro:** 25,000 actions per month']],
    }),
  );
  deps.models.script('verify', supported);
}

/** The turns the rewrite step saw, parsed from its prompt. */
function rewriteTurns(deps: TestDeps): { question: string; answer: string }[] {
  const [prompt] = promptsOf(deps, 'rewrite');
  return [
    ...(prompt ?? '').matchAll(
      /<turn>\n<question>([\s\S]*?)<\/question>\n<answer>([\s\S]*?)<\/answer>\n<\/turn>/g,
    ),
  ].map((m) => ({ question: m[1] ?? '', answer: m[2] ?? '' }));
}

describeSpec(feature, ({ Background, Scenario }) => {
  let deps: TestDeps;
  let response: AskResponse;
  let conversationId: string;

  // The Background runs before `BeforeEachScenario` hooks, so it also isolates the scenario.
  Background(({ Given, And }) => {
    Given('the knowledge base is seeded with the 30 TaskFlow articles at version 1', async () => {
      await resetDatabase(testDb.url);
      await seedArticles(testDb.db);
      deps = createTestDeps({ db: testDb.db });
      await indexKnowledgeBase(deps);
      conversationId = randomUUID();
    });
    And('the conversation history window is 3 turns', () => {
      expect(deps.config.CHAT_HISTORY_TURNS).toBe(3);
    });
  });

  Scenario('The first question in a conversation is not rewritten', ({ When, Then, And }) => {
    const question = 'How many labels can a Status column have?';
    When(
      'the agent asks "How many labels can a Status column have?" in a new conversation',
      async () => {
        deps.models.script('grade', gradeRelevant('kb-006'));
        deps.models.script(
          'answer',
          draft({
            answer: 'Up to 40 labels [1].',
            cites: [['kb-006', 'Each Status column can have up to 40 labels.']],
          }),
        );
        deps.models.script('verify', supported);
        response = await answerQuestion(deps, { question });
      },
    );
    Then('no rewrite step runs', () => {
      expect(deps.models.model('rewrite').calls).toHaveLength(0);
    });
    And('the standalone question is the question as asked', () => {
      for (const task of ['grade', 'answer', 'verify'] as const) {
        expect(promptsOf(deps, task)[0]).toContain(`<question>${question}</question>`);
      }
      // Stored and returned as null: the AskResponse contract keeps it for rewritten follow-ups.
      expect(response).toMatchObject({ outcome: 'answered', standaloneQuestion: null });
    });
  });

  Scenario('Only the most recent turns are used', ({ Given, When, Then }) => {
    Given('a conversation with 5 earlier turns', async () => {
      await storeTurns(
        conversationId,
        [1, 2, 3, 4, 5].map((n) => ({ question: `Question ${n}?`, answer: `Answer ${n}.` })),
      );
    });
    When('the agent asks a follow-up', async () => {
      scriptFollowUpRun(deps);
      response = await answerQuestion(deps, { question: FOLLOW_UP, conversationId });
    });
    Then('the rewrite step sees only turns 3, 4 and 5', () => {
      expect(rewriteTurns(deps)).toEqual([
        { question: 'Question 3?', answer: 'Answer 3.' },
        { question: 'Question 4?', answer: 'Answer 4.' },
        { question: 'Question 5?', answer: 'Answer 5.' },
      ]);
      expect(response.standaloneQuestion).toBe(STANDALONE);
    });
  });

  Scenario(
    'Earlier answers enter the history as short plain text',
    ({ Given, When, Then, And }) => {
      const longAnswer = Array.from({ length: 110 }, (_, i) => `Word${String(i).padStart(4, '0')}`)
        .join(' ')
        .slice(0, 900);
      const citations: StoredCitation[] = [1, 2].map((n) => ({
        n,
        articleId: 'kb-024',
        versionId: randomUUID(),
        versionNo: 1,
        versionCreatedAt: SPEC_TODAY.toISOString(),
        title: `Cited title ${n}`,
        url: null,
        quote: `Cited quote ${n}`,
      }));
      Given(
        'a conversation whose last answer is 900 characters long and has 2 citations',
        async () => {
          expect(longAnswer).toHaveLength(900);
          await storeTurns(conversationId, [
            { question: 'How many actions does Standard include?', answer: longAnswer, citations },
          ]);
        },
      );
      When('the agent asks a follow-up', async () => {
        scriptFollowUpRun(deps);
        response = await answerQuestion(deps, { question: FOLLOW_UP, conversationId });
      });
      Then('the rewrite step sees at most the first 600 characters of that answer', () => {
        const [turn] = rewriteTurns(deps);
        const seen = turn?.answer ?? '';
        expect(seen.length).toBeLessThanOrEqual(600);
        expect(seen.length).toBeGreaterThan(550);
        expect(longAnswer.startsWith(seen.replace(/…$/, ''))).toBe(true);
      });
      And('it sees none of its citations', () => {
        const [prompt] = promptsOf(deps, 'rewrite');
        for (const citation of citations) {
          expect(prompt).not.toContain(citation.quote);
          expect(prompt).not.toContain(citation.title);
          expect(prompt).not.toContain(citation.versionId);
        }
      });
    },
  );

  Scenario(
    'History over the token budget drops the oldest turns first',
    ({ Given, When, Then, And }) => {
      // Questions longer than the API accepts (1,000 characters), so that three turns still exceed
      // the budget after each answer is cut to 600 characters: ~728 tokens a turn, so 2 turns fit.
      const turns = [1, 2, 3].map((n) => ({
        question: `Turn ${n} question ${'x'.repeat(2300)}`,
        answer: `Turn ${n} answer ${'y'.repeat(580)}`,
      }));
      Given('a conversation whose last 3 turns together exceed 1,500 tokens', async () => {
        const total = turns.reduce(
          (sum, t) => sum + estimateTokens(t.question) + estimateTokens(t.answer),
          0,
        );
        expect(total).toBeGreaterThan(1500);
        await storeTurns(conversationId, turns);
      });
      When('the agent asks a follow-up', async () => {
        scriptFollowUpRun(deps);
        response = await answerQuestion(deps, { question: FOLLOW_UP, conversationId });
      });
      Then('the oldest turns are dropped until the history fits within 1,500 tokens', () => {
        const seen = rewriteTurns(deps);
        const tokens = seen.reduce(
          (sum, t) => sum + estimateTokens(t.question) + estimateTokens(t.answer),
          0,
        );
        expect(tokens).toBeLessThanOrEqual(1500);
        expect(seen.map((t) => t.question.slice(0, 6))).toEqual(['Turn 2', 'Turn 3']);
      });
      And('the most recent turn is kept', () => {
        expect(rewriteTurns(deps).at(-1)).toEqual(turns[2]);
      });
    },
  );

  Scenario('Only the rewrite step sees the conversation history', ({ Given, When, Then, And }) => {
    const earlier = [
      { question: 'EARLIER-Q1 How many actions does Standard include?', answer: 'EARLIER-A1 250.' },
      { question: 'EARLIER-Q2 Do failed runs count?', answer: 'EARLIER-A2 No.' },
    ];
    Given('a conversation with earlier turns', async () => {
      await storeTurns(conversationId, earlier);
    });
    When('the agent asks a follow-up', async () => {
      scriptFollowUpRun(deps);
      response = await answerQuestion(deps, { question: FOLLOW_UP, conversationId });
    });
    Then(
      'grading, answer generation and verification receive only the standalone question and the retrieved articles',
      () => {
        expect(promptsOf(deps, 'rewrite')[0]).toContain('EARLIER-Q1');
        for (const task of ['grade', 'answer', 'verify'] as const) {
          const [prompt] = promptsOf(deps, task);
          expect(prompt).toContain(`<question>${STANDALONE}</question>`);
          expect(prompt).not.toContain('EARLIER-');
          expect(prompt).not.toContain(FOLLOW_UP);
        }
      },
    );
    And('every citation points to a knowledge-base article version', async () => {
      expect(response.citations.length).toBeGreaterThan(0);
      for (const citation of response.citations) {
        const [version] = await testDb.db
          .select({ versionNo: articleVersions.versionNo })
          .from(articleVersions)
          .where(
            and(
              eq(articleVersions.id, citation.versionId),
              eq(articleVersions.articleId, citation.articleId),
            ),
          );
        expect(version?.versionNo).toBe(citation.versionNo);
      }
    });
  });

  Scenario('The server owns the conversation history', ({ Given, When, Then, And }) => {
    const stored = [
      { question: 'STORED-1 How many actions does Standard include?', answer: '250 per month.' },
      { question: 'STORED-2 Do failed runs count?', answer: 'No.' },
    ];
    Given('conversation "C1" has 2 stored turns', async () => {
      await storeTurns(conversationId, stored);
    });
    When(
      'the agent asks a follow-up in conversation "C1" and the request also carries a made-up history',
      async () => {
        scriptFollowUpRun(deps);
        // Sent as a client would: an extra field the API contract doesn't have.
        const request = {
          question: FOLLOW_UP,
          conversationId,
          history: [{ question: 'MADE-UP question', answer: 'MADE-UP: Pro includes 100,000.' }],
        };
        response = await answerQuestion(deps, request);
      },
    );
    Then('the rewrite step sees the 2 stored turns', () => {
      expect(rewriteTurns(deps)).toEqual(stored);
    });
    And('the made-up history is not used', () => {
      expect(deps.models.chatCallCount()).toBe(4);
      for (const task of ['rewrite', 'grade', 'answer', 'verify'] as const) {
        expect(promptsOf(deps, task)[0]).not.toContain('MADE-UP');
      }
    });
  });
});
