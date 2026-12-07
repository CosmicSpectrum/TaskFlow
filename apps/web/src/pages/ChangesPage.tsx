import {
  ArrowRightOutlined,
  LinkOutlined,
  LoadingOutlined,
  SendOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { LIMITS, type ProductChange } from '@kb/shared';
import { Alert, Button, Input, Skeleton, Tag, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { useChanges, useCreateChange, useStatus } from '../api/queries.ts';
import { EmptyState } from '../components/Brand.tsx';
import { LoadError, Page } from '../components/Page.tsx';
import { ChangeSourceTag, ChangeStatusTag, ChangeTypeTag } from '../components/Tags.tsx';
import { changeCode, formatDate, plural, timeAgo } from '../lib/format.ts';
import { useReviewer } from '../lib/preferences.tsx';

function DescribeChange({ llmConfigured }: { llmConfigured: boolean }) {
  const author = useReviewer();
  const create = useCreateChange();
  const [text, setText] = useState('');

  const submit = () => {
    create.mutate({ text: text.trim(), author }, { onSuccess: () => setText('') });
  };

  return (
    <div className="kb-card pad kb-describe">
      <label htmlFor="change-text" className="kb-strong">
        Describe a product change
      </label>
      <Input.TextArea
        id="change-text"
        autoSize={{ minRows: 2, maxRows: 8 }}
        maxLength={LIMITS.changeTextMaxChars}
        placeholder="e.g. Guests can now comment on boards on the Pro plan."
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {create.isError && <Alert type="error" showIcon title={create.error.message} />}
      <div className="kb-between">
        <span className="kb-muted">
          {llmConfigured
            ? 'Knowledge Brain finds the affected articles and drafts edits for review.'
            : 'Saved now; proposals are drafted once an API key is added.'}
        </span>
        <Button
          type="primary"
          icon={<SendOutlined />}
          loading={create.isPending}
          disabled={!text.trim()}
          onClick={submit}
        >
          Submit change
        </Button>
      </div>
    </div>
  );
}

function proposalTotal({ proposalCounts: c }: ProductChange): number {
  return c.pending + c.accepted + c.rejected + c.superseded;
}

function ChangeCard({
  change,
  arrived,
  focused,
}: {
  change: ProductChange;
  arrived: boolean;
  focused: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'center' });
  }, [focused]);
  const count = proposalTotal(change);

  return (
    <article
      ref={ref}
      className={['kb-card pad kb-change', arrived && 'arrived', focused && 'selected']
        .filter(Boolean)
        .join(' ')}
    >
      <div className="kb-between">
        <div className="kb-meta">
          <span className="kb-id kb-strong">{changeCode(change)}</span>
          {change.changeType && <ChangeTypeTag type={change.changeType} />}
          <ChangeSourceTag source={change.source} />
          {change.plansAffected.map((plan) => (
            <Tag key={plan} variant="filled">
              {plan}
            </Tag>
          ))}
        </div>
        <div className="kb-meta">
          <span className="kb-muted">
            {formatDate(change.publishedAt)} · {timeAgo(change.publishedAt)}
          </span>
          <ChangeStatusTag status={change.status} count={count} />
        </div>
      </div>
      {change.title && <h3>{change.title}</h3>}
      <Typography.Paragraph
        type={change.title ? 'secondary' : undefined}
        ellipsis={{ rows: 2, expandable: true }}
      >
        {change.description}
      </Typography.Paragraph>
      {change.author && <div className="kb-muted">Submitted by {change.author}</div>}

      {change.status === 'processing' && (
        <div className="kb-working">
          <div className="kb-shimmer" />
          <LoadingOutlined /> Finding affected articles and drafting edits…
        </div>
      )}
      {change.status === 'waiting_for_ai' && (
        <div className="kb-muted">
          Waiting for AI. Add an API key to start generating proposals.
        </div>
      )}
      {change.error && (
        <Alert
          type={change.status === 'failed' ? 'error' : 'warning'}
          showIcon
          title={change.error}
        />
      )}
      <div className="kb-meta">
        {count > 0 && (
          <Link to={`/review?change=${change.id}&status=all`}>
            {plural(count, 'proposal')} <ArrowRightOutlined />
          </Link>
        )}
        {change.supersedes && (
          <Link to={`/changes?change=${change.supersedes.id}`}>
            <LinkOutlined /> Corrects {changeCode(change.supersedes)}
          </Link>
        )}
      </div>
    </article>
  );
}

export function ChangesPage() {
  const query = useChanges();
  const llmConfigured = useStatus().data?.llmConfigured !== false;
  const [params] = useSearchParams();
  const focused = params.get('change');
  const items = query.data?.items ?? [];

  // Everything in the first response was already there; later ids slide in with a highlight.
  const [baseline, setBaseline] = useState<ReadonlySet<string> | null>(null);
  if (query.data && !baseline) setBaseline(new Set(query.data.items.map((item) => item.id)));

  return (
    <Page
      title="Changes"
      documentTitle="Changes"
      narrow
      subtitle="Product changes arrive here from the release-notes feed, or describe one yourself."
    >
      <DescribeChange llmConfigured={llmConfigured} />
      {query.isError && !query.data ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      ) : query.isPending ? (
        [0, 1, 2].map((i) => (
          <div key={i} className="kb-card pad kb-change">
            <Skeleton active paragraph={{ rows: 2 }} />
          </div>
        ))
      ) : items.length === 0 ? (
        <EmptyState icon={<SwapOutlined />} title="No product changes yet">
          Release notes from the feed will appear here as they’re published. You can also describe a
          change above to try it out.
        </EmptyState>
      ) : (
        <div aria-live="polite">
          {items.map((change) => (
            <ChangeCard
              key={change.id}
              change={change}
              arrived={baseline !== null && !baseline.has(change.id)}
              focused={focused === change.id}
            />
          ))}
        </div>
      )}
    </Page>
  );
}
