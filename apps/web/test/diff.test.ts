import { describe, expect, it } from 'vitest';

import { editHunks, lineHunks, proposalHunks } from '../src/lib/diff.ts';

const body = ['Limits', '', '- Basic: none', '- Standard: 250', '- Pro: 25,000', '- Big: 1'].join(
  '\n',
);
const edit = (find: string, replace: string) => ({ find, replace, reason: `why ${find}` });
const edits = [edit('Standard: 250', 'Standard: 1,500'), edit('Pro: 25,000', 'Pro: 50,000')];

describe('editHunks', () => {
  it('gives every edit its own hunk and reason, with unchanged lines as context', () => {
    expect(editHunks(body, edits)).toEqual([
      {
        before: ['- Standard: 250'],
        after: ['- Standard: 1,500'],
        contextBefore: '- Basic: none',
        contextAfter: null, // the next line is changed by the other edit
        reasons: ['why Standard: 250'],
      },
      {
        before: ['- Pro: 25,000'],
        after: ['- Pro: 50,000'],
        contextBefore: null,
        contextAfter: '- Big: 1',
        reasons: ['why Pro: 25,000'],
      },
    ]);
  });

  it('shows an insertion as added lines only, keeping the anchor as context', () => {
    const [hunk] = editHunks(body, [edit('- Basic: none', '- Basic: none\n- Plus: 10')])!;
    expect(hunk).toMatchObject({
      before: [],
      after: ['- Plus: 10'],
      contextBefore: '- Basic: none',
    });
  });

  it('merges edits on the same line', () => {
    const hunks = editHunks(body, [edit('Standard', 'Team'), edit('250', '300')])!;
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ after: ['- Team: 300'] });
    expect(hunks[0]!.reasons).toHaveLength(2);
  });

  it('falls back to a plain diff when an edit cannot be located', () => {
    const missing = [edit('not there', 'x')];
    expect(editHunks(body, missing)).toBeNull();
    const [hunk] = proposalHunks(body, body.replace('250', '300'), missing);
    expect(hunk).toMatchObject({ after: ['- Standard: 300'], reasons: [] });
  });
});

describe('proposalHunks', () => {
  const proposed = body.replace('250', '1,500').replace('25,000', '50,000');

  it('uses the edits, with their reasons, when they reproduce the proposed text', () => {
    const hunks = proposalHunks(body, `${proposed}\n`, edits);
    expect(hunks.map((hunk) => hunk.reasons)).toEqual([['why Standard: 250'], ['why Pro: 25,000']]);
  });

  it('shows a plain diff of what gets published when they do not', () => {
    const published = proposed.replace('Big: 1', 'Big: 2');
    const hunks = proposalHunks(body, published, edits);
    expect(hunks.flatMap((hunk) => hunk.after)).toContain('- Big: 2');
    expect(hunks.every((hunk) => hunk.reasons.length === 0)).toBe(true);
  });
});

describe('lineHunks', () => {
  it('is empty for identical text', () => {
    expect(lineHunks(body, body)).toEqual([]);
  });

  it('reports removed lines', () => {
    expect(lineHunks(body, body.replace('\n- Big: 1', ''))).toMatchObject([
      { before: ['- Big: 1'], after: [] },
    ]);
  });
});
