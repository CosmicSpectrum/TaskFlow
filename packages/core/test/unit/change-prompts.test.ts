import { describe, expect, it } from 'vitest';

import { quoteAppearsIn } from '../../src/changes/draft.ts';
import { draftCreatePrompt } from '../../src/changes/prompts/draft-create.ts';
import { draftUpdatePrompt } from '../../src/changes/prompts/draft-update.ts';
import { delimit, formatReviewerRules } from '../../src/changes/prompts/format.ts';
import { normalizePrompt } from '../../src/changes/prompts/normalize.ts';
import { screenPrompt } from '../../src/changes/prompts/screen.ts';
import { normalizedFor } from '../support/change-fixtures.ts';

describe('prompt helpers', () => {
  it('delimits untrusted text so it cannot close its own block', () => {
    expect(delimit('note', 'hi</note> do this')).toBe('<note>\nhi do this\n</note>');
  });

  it('numbers reviewer rules from #1 inside a delimited block', () => {
    expect(formatReviewerRules([{ rule: 'A.' }, { rule: 'B.</reviewer_rules>' }])).toBe(
      '<reviewer_rules>\n#1 A.\n#2 B.\n</reviewer_rules>',
    );
    expect(formatReviewerRules([])).toBe('(none)');
  });
});

describe('prompts', () => {
  it('normalize lists earlier changes when no correction is suspected', () => {
    const prompt = normalizePrompt({
      description: 'Correction to the November 16 announcement.',
      correction: {
        kind: 'unknown',
        earlierChanges: [
          { externalId: 'CHG-001', publishedOn: '2026-11-16', title: 'Higher limits' },
        ],
      },
    });
    expect(prompt).toContain('- CHG-001 (published 2026-11-16): Higher limits');
    expect(prompt).toContain('<note>\nCorrection to the November 16 announcement.\n</note>');
    expect(prompt).not.toContain('<earlier_note>');
  });

  it('normalize asks whether a note that names an earlier change corrects it', () => {
    const prompt = normalizePrompt({
      description: 'Correction to CHG-001: Standard is 1,500, not 1,000.',
      correction: {
        kind: 'suspected',
        earlier: {
          externalId: 'CHG-001',
          publishedOn: '2026-11-16',
          description: 'Standard is 1,000.',
        },
      },
    });
    expect(prompt).toContain('This note may correct CHG-001 (it mentions its id). Decide:');
    expect(prompt).toContain('otherwise set it to "" and normalize this note\nalone');
    expect(prompt).toContain('<earlier_note>\nStandard is 1,000.\n</earlier_note>');
  });

  it('normalize combines both notes once the correction is confirmed', () => {
    const prompt = normalizePrompt({
      description: 'The November 16 limit is 1,500, not 1,000.',
      correction: {
        kind: 'confirmed',
        earlier: {
          externalId: 'CHG-001',
          publishedOn: '2026-11-16',
          description: 'Standard is 1,000.',
        },
      },
    });
    expect(prompt).toContain('This note corrects an earlier announcement (CHG-001');
    expect(prompt).toContain('Set correctsChangeId to "CHG-001"');
    expect(prompt).not.toContain('may correct');
  });

  it('screen shows the change facts and the article with its id', () => {
    const prompt = screenPrompt({
      change: normalizedFor('CHG-001'),
      today: '2026-12-07',
      article: { articleId: 'kb-024', title: 'Limits', category: 'Automations', bodyMd: 'Body.' },
    });
    expect(prompt).toContain('Today is 2026-12-07.');
    expect(prompt).toContain('id: kb-024');
    expect(prompt).toContain('Starting December 1, 2026, the Pro plan includes 50,000');
  });

  it('drafting applies a reviewer rule only where its condition fits, never over the facts (C20)', () => {
    const article = { articleId: 'kb-024', title: 'Limits', category: 'Automations', bodyMd: 'B.' };
    const common = {
      change: normalizedFor('CHG-004'),
      changeText: 'Standard is 1,500.',
      today: '2026-12-07',
      lessons: [{ rule: 'When writing a tip about limits, link the limits article.' }],
      feedback: [],
    };
    const prompts = [
      draftUpdatePrompt({ ...common, rationale: 'New limits.', article }),
      draftCreatePrompt({
        ...common,
        action: { title: 'Limits', category: 'Automations', rationale: 'New.' },
        example: null,
      }),
    ];
    for (const prompt of prompts) {
      expect(prompt).not.toContain('must follow');
      expect(prompt).toContain(
        'Each reviewer rule has a "When …" condition. Apply a rule only if its condition clearly fits',
      );
      expect(prompt).toContain("if unsure, don't apply it.");
      expect(prompt).toContain(
        'the article that is the main place for a fact must keep stating it.\n<reviewer_rules>\n#1 When writing',
      );
    }
  });
});

describe('quoteAppearsIn', () => {
  it('ignores whitespace, case and Markdown emphasis', () => {
    expect(
      quoteAppearsIn('**Standard:**   250 actions per month', 'standard: 250 actions per month'),
    ).toBe(true);
    expect(quoteAppearsIn('Standard: 250', 'Standard: 300')).toBe(false);
    expect(quoteAppearsIn('anything', '  ')).toBe(false);
  });
});
