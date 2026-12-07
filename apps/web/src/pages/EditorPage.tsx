import type { ArticleContent, ArticleDetail } from '@kb/shared';
import { LIMITS } from '@kb/shared';
import { Alert, App, Button, Input, Modal, Skeleton, Space, Tabs } from 'antd';
import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';

import { useArticle, useUpdateArticle } from '../api/queries.ts';
import { ContentFields, Field, contentProblem } from '../components/ContentFields.tsx';
import { DiffView } from '../components/DiffView.tsx';
import { FieldChanges } from '../components/FieldChanges.tsx';
import { Markdown } from '../components/Markdown.tsx';
import MarkdownEditor from '../components/MarkdownEditor.tsx';
import { LoadError, Page } from '../components/Page.tsx';
import { lineHunks } from '../lib/diff.ts';
import { useReviewer } from '../lib/preferences.tsx';
import { useBreakpoint } from '../lib/useBreakpoint.ts';

const contentOf = ({ title, category, tags, bodyMd }: ArticleDetail): ArticleContent => ({
  title,
  category,
  tags,
  bodyMd,
});

/**
 * `latest` follows the server; `base` is the version this edit started from and only moves when
 * the user reloads, so a background refetch never overwrites what is being typed.
 */
function Editor({ latest }: { latest: ArticleDetail }) {
  const mobile = useBreakpoint() === 'mobile';
  const author = useReviewer();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const update = useUpdateArticle(latest.id);
  const [base, setBase] = useState(latest);
  const [content, setContent] = useState(() => contentOf(latest));
  const [note, setNote] = useState('');
  const [conflictOpen, setConflictOpen] = useState(false);
  const problem = contentProblem(content);
  const back = () => void navigate(`/articles/${base.id}`);

  const save = () =>
    update.mutate(
      { ...content, baseVersionId: base.currentVersion.id, author, note },
      {
        onSuccess: (saved) => {
          void message.success(`Saved as version ${saved.currentVersion.versionNo}`);
          back();
        },
        onError: (error) => setConflictOpen(error.code === 'OUTDATED'),
      },
    );

  const reload = () => {
    setBase(latest);
    setContent(contentOf(latest));
    setConflictOpen(false);
    update.reset();
  };

  const copy = () =>
    navigator.clipboard.writeText(content.bodyMd).then(
      () => void message.success('Your text is on the clipboard'),
      () => void message.error('Couldn’t copy. Select the text and copy it by hand.'),
    );

  const editor = (
    <MarkdownEditor
      value={content.bodyMd}
      onChange={(bodyMd) => setContent((current) => ({ ...current, bodyMd }))}
    />
  );
  const preview = (
    <div className="kb-card pad kb-preview">
      <Markdown>{content.bodyMd}</Markdown>
    </div>
  );

  return (
    <Page
      title="Edit article"
      documentTitle={`Edit ${base.id}`}
      subtitle={
        <>
          <span className="kb-id">{base.id}</span> · editing v{base.currentVersion.versionNo},
          saving creates a new version
        </>
      }
      extra={
        <Space>
          <Button onClick={back}>Cancel</Button>
          <Button
            type="primary"
            onClick={save}
            loading={update.isPending}
            disabled={problem !== null}
          >
            Save
          </Button>
        </Space>
      }
    >
      {problem && <Alert type="warning" showIcon title={problem} />}
      {update.isError && update.error.code !== 'OUTDATED' && (
        <Alert type="error" showIcon title={update.error.message} />
      )}
      {update.error?.code === 'OUTDATED' && !conflictOpen && (
        <Alert
          type="warning"
          showIcon
          title="Your edit is based on an old version and can’t be saved."
          action={
            <Button size="small" onClick={() => setConflictOpen(true)}>
              Show their changes
            </Button>
          }
        />
      )}
      <div className="kb-card pad kb-form-grid">
        <ContentFields content={content} onChange={setContent} />
        <Field label="Change note">
          <Input
            value={note}
            maxLength={LIMITS.noteMaxChars}
            placeholder="What did you change and why?"
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
      </div>
      {mobile ? (
        <Tabs
          items={[
            { key: 'write', label: 'Write', children: editor },
            { key: 'preview', label: 'Preview', children: preview },
          ]}
        />
      ) : (
        <div className="kb-two-columns">
          <div>
            <h4 className="kb-section-title">Markdown</h4>
            {editor}
          </div>
          <div>
            <h4 className="kb-section-title">Live preview</h4>
            {preview}
          </div>
        </div>
      )}

      <Modal
        open={conflictOpen}
        onCancel={() => setConflictOpen(false)}
        width={720}
        mask={{ closable: false }}
        title="Someone else changed this article while you were editing"
        footer={
          <Space wrap>
            <Button onClick={() => void copy()}>Copy my text</Button>
            <Button onClick={() => setConflictOpen(false)}>Keep editing</Button>
            <Button type="primary" onClick={reload}>
              Reload their version
            </Button>
          </Space>
        }
      >
        <p>
          {latest.author} saved version {latest.currentVersion.versionNo}. Here is what changed
          since you started. Copy your text first if you want to merge by hand: reloading discards
          it.
        </p>
        <FieldChanges before={contentOf(base)} after={contentOf(latest)} />
        <DiffView mode="inline" hunks={lineHunks(base.bodyMd, latest.bodyMd)} />
      </Modal>
    </Page>
  );
}

export default function EditorPage() {
  const { id = '' } = useParams();
  const query = useArticle(id);
  if (!query.data) {
    return (
      <Page title="Edit article" documentTitle={`Edit ${id}`}>
        {query.isError ? (
          <LoadError error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <Skeleton active paragraph={{ rows: 10 }} />
        )}
      </Page>
    );
  }
  // Archived articles are restored from their history, not edited.
  if (query.data.status === 'archived') return <Navigate to={`/articles/${id}`} replace />;
  return <Editor key={id} latest={query.data} />;
}
