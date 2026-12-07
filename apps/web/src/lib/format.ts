import type { ChangeRef, Citation } from '@kb/shared';

const dateFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const dateTimeFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const relativeFormat = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

export const formatDate = (iso: string) => dateFormat.format(new Date(iso));
export const formatDateTime = (iso: string) => dateTimeFormat.format(new Date(iso));

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return 'just now';
  if (abs < 3600) return relativeFormat.format(Math.round(seconds / 60), 'minute');
  if (abs < 86_400) return relativeFormat.format(Math.round(seconds / 3600), 'hour');
  if (abs < 7 * 86_400) return relativeFormat.format(Math.round(seconds / 86_400), 'day');
  return formatDate(iso);
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** Feed changes have a readable id (`CHG-001`); manual ones only a uuid, which we don't show. */
export function changeCode(change: Pick<ChangeRef, 'externalId'>): string {
  return /^CHG-/.test(change.externalId) ? change.externalId : 'Manual change';
}

export function changeLabel(change: ChangeRef): string {
  return change.title ? `${changeCode(change)} · ${change.title}` : changeCode(change);
}

/** Article page URL that highlights the cited quote and knows which version was cited. */
export function citationHref({ articleId, versionId, quote }: Citation): string {
  const query = new URLSearchParams({ quote, version: versionId });
  return `/articles/${articleId}?${query.toString()}`;
}
