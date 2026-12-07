import type { ArticleContent } from '@kb/shared';

/** Title, category and tag differences between two versions of an article (the body has a diff). */
export function FieldChanges({ before, after }: { before: ArticleContent; after: ArticleContent }) {
  const changes = [
    ['Title', before.title, after.title],
    ['Category', before.category, after.category],
    ['Tags', before.tags.join(', '), after.tags.join(', ')],
  ].filter(([, from, to]) => from !== to);
  if (changes.length === 0) return null;
  return (
    <ul className="kb-field-changes">
      {changes.map(([label, from, to]) => (
        <li key={label}>
          <b>{label}:</b> <del>{from || '—'}</del> → <ins>{to || '—'}</ins>
        </li>
      ))}
    </ul>
  );
}
