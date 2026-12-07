/**
 * Helpers shared by the change-graph and lesson prompts. Not a prompt itself.
 */

/**
 * Wraps untrusted text (release notes, article bodies, reviewer feedback) in `<tag>…</tag>` so the
 * prompt can tell the model it is data. A closing tag inside the text is removed, so the text cannot
 * end the block early and smuggle in instructions.
 */
export function delimit(tag: string, text: string): string {
  return `<${tag}>\n${text.replaceAll(`</${tag}>`, '')}\n</${tag}>`;
}

/**
 * Reviewer lessons as a numbered list (`#1 …`) in a `<reviewer_rules>` block, or `(none)`. The number
 * is how models refer to a lesson. The rules come from reviewer feedback, so they are delimited too.
 */
export function formatReviewerRules(lessons: readonly { rule: string }[]): string {
  if (lessons.length === 0) return '(none)';
  return delimit(
    'reviewer_rules',
    lessons.map((lesson, i) => `#${i + 1} ${lesson.rule}`).join('\n'),
  );
}

/** A bullet list, or `(none)`. */
export function formatBulletList(items: readonly string[]): string {
  return items.length === 0 ? '(none)' : items.map((item) => `- ${item}`).join('\n');
}

/** The normalized change as a `<change>` block: what screening, planning and drafting work from. */
export function formatChangeBlock(change: {
  title: string;
  changeType: string;
  facts: readonly string[];
  effectiveDates: readonly { date: string; what: string }[];
}): string {
  const dates = change.effectiveDates.map((d) => `${d.date}: ${d.what}`);
  return delimit(
    'change',
    `${change.title} (${change.changeType})
Facts:
${formatBulletList(change.facts)}
Effective dates:
${formatBulletList(dates)}`,
  );
}

/** An article as an `<article>` block with its id, title and category. */
export function formatArticleBlock(article: {
  articleId: string;
  title: string;
  category: string;
  bodyMd: string;
}): string {
  return delimit(
    'article',
    `id: ${article.articleId}
title: ${article.title}
category: ${article.category}

${article.bodyMd}`,
  );
}

/** `YYYY-MM-DD` in UTC. */
export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
