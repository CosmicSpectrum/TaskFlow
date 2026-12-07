import { ARTICLE_CATEGORIES, type ArticleContent, ArticleContentSchema, LIMITS } from '@kb/shared';
import { Input, Select } from 'antd';
import type { ReactNode } from 'react';

/** First validation problem of the content, using the same schema the API applies. */
export function contentProblem(content: ArticleContent): string | null {
  const result = ArticleContentSchema.safeParse(content);
  if (result.success) return null;
  const issue = result.error.issues[0]!;
  const field = { title: 'Title', category: 'Category', tags: 'Tags', bodyMd: 'Body' };
  return `${field[issue.path[0] as keyof ArticleContent]}: ${issue.message}`;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="kb-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

interface ContentFieldsProps {
  content: ArticleContent;
  onChange: (content: ArticleContent) => void;
}

/** Title, category and tags: shared by the article editor and "edit & accept". */
export function ContentFields({ content, onChange }: ContentFieldsProps) {
  const set = (patch: Partial<ArticleContent>) => onChange({ ...content, ...patch });
  return (
    <>
      <Field label="Title">
        <Input
          value={content.title}
          maxLength={LIMITS.titleMaxChars}
          onChange={(event) => set({ title: event.target.value })}
        />
      </Field>
      <Field label="Category">
        <Select
          value={content.category}
          onChange={(category) => set({ category })}
          options={ARTICLE_CATEGORIES.map((value) => ({ value, label: value }))}
        />
      </Field>
      <Field label="Tags">
        <Select
          mode="tags"
          value={content.tags}
          maxCount={LIMITS.tagsMax}
          suffix={null}
          tokenSeparators={[',']}
          placeholder="Type a tag and press Enter"
          onChange={(tags: string[]) => set({ tags })}
        />
      </Field>
    </>
  );
}
