import { SearchOutlined, ThunderboltFilled } from '@ant-design/icons';
import {
  ARTICLE_CATEGORIES,
  type ArticleCategory,
  ArticleCategorySchema,
  type ArticleSummary,
  LIMITS,
  type VersionStatus,
} from '@kb/shared';
import { Badge, Button, Input, Pagination, Select, Skeleton, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { useArticles, useStatus } from '../api/queries.ts';
import { EmptyState } from '../components/Brand.tsx';
import { LoadError, Page } from '../components/Page.tsx';
import { CategoryTag } from '../components/Tags.tsx';
import { formatDate, plural } from '../lib/format.ts';
import { useBreakpoint } from '../lib/useBreakpoint.ts';

const SUGGESTIONS = [
  'What’s the monthly automation limit on the Standard plan?',
  'Can I export a Timeline view to PDF?',
  'Does TaskFlow integrate with Salesforce?',
];

function AskHero({ disabled }: { disabled: boolean }) {
  const navigate = useNavigate();
  const ask = (text: string) => {
    const question = text.trim();
    if (question) void navigate('/ask', { state: { question } });
  };
  return (
    <section className="kb-hero">
      <h2>
        <ThunderboltFilled /> Ask Knowledge Brain
      </h2>
      <p>
        Answers come only from the help-center articles, with citations. If it isn’t there, it says
        so.
      </p>
      <Input.Search
        size="large"
        disabled={disabled}
        maxLength={LIMITS.questionMaxChars}
        aria-label="Ask Knowledge Brain"
        placeholder={
          disabled ? 'Add an API key to ask questions' : 'Ask a question about TaskFlow…'
        }
        enterButton="Ask"
        onSearch={ask}
      />
      <div className="kb-chips">
        {SUGGESTIONS.map((question) => (
          <Button
            key={question}
            size="small"
            shape="round"
            disabled={disabled}
            onClick={() => ask(question)}
          >
            {question}
          </Button>
        ))}
      </div>
    </section>
  );
}

function PendingLink({ article }: { article: ArticleSummary }) {
  if (article.pendingProposals === 0) return null;
  return (
    <Link to={`/review?article=${article.id}`} onClick={(event) => event.stopPropagation()}>
      {plural(article.pendingProposals, 'pending proposal')}
    </Link>
  );
}

function StatusCell({ article }: { article: ArticleSummary }) {
  return (
    <div className="kb-status-cell">
      {article.status === 'active' ? (
        <Badge status="success" text="Active" />
      ) : (
        <Badge status="default" text="Archived" />
      )}
      <PendingLink article={article} />
    </div>
  );
}

export function LibraryPage() {
  const breakpoint = useBreakpoint();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const llmConfigured = useStatus().data?.llmConfigured !== false;

  const q = params.get('q') ?? '';
  const category = ArticleCategorySchema.safeParse(params.get('category')).data;
  const status: VersionStatus = params.get('status') === 'archived' ? 'archived' : 'active';
  const page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1);

  /** Changing a filter goes back to the first page. */
  const setFilter = (name: string, value: string | undefined) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(name, value);
        else next.delete(name);
        if (name !== 'page') next.delete('page');
        return next;
      },
      { replace: true },
    );

  // Search runs on Enter. The box follows the URL when it changes from elsewhere (menu, back).
  const [search, setSearch] = useState(q);
  const [shownFor, setShownFor] = useState(q);
  if (q !== shownFor) {
    setShownFor(q);
    setSearch(q);
  }

  const query = useArticles({
    ...(q && { q }),
    ...(category && { category }),
    status,
    page,
    pageSize: LIMITS.defaultPageSize,
  });
  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;

  const columns: ColumnsType<ArticleSummary> = [
    {
      title: 'Title',
      render: (_, article) => (
        <>
          <Link to={`/articles/${article.id}`} className="kb-strong">
            {article.title}
          </Link>
          <div className="kb-id">{article.id}</div>
        </>
      ),
    },
    {
      title: 'Category',
      width: 150,
      render: (_, article) => <CategoryTag category={article.category} />,
    },
    ...(breakpoint === 'desktop'
      ? [
          {
            title: 'Tags',
            width: 230,
            render: (_: unknown, article: ArticleSummary) => (
              <>
                {article.tags.slice(0, 3).map((tag) => (
                  <Tag key={tag} variant="filled">
                    {tag}
                  </Tag>
                ))}
                {article.tags.length > 3 && (
                  <span className="kb-muted">+{article.tags.length - 3}</span>
                )}
              </>
            ),
          },
        ]
      : []),
    { title: 'Updated', width: 130, render: (_, article) => formatDate(article.updatedAt) },
    ...(breakpoint === 'desktop'
      ? [
          {
            title: 'Version',
            width: 90,
            render: (_: unknown, article: ArticleSummary) => (
              <span className="kb-mono">v{article.currentVersion.versionNo}</span>
            ),
          },
        ]
      : []),
    { title: 'Status', width: 170, render: (_, article) => <StatusCell article={article} /> },
  ];

  const pagination = {
    current: page,
    pageSize: LIMITS.defaultPageSize,
    total,
    showSizeChanger: false,
    hideOnSinglePage: true,
    onChange: (next: number) => setFilter('page', String(next)),
  };

  return (
    <Page
      title="Library"
      documentTitle="Library"
      subtitle={query.data && `${plural(total, 'article')} · TaskFlow help center`}
    >
      <AskHero disabled={!llmConfigured} />
      <div className="kb-filters">
        <Input
          allowClear
          className="kb-search"
          prefix={<SearchOutlined />}
          placeholder="Search articles, then press Enter"
          aria-label="Search articles"
          maxLength={LIMITS.searchQueryMaxChars}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            if (!event.target.value) setFilter('q', undefined);
          }}
          onPressEnter={() => setFilter('q', search.trim())}
        />
        <Select<ArticleCategory | 'all'>
          aria-label="Category"
          value={category ?? 'all'}
          onChange={(value) => setFilter('category', value === 'all' ? undefined : value)}
          options={[
            { value: 'all', label: 'Category: All' },
            ...ARTICLE_CATEGORIES.map((value) => ({ value, label: value })),
          ]}
          popupMatchSelectWidth={false}
        />
        <Select<VersionStatus>
          aria-label="Status"
          value={status}
          onChange={(value) => setFilter('status', value === 'archived' ? value : undefined)}
          options={[
            { value: 'active', label: 'Status: Active' },
            { value: 'archived', label: 'Status: Archived' },
          ]}
          popupMatchSelectWidth={false}
        />
      </div>

      {query.isError && !query.data ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      ) : query.isPending ? (
        <div className="kb-card pad">
          <Skeleton active paragraph={{ rows: 7 }} />
        </div>
      ) : items.length === 0 ? (
        <div className="kb-card">
          <EmptyState
            icon={<SearchOutlined />}
            title={
              q
                ? `No articles match “${q}”`
                : `No ${status === 'archived' ? 'archived ' : ''}articles`
            }
            action={
              q && (
                <Button
                  type="primary"
                  disabled={!llmConfigured}
                  onClick={() => void navigate('/ask', { state: { question: q } })}
                >
                  Ask Knowledge Brain instead
                </Button>
              )
            }
          >
            {q &&
              'Try fewer words or clear the filters. If you’re after an answer rather than an article, ask Knowledge Brain.'}
          </EmptyState>
        </div>
      ) : breakpoint === 'mobile' ? (
        <>
          <div className="kb-card">
            {items.map((article) => (
              <div key={article.id} className="kb-list-row">
                <Link to={`/articles/${article.id}`} className="kb-strong">
                  {article.title}
                </Link>
                <div className="kb-meta">
                  <CategoryTag category={article.category} />
                  <span className="kb-id">
                    {article.id} · v{article.currentVersion.versionNo}
                  </span>
                  <PendingLink article={article} />
                </div>
                <div className="kb-muted">Updated {formatDate(article.updatedAt)}</div>
              </div>
            ))}
          </div>
          <Pagination {...pagination} className="kb-pagination" size="small" />
        </>
      ) : (
        <div className="kb-card clip">
          <Table
            rowKey="id"
            columns={columns}
            dataSource={items}
            pagination={pagination}
            onRow={(article) => ({
              onClick: () => void navigate(`/articles/${article.id}`),
              className: 'kb-clickable',
            })}
          />
        </div>
      )}
    </Page>
  );
}
