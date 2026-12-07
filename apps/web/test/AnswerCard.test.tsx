import type { ConversationTurn } from '@kb/shared';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { AnswerCard } from '../src/pages/AnswerCard.tsx';
import { renderApp } from './render.tsx';

const turn = (patch: Partial<ConversationTurn>): ConversationTurn => ({
  questionId: '00000000-0000-4000-8000-000000000001',
  question: 'q',
  createdAt: new Date().toISOString(),
  outcome: 'answered',
  answer: 'Yes.',
  missingPart: null,
  declineReason: null,
  citations: [],
  standaloneQuestion: null,
  ...patch,
});

const flag = () => screen.queryByText(/Flagged as a knowledge gap/);

describe('answer card', () => {
  it('partial: shows the missing part once, in its own note', () => {
    renderApp(
      <AnswerCard
        turn={turn({
          outcome: 'partial',
          answer: "Pro costs $19.\n\nThe knowledge base doesn't cover single sign-on.",
          missingPart: 'single sign-on',
        })}
      />,
    );
    expect(screen.getByText('Not in the knowledge base')).toBeDefined();
    expect(screen.getAllByText(/single sign-on/)).toHaveLength(1);
    expect(flag()).not.toBeNull();
  });

  it.each([
    ['not_covered', true],
    ['verification_failed', true],
    ['off_topic', false],
    ['injection', false],
  ] as const)('declined as %s: flagged as a gap is %s (C9)', (declineReason, flagged) => {
    renderApp(<AnswerCard turn={turn({ outcome: 'declined', declineReason })} />);
    expect(flag() !== null).toBe(flagged);
  });
});
