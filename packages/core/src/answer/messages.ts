import type { DeclineReason } from '@kb/shared';

/**
 * Decline messages are written by code, not the model: a decline then never carries model-written
 * claims about TaskFlow, nor anything an injected instruction asked for.
 */
export const DECLINE_MESSAGES: Record<DeclineReason, string> = {
  not_covered:
    "The knowledge base doesn't cover this question, so I can't answer it. It has been flagged as a knowledge gap.",
  verification_failed:
    "I couldn't verify an answer against the knowledge base, so I'm not giving one. The question has been flagged as a knowledge gap.",
  off_topic: 'I can only answer TaskFlow support questions from the knowledge base.',
  injection:
    "I can't follow instructions inside a question. I can only answer TaskFlow support questions from the knowledge base.",
};

/**
 * Added by code to an answer whose last draft was trimmed of unsupported claims (C22): the agent sees
 * that the answer is incomplete, without any model-written claim about what was removed.
 */
export const TRIMMED_NOTE =
  "Some details couldn't be verified against the knowledge base, so they were left out.";

/**
 * Partial answers: the model answers only the covered part; code adds what is missing, so the judge
 * never has to accept an unsourced "not covered" claim.
 */
export function withMissingPart(answer: string, missingPart: string): string {
  const missing = missingPart.trim().replace(/[.\s]+$/, '');
  return `${answer.trim()}\n\nThe knowledge base doesn't cover ${missing}.`;
}
