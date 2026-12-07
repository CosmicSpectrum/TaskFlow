import { LinkOutlined, SwapOutlined, UndoOutlined } from '@ant-design/icons';
import type { ArticleVersionSummary } from '@kb/shared';
import { App, Button, Checkbox, Skeleton, Tag, Timeline } from 'antd';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';

import { useProposals, useRollbackArticle, useVersion, useVersions } from '../api/queries.ts';
import { ActionAlert } from '../components/ActionAlert.tsx';
import { DiffView } from '../components/DiffView.tsx';
import { FieldChanges } from '../components/FieldChanges.tsx';
import { LoadError, Page } from '../components/Page.tsx';
import { VersionSourceTag } from '../components/Tags.tsx';
import { lineHunks } from '../lib/diff.ts';
import { formatDateTime, plural } from '../lib/format.ts';
import { useReviewer } from '../lib/preferences.tsx';
import { useBreakpoint } from '../lib/useBreakpoint.ts';

function Comparison({ articleId, ids }: { articleId: string; ids: [string, string] }) {
  const mobile = useBreakpoint() === 'mobile';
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
  const [older, newer] = [first.data, second.data].sort((a, b) => a.versionNo - b.versionNo) as [
    typeof first.data,
    typeof first.data,
  ];
  const hunks = lineHunks(older.bodyMd, newer.bodyMd);
  return (
    <section>
      <h3>
        Comparing <span className="kb-mono">v{older.versionNo}</span> →{' '}
        <span className="kb-mono">v{newer.versionNo}</span>{' '}
        <span className="kb-muted">· {plural(hunks.length, 'change')} in the text</span>
      </h3>
      {older.status !== newer.status && (
        <p>
          Status changed from <b>{older.status}</b> to <b>{newer.status}</b>.
        </p>
      )}
      <FieldChanges before={older} after={newer} />
      <DiffView
        hunks={hunks}
        mode={mobile ? 'inline' : 'split'}
        labels={[`v${older.versionNo}`, `v${newer.versionNo}`]}
      />
    </section>
  );
}

/** Versions to compare on arrival: `?compare=a,b`, or `?version=x` against the one before it. */
function initialSelection(params: URLSearchParams, versions: ArticleVersionSummary[]): string[] {
  const compare = params.get('compare');
  if (compare) return compare.split(',').slice(0, 2);
  const index = versions.findIndex((version) => version.id === params.get('version'));
  if (index === -1) return [];
  return [versions[index + 1]?.id, versions[index]!.id].filter((id) => id !== undefined);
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
  const [selected, setSelected] = useState(() => initialSelection(params, versions));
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
        <ActionAlert
          type="success"
          title={`A new version (v${rollback.data.currentVersion.versionNo}) was created`}
          description="Nothing was deleted; earlier versions are still in the history."
        />
      )}
      {outdated.length > 0 && (
        <ActionAlert
          type="warning"
          title={`${plural(outdated.length, 'pending proposal')} drafted against an older version`}
          description="Open it to regenerate against the latest version."
          action={
            <Button size="small" onClick={() => void navigate(`/review/${outdated[0]!.id}`)}>
              Open proposal
            </Button>
          }
        />
      )}
      <div className={selected.length === 2 ? 'kb-history comparing' : 'kb-history'}>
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
      </div>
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
