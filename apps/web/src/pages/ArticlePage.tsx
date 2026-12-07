import {
  EditOutlined,
  HistoryOutlined,
  InboxOutlined,
  InfoCircleFilled,
  LinkOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import type { ArticleDetail } from '@kb/shared';
import { App, Breadcrumb, Button, Descriptions, Skeleton, Space, Tag } from 'antd';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';

import { useArchiveArticle, useArticle, useRollbackArticle, useVersions } from '../api/queries.ts';
import { ActionAlert } from '../components/ActionAlert.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { LoadError, Page } from '../components/Page.tsx';
import { CategoryTag, VersionSourceTag } from '../components/Tags.tsx';
import { formatDate, plural } from '../lib/format.ts';
import { useReviewer } from '../lib/preferences.tsx';
import { normalizeQuote } from '../lib/rehype.ts';
import { useBreakpoint } from '../lib/useBreakpoint.ts';

/** Shown when the page was opened from a citation of a version that is no longer current (D7). */
function CitationNotice({ article, quote, cited }: CitationProps) {
  const stillThere = normalizeQuote(article.bodyMd).includes(normalizeQuote(quote));
  return (
    <ActionAlert
      type="info"
      icon={<InfoCircleFilled />}
      title="This article was updated after the answer that cited it"
      description={
        stillThere ? (
          'The cited sentence is still in the current version and is highlighted below.'
        ) : (
          <>
            The cited sentence is no longer in the current version. It said:{' '}
            <q>{quote.replace(/\*\*/g, '')}</q>
          </>
        )
      }
      action={
        <Link to={`/articles/${article.id}/history?compare=${cited},${article.currentVersion.id}`}>
          Compare versions
        </Link>
      }
    />
  );
}

interface CitationProps {
  article: ArticleDetail;
  quote: string;
  cited: string;
}

/** Restore = roll back to the newest version that was still active. */
function ArchivedBanner({ article }: { article: ArticleDetail }) {
  const author = useReviewer();
  const { message, modal } = App.useApp();
  const versions = useVersions(article.id);
  const rollback = useRollbackArticle(article.id);
  const lastActive = versions.data?.items.find((version) => version.status === 'active');

  const restore = () => {
    if (!lastActive) return;
    void modal.confirm({
      title: `Restore version ${lastActive.versionNo}?`,
      content: 'This creates a new version with this content. History is kept.',
      okText: 'Restore',
      onOk: () =>
        rollback
          .mutateAsync({
            baseVersionId: article.currentVersion.id,
            toVersionId: lastActive.id,
            author,
          })
          .then(
            () => void message.success('Article restored'),
            (error: Error) => void message.error(error.message),
          ),
    });
  };

  return (
    <ActionAlert
      type="warning"
      icon={<InboxOutlined />}
      title="This article is archived"
      description={`Archived on ${formatDate(article.updatedAt)} by ${article.author}. It no longer appears in answers.`}
      action={
        <Button size="small" icon={<UndoOutlined />} disabled={!lastActive} onClick={restore}>
          Restore via rollback
        </Button>
      }
    />
  );
}

function Actions({ article }: { article: ArticleDetail }) {
  const author = useReviewer();
  const navigate = useNavigate();
  const { message, modal } = App.useApp();
  const archive = useArchiveArticle(article.id);
  const archived = article.status === 'archived';

  const confirmArchive = () =>
    void modal.confirm({
      title: 'Archive this article?',
      content: `“${article.title}” will be hidden from the Library and won’t be used in answers. You can restore it any time from its history.`,
      okText: 'Archive',
      okButtonProps: { danger: true },
      onOk: () =>
        archive.mutateAsync({ baseVersionId: article.currentVersion.id, author }).then(
          () => void message.success('Article archived'),
          (error: Error) => void message.error(error.message),
        ),
    });

  return (
    <Space wrap>
      <Button
        icon={<EditOutlined />}
        disabled={archived}
        onClick={() => void navigate(`/articles/${article.id}/edit`)}
      >
        Edit
      </Button>
      <Button
        icon={<HistoryOutlined />}
        onClick={() => void navigate(`/articles/${article.id}/history`)}
      >
        History
      </Button>
      {!archived && (
        <Button danger icon={<InboxOutlined />} onClick={confirmArchive}>
          Archive
        </Button>
      )}
    </Space>
  );
}

export function ArticlePage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const quote = params.get('quote');
  const cited = params.get('version');
  const breakpoint = useBreakpoint();
  const query = useArticle(id);
  const article = query.data;

  if (!article) {
    return (
      <Page title="Article" documentTitle={id} narrow>
        {query.isError ? (
          <LoadError error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <Skeleton active paragraph={{ rows: 10 }} />
        )}
      </Page>
    );
  }

  return (
    <Page
      title={article.title}
      documentTitle={article.title}
      narrow
      extra={<Actions article={article} />}
      breadcrumb={
        <Breadcrumb
          className="kb-breadcrumb"
          items={[
            { title: <Link to="/">Library</Link> },
            {
              title: (
                <Link to={`/?category=${encodeURIComponent(article.category)}`}>
                  {article.category}
                </Link>
              ),
            },
            { title: <span className="kb-id">{article.id}</span> },
          ]}
        />
      }
    >
      {quote && cited && cited !== article.currentVersion.id && (
        <CitationNotice article={article} quote={quote} cited={cited} />
      )}
      {article.status === 'archived' && <ArchivedBanner article={article} />}
      {article.pendingProposals > 0 && (
        <ActionAlert
          type="info"
          title={`${plural(article.pendingProposals, 'pending proposal')} for this article`}
          action={
            <Button size="small" onClick={() => void navigate(`/review?article=${article.id}`)}>
              Review
            </Button>
          }
        />
      )}
      <div className="kb-card pad">
        <Descriptions
          size="small"
          column={breakpoint === 'mobile' ? 1 : breakpoint === 'tablet' ? 2 : 3}
          items={[
            {
              key: 'category',
              label: 'Category',
              children: <CategoryTag category={article.category} />,
            },
            {
              key: 'version',
              label: 'Version',
              children: <span className="kb-mono">v{article.currentVersion.versionNo}</span>,
            },
            { key: 'updated', label: 'Updated', children: formatDate(article.updatedAt) },
            {
              key: 'author',
              label: 'Last author',
              children: (
                <span className="kb-meta">
                  {article.author} <VersionSourceTag source={article.source} />
                </span>
              ),
            },
            {
              key: 'tags',
              label: 'Tags',
              children: article.tags.map((tag) => (
                <Tag key={tag} variant="filled">
                  {tag}
                </Tag>
              )),
            },
            {
              key: 'url',
              label: 'Help center',
              children: article.url ? (
                <a
                  href={article.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="kb-break"
                >
                  <LinkOutlined /> {article.url.replace(/^https?:\/\//, '')}
                </a>
              ) : (
                <span className="kb-muted">Created in Knowledge Brain</span>
              ),
            },
          ]}
        />
      </div>
      <div className={article.status === 'archived' ? 'kb-card body dimmed' : 'kb-card body'}>
        <Markdown quote={quote ?? undefined}>{article.bodyMd}</Markdown>
      </div>
    </Page>
  );
}
