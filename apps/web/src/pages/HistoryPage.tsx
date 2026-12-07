import { LinkOutlined, SwapOutlined, UndoOutlined } from '@ant-design/icons';
import type { ArticleVersion, ArticleVersionSummary } from '@kb/shared';
import { Alert, App, Button, Checkbox, Skeleton, Tag, Timeline } from 'antd';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';

import { useProposals, useRollbackArticle, useVersion, useVersions } from '../api/queries.ts';
import { DiffView } from '../components/DiffView.tsx';
import { LoadError, Page } from '../components/Page.tsx';
import { VersionSourceTag } from '../components/Tags.tsx';
import { lineHunks } from '../lib/diff.ts';
import { formatDateTime, plural } from '../lib/format.ts';
import { useReviewer } from '../lib/preferences.tsx';

/** Everything a version holds as one text, so a single diff shows any kind of change. */
function asText({ title, category, tags, status, bodyMd }: ArticleVersion): string {
  return [
    `Title: ${title}`,
    `Category: ${category}`,
    `Tags: ${tags.join(', ')}`,
    `Status: ${status}`,
    '',
    bodyMd,
  ].join('\n');
}

function Comparison({ articleId, ids }: { articleId: string; ids: [string, string] }) {
  const first = useVersion(articleId, ids[0]);
  const second = useVersion(articleId, ids[1]);
  const error = first.error ?? second.error;
  if (error) {
    return (
      <LoadError
        error={error}
        onRetry={() => void Promise.all([first.refetch(), second.refetch()])}
      />
    );
  }
  if (!first.data || !second.data) return <Skeleton active />;
  const [older, newer] =
    first.data.versionNo < second.data.versionNo
      ? [first.data, second.data]
      : [second.data, first.data];
  return (
    <section>
      <h3>
        Comparing <span className="kb-mono">v{older.versionNo}</span> →{' '}
        <span className="kb-mono">v{newer.versionNo}</span>
      </h3>
      <DiffView
        hunks={lineHunks(asText(older), asText(newer))}
        mode="split"
        labels={[`v${older.versionNo}`, `v${newer.versionNo}`]}
      />
    </section>
  );
}

function History({
  articleId,
  versions,
}: {
  articleId: string;
  versions: ArticleVersionSummary[];
}) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const author = useReviewer();
  const { message, modal } = App.useApp();
  const rollback = useRollbackArticle(articleId);
  const pending = useProposals('pending').data?.items ?? [];
  // `?compare=a,b` preselects two versions (links from citations and accepted proposals).
  const [selected, setSelected] = useState(
    () => params.get('compare')?.split(',').slice(0, 2) ?? [],
  );
  const current = versions[0]!;
  const outdated = pending.filter((p) => p.article?.id === articleId && p.isOutdated);
  const versionNo = (id: string | null) => versions.find((v) => v.id === id)?.versionNo;

  /** At most two ticked: a third replaces the one ticked first. */
  const toggle = (id: string) =>
    setSelected((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id].slice(-2)));

  const confirmRollback = (target: ArticleVersionSummary) =>
    void modal.confirm({
      title: `Roll back to v${target.versionNo}?`,
      content: 'This creates a new version with this content. History is kept.',
      okText: 'Roll back',
      onOk: () =>
        rollback.mutateAsync({ baseVersionId: current.id, toVersionId: target.id, author }).then(
          () => void message.success(`Rolled back to v${target.versionNo}`),
          (error: Error) => void message.error(error.message),
        ),
    });

  return (
    <>
      {rollback.isSuccess && (
        <Alert
          showIcon
          type="success"
          title={`A new version (v${rollback.data.currentVersion.versionNo}) was created`}
          description="Nothing was deleted; earlier versions are still in the history."
        />
      )}
      {outdated.length > 0 && (
        <Alert
          showIcon
          type="warning"
          title={`${plural(outdated.length, 'pending proposal')} drafted against an older version`}
          description="It can’t be accepted any more: reject it, and edit the article manually if needed."
          action={
            <Button size="small" onClick={() => void navigate(`/review/${outdated[0]!.id}`)}>
              Open proposal
            </Button>
          }
        />
      )}
      <div className="kb-card pad">
        <p className="kb-muted">
          <SwapOutlined /> Tick two versions to compare them
        </p>
        <Timeline
          items={versions.map((version) => ({
            key: version.id,
            color: version.id === current.id ? 'var(--ant-color-primary)' : 'gray',
            content: (
              <div className="kb-version">
                <div className="kb-meta">
                  <Checkbox
                    aria-label={`Compare version ${version.versionNo}`}
                    checked={selected.includes(version.id)}
                    onChange={() => toggle(version.id)}
                  />
                  <b className="kb-mono">v{version.versionNo}</b>
                  <VersionSourceTag source={version.source} />
                  {version.id === current.id && (
                    <Tag color="cyan" variant="filled">
                      Current
                    </Tag>
                  )}
                  {version.status === 'archived' && <Tag variant="filled">Archived</Tag>}
                </div>
                {version.note && <div>{version.note}</div>}
                <div className="kb-muted">
                  {version.author} · {formatDateTime(version.createdAt)}
                  {version.rolledBackFromVersionId &&
                    ` · copied from v${versionNo(version.rolledBackFromVersionId) ?? '?'}`}
                  {version.proposalId && (
                    <>
                      {' · '}
                      <Link to={`/review/${version.proposalId}`}>
                        <LinkOutlined /> Proposal
                      </Link>
                    </>
                  )}
                </div>
                {version.id !== current.id && (
                  <Button
                    size="small"
                    icon={<UndoOutlined />}
                    onClick={() => confirmRollback(version)}
                  >
                    Roll back to this version
                  </Button>
                )}
              </div>
            ),
          }))}
        />
      </div>
      {selected.length === 2 && (
        <Comparison articleId={articleId} ids={selected as [string, string]} />
      )}
    </>
  );
}

export default function HistoryPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const query = useVersions(id);
  const versions = query.data?.items;
  return (
    <Page
      title="Version history"
      documentTitle={`History of ${id}`}
      subtitle={
        <>
          <span className="kb-id">{id}</span>
          {versions?.[0] && ` · ${versions[0].title}`}
        </>
      }
      extra={<Button onClick={() => void navigate(`/articles/${id}`)}>Back to article</Button>}
    >
      {versions?.length ? (
        <History key={id} articleId={id} versions={versions} />
      ) : query.isError ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <Skeleton active paragraph={{ rows: 8 }} />
      )}
    </Page>
  );
}
