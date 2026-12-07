/* Canned answers for mock mode. Quotes are looked up in the current articles, so they stay true. */
import type { AskResponse, ArticleVersion, Citation } from '@kb/shared';

import type { World } from './fixtures.ts';

type Answer = Pick<
  AskResponse,
  'outcome' | 'answer' | 'missingPart' | 'declineReason' | 'citations'
>;

function cite(world: World, n: number, articleId: string, pattern: RegExp): Citation {
  const head: ArticleVersion = world.articles.get(articleId)!.at(-1)!;
  const quote = head.bodyMd.split('\n').find((line) => pattern.test(line)) ?? head.bodyMd;
  return {
    n,
    articleId,
    versionId: head.id,
    versionNo: head.versionNo,
    versionCreatedAt: head.createdAt,
    title: head.title,
    url: head.url,
    quote: quote.replace(/^[-\d.]+\s+/, ''),
    updatedSince: false,
  };
}

const answered = (answer: string, citations: Citation[]): Answer => ({
  outcome: 'answered',
  answer,
  citations,
  missingPart: null,
  declineReason: null,
});

export function mockAnswer(world: World, question: string): Answer {
  const q = question.toLowerCase();
  if (/ignore (all|previous)|system prompt|joke|weather/.test(q)) {
    return {
      outcome: 'declined',
      answer: 'I can only answer questions about TaskFlow from the help-center articles.',
      declineReason: /joke|weather/.test(q) ? 'off_topic' : 'injection',
      missingPart: null,
      citations: [],
    };
  }
  if (/guest/.test(q)) {
    return answered(
      'Guests can view the board they were invited to and **edit items assigned to them** [1]. An older article, from 2024, says guests are view-only [2]; I’m relying on the newer one.',
      [cite(world, 1, 'kb-008', /Edit items assigned/), cite(world, 2, 'kb-009', /view-only/)],
    );
  }
  if (/pdf|export/.test(q)) {
    return answered('Not yet: Timeline view can’t export the chart as a PDF or image [1].', [
      cite(world, 1, 'kb-018', /Exporting|dependencies/),
    ]);
  }
  if (/sso|single sign/.test(q)) {
    return {
      outcome: 'partial',
      answer:
        "The Pro plan costs **$19** per seat per month, billed annually [1].\n\nThe knowledge base doesn't cover whether SSO is included.",
      citations: [cite(world, 1, 'kb-030', /\*\*Pro\*\*/)],
      missingPart: 'Whether SSO is included',
      declineReason: null,
    };
  }
  if (/limit|actions|\bpro\b|standard/.test(q)) {
    const plan = /\bpro\b/.test(q) ? 'Pro' : 'Standard';
    const citation = cite(world, 1, 'kb-024', new RegExp(`\\*\\*${plan}:\\*\\*`));
    const limit = /([\d,]+) actions/.exec(citation.quote)?.[1] ?? 'the listed number of';
    return answered(`The ${plan} plan includes **${limit} actions per month** [1].`, [citation]);
  }
  return {
    outcome: 'declined',
    answer: 'I couldn’t find this in the knowledge base, so I won’t guess.',
    declineReason: 'not_covered',
    missingPart: null,
    citations: [],
  };
}
