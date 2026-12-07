import { describe, expect, it } from 'vitest';

import { dateWithAge, readableQuote } from '../src/lib/format.ts';

const now = Date.parse('2026-12-07T12:00:00.000Z');

describe('dateWithAge', () => {
  it('adds the age to a recent date', () => {
    expect(dateWithAge('2026-12-04T12:00:00.000Z', now)).toBe('Dec 4, 2026 · 3 days ago');
  });

  it('shows an older date only once', () => {
    expect(dateWithAge('2026-11-16T12:00:00.000Z', now)).toBe('Nov 16, 2026');
  });
});

describe('readableQuote', () => {
  it('drops bold markers and the prompt escaping', () => {
    expect(readableQuote('**Admin** &gt; **Usage**')).toBe('Admin > Usage');
  });
});
