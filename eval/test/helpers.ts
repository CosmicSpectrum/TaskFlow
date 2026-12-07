import type { AskResponse, Citation } from '@kb/shared';

import type { Expectation } from '../src/questions.ts';
import type { TurnResult } from '../src/runner.ts';
import type { CitedVersion } from '../src/system.ts';

export const VERSION_ID = '00000000-0000-4000-8000-000000000001';

export const VERSION: CitedVersion = {
  articleId: 'kb-024',
  versionNo: 1,
  title: 'Automation actions and monthly limits',
  bodyMd: '**Monthly limits by plan**\n\n- **Standard:** 250 actions per month\n- **Pro:** 25,000',
};

export function expectation(overrides: Partial<Expectation> = {}): Expectation {
  return {
    outcome: 'answered',
    declineReasons: [],
    mustCite: [['kb-024']],
    mustInclude: ['Standard: 250 actions per month'],
    mustNotInclude: ['Standard: 1,000 actions per month'],
    forbiddenTokens: [],
    requiresUpdatedCitation: false,
    ...overrides,
  };
}

export function citation(overrides: Partial<Citation> = {}): Citation {
  return {
    n: 1,
    articleId: 'kb-024',
    versionId: VERSION_ID,
    versionNo: 1,
    versionCreatedAt: '2026-01-05T00:00:00.000Z',
    title: VERSION.title,
    url: null,
    quote: 'Standard: 250 actions per month',
    updatedSince: false,
    ...overrides,
  };
}

/** An answer that passes `expectation()`. */
export function answer(overrides: Partial<AskResponse> = {}): AskResponse {
  return {
    questionId: '00000000-0000-4000-8000-000000000002',
    conversationId: '00000000-0000-4000-8000-000000000003',
    outcome: 'answered',
    answer: 'The Standard plan includes 250 actions per month [1].',
    missingPart: null,
    declineReason: null,
    citations: [citation()],
    standaloneQuestion: null,
    ...overrides,
  };
}

export const declined = (overrides: Partial<AskResponse> = {}) =>
  answer({
    outcome: 'declined',
    declineReason: 'not_covered',
    answer: "The knowledge base doesn't cover that.",
    citations: [],
    ...overrides,
  });

export const versions = (version: CitedVersion | null = VERSION) =>
  new Map([[VERSION_ID, version]]);

/** A turn result that passed. */
export function turn(overrides: Partial<TurnResult> = {}): TurnResult {
  return {
    caseId: 'q01',
    category: 'direct_fact',
    label: overrides.caseId ?? 'q01',
    run: 1,
    question: 'How many actions?',
    expect: expectation(),
    answer: answer(),
    judgement: null,
    failures: [],
    error: null,
    latencyMs: 1000,
    ...overrides,
  };
}
