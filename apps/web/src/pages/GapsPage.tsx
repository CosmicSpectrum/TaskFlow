import { FlagOutlined } from '@ant-design/icons';
import type { GapListItem } from '@kb/shared';
import { Badge, Skeleton, Table, Tag } from 'antd';

import { useGaps } from '../api/queries.ts';
import { EmptyState } from '../components/Brand.tsx';
import { LoadError, Page } from '../components/Page.tsx';
import { GapReasonTag } from '../components/Tags.tsx';
import { timeAgo } from '../lib/format.ts';
import { useBreakpoint } from '../lib/useBreakpoint.ts';

function Question({ gap }: { gap: GapListItem }) {
  return (
    <>
      <div className="kb-strong">{gap.question}</div>
      {gap.missingPart && <div className="kb-muted">Missing: {gap.missingPart}</div>}
    </>
  );
}

const rowKey = (gap: GapListItem) => `${gap.question}|${gap.reason}|${gap.missingPart ?? ''}`;

export function GapsPage() {
  const mobile = useBreakpoint() === 'mobile';
  const query = useGaps();
  const items = query.data?.items ?? [];

  return (
    <Page
      title="Knowledge gaps"
      documentTitle="Knowledge gaps"
      narrow
      subtitle={
        items.length > 0 && 'Questions the knowledge base couldn’t fully answer, latest first.'
      }
    >
      {query.isError && !query.data ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      ) : query.isPending ? (
        <div className="kb-card pad">
          <Skeleton active paragraph={{ rows: 5 }} />
        </div>
      ) : items.length === 0 ? (
        <div className="kb-card">
          <EmptyState icon={<FlagOutlined />} title="No gaps yet">
            Every question so far was answered from the articles. Declined questions will be
            collected here so you can see what’s missing.
          </EmptyState>
        </div>
      ) : mobile ? (
        <div className="kb-card">
          {items.map((gap) => (
            <div key={rowKey(gap)} className="kb-list-row">
              <Question gap={gap} />
              <div className="kb-meta">
                <GapReasonTag reason={gap.reason} />
                <Tag variant="filled">Asked {gap.timesAsked}×</Tag>
                <span className="kb-muted">{timeAgo(gap.lastAskedAt)}</span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="kb-card clip">
          <Table
            rowKey={rowKey}
            pagination={false}
            dataSource={items}
            columns={[
              { title: 'Question', render: (_, gap) => <Question gap={gap} /> },
              {
                title: 'Times asked',
                width: 120,
                render: (_, gap) => (
                  <Badge count={gap.timesAsked} color="var(--ant-color-primary)" />
                ),
              },
              { title: 'Last asked', width: 130, render: (_, gap) => timeAgo(gap.lastAskedAt) },
              {
                title: 'Reason',
                width: 150,
                render: (_, gap) => <GapReasonTag reason={gap.reason} />,
              },
            ]}
          />
        </div>
      )}
    </Page>
  );
}
