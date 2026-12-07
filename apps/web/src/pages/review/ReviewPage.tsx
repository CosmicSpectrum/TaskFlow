import { InboxOutlined } from '@ant-design/icons';
import {
  PROPOSAL_STATUSES,
  PROPOSAL_TYPES,
  type ProposalType,
  ProposalTypeSchema,
} from '@kb/shared';
import { Button, Select, Skeleton } from 'antd';
import { useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';

import { useChanges, useProposals } from '../../api/queries.ts';
import { EmptyState } from '../../components/Brand.tsx';
import { LoadError, Page } from '../../components/Page.tsx';
import { ChangeSourceTag, ChangeTypeTag } from '../../components/Tags.tsx';
import { changeCode, changeLabel, formatDate, plural } from '../../lib/format.ts';
import { useBreakpoint } from '../../lib/useBreakpoint.ts';
import { useHotkeys } from '../../lib/useHotkeys.ts';
import { ProposalCard } from './ProposalCard.tsx';
import { ProposalDrawer } from './ProposalDrawer.tsx';
import {
  type QueueFilters,
  type StatusFilter,
  filterProposals,
  groupByChange,
  moveSelection,
  navigableIds,
} from './proposalState.ts';

const STATUS_FILTERS: StatusFilter[] = ['review', 'all', ...PROPOSAL_STATUSES];
const capital = (word: string) => word[0]!.toUpperCase() + word.slice(1);

/** Filters live in the URL, so other pages can link to a filtered queue. */
function readFilters(params: URLSearchParams): QueueFilters {
  const status = params.get('status') as StatusFilter | null;
  return {
    status: status && STATUS_FILTERS.includes(status) ? status : 'review',
    type: ProposalTypeSchema.safeParse(params.get('type')).data ?? null,
    changeId: params.get('change'),
    articleId: params.get('article'),
  };
}

export function ReviewPage() {
  const { proposalId } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const mobile = useBreakpoint() === 'mobile';
  const filters = readFilters(params);
  const proposals = useProposals('all');
  const changes = useChanges().data?.items ?? [];
  const [chosen, setChosen] = useState<string | null>(null);

  const all = proposals.data?.items ?? [];
  const groups = groupByChange(filterProposals(all, filters), changes);
  const ids = navigableIds(groups);
  const selected = chosen && ids.includes(chosen) ? chosen : (ids[0] ?? null);
  const waiting = all.filter((p) => p.status === 'pending').length;
  const state = location.state as { reject?: boolean; notice?: string } | null;

  const open = (id: string, extra?: { reject: boolean }) => {
    setChosen(id);
    void navigate({ pathname: `/review/${id}`, search: params.toString() }, { state: extra });
  };
  const close = () => {
    if (proposalId) setChosen(proposalId);
    void navigate({ pathname: '/review', search: params.toString() });
  };

  // A and R only open the proposal from the queue: nothing is accepted without its diff on screen.
  useHotkeys(
    {
      j: () => setChosen(moveSelection(ids, selected, 1)),
      k: () => setChosen(moveSelection(ids, selected, -1)),
      enter: () => selected && open(selected),
      a: () => selected && open(selected),
      r: () => selected && open(selected, { reject: true }),
    },
    !proposalId,
  );

  const setFilter = (name: string, value: string | null) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );

  const changeOptions = [...new Map(all.map((p) => [p.change.id, p.change])).values()];
  const filtered = filters.type !== null || filters.changeId !== null || filters.articleId !== null;

  return (
    <Page
      title="Review queue"
      documentTitle="Review queue"
      subtitle={
        waiting > 0 &&
        `${plural(waiting, 'proposal')} waiting · grouped by the product change that triggered them`
      }
      extra={
        !mobile && (
          <span className="kb-muted">
            <kbd>J</kbd> <kbd>K</kbd> move &nbsp; <kbd>↵</kbd> open &nbsp; <kbd>A</kbd> accept{' '}
            <kbd>R</kbd> reject (in a proposal)
          </span>
        )
      }
    >
      <div className="kb-filters">
        <Select<StatusFilter>
          aria-label="Status"
          value={filters.status}
          popupMatchSelectWidth={false}
          onChange={(value) => setFilter('status', value === 'review' ? null : value)}
          options={STATUS_FILTERS.map((value) => ({
            value,
            label: `Status: ${value === 'review' ? 'Needs review' : capital(value)}`,
          }))}
        />
        <Select<ProposalType | 'all'>
          aria-label="Type"
          value={filters.type ?? 'all'}
          popupMatchSelectWidth={false}
          onChange={(value) => setFilter('type', value === 'all' ? null : value)}
          options={['all' as const, ...PROPOSAL_TYPES].map((value) => ({
            value,
            label: `Type: ${capital(value)}`,
          }))}
        />
        <Select<string>
          aria-label="Change"
          className="kb-change-filter"
          value={filters.changeId ?? 'all'}
          popupMatchSelectWidth={false}
          onChange={(value) => setFilter('change', value === 'all' ? null : value)}
          options={[
            { value: 'all', label: 'Change: All' },
            ...changeOptions.map((change) => ({ value: change.id, label: changeLabel(change) })),
          ]}
        />
        {filters.articleId && (
          <Button onClick={() => setFilter('article', null)}>Article {filters.articleId} ✕</Button>
        )}
      </div>

      {proposals.isError && !proposals.data ? (
        <LoadError error={proposals.error} onRetry={() => void proposals.refetch()} />
      ) : proposals.isPending ? (
        [0, 1, 2].map((i) => (
          <div key={i} className="kb-card pad kb-change">
            <Skeleton active paragraph={{ rows: 1 }} />
          </div>
        ))
      ) : groups.length === 0 ? (
        filtered || filters.status !== 'review' ? (
          <EmptyState
            icon={<InboxOutlined />}
            title="No proposals match these filters"
            action={<Button onClick={() => setParams({})}>Clear filters</Button>}
          />
        ) : (
          <EmptyState
            icon={<InboxOutlined />}
            title="All caught up"
            action={
              <Button onClick={() => void navigate('/changes')}>Describe a product change</Button>
            }
          >
            No proposals are waiting. When a product change arrives, Knowledge Brain drafts the
            article edits and they’ll show up here.
          </EmptyState>
        )
      ) : (
        groups.map(({ ref, change, proposals: items }) => (
          <section key={ref.id}>
            <div className="kb-group-head">
              <h2>
                <span className="kb-id">{changeCode(ref)}</span>
                {ref.title && ` · ${ref.title}`}
              </h2>
              {change?.changeType && <ChangeTypeTag type={change.changeType} />}
              {change && <ChangeSourceTag source={change.source} />}
              {change && (
                <span className="kb-muted">Published {formatDate(change.publishedAt)}</span>
              )}
            </div>
            {items.map((proposal) => (
              <ProposalCard
                key={proposal.id}
                proposal={proposal}
                selected={proposal.id === selected}
                onOpen={() => open(proposal.id)}
              />
            ))}
          </section>
        ))
      )}

      {proposalId && (
        <ProposalDrawer
          id={proposalId}
          onClose={close}
          startRejecting={state?.reject ?? false}
          notice={state?.notice ?? null}
        />
      )}
    </Page>
  );
}
