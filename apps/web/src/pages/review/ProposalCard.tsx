import { BulbFilled, ClockCircleOutlined, EditOutlined, WarningOutlined } from '@ant-design/icons';
import type { Proposal } from '@kb/shared';
import { Tag } from 'antd';
import { useEffect, useRef } from 'react';

import { StatusTag, TypeTag } from '../../components/Tags.tsx';
import { plural, timeAgo } from '../../lib/format.ts';

function editSummary({ type, edits }: Proposal): string {
  if (type === 'create') return 'New article';
  if (type === 'archive') return 'Archive';
  return plural(edits.length, 'edit');
}

interface ProposalCardProps {
  proposal: Proposal;
  selected: boolean;
  onOpen: () => void;
}

export function ProposalCard({ proposal, selected, onOpen }: ProposalCardProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const { type, status, isOutdated, article, proposed, rationale, appliedLessons } = proposal;

  useEffect(() => {
    if (!selected) return;
    ref.current?.scrollIntoView({ block: 'nearest' });
    // If a card has focus, move it with J/K so Enter opens the highlighted one.
    if (document.activeElement?.classList.contains('kb-proposal')) ref.current?.focus();
  }, [selected]);

  return (
    <button
      ref={ref}
      type="button"
      aria-current={selected || undefined}
      className={[
        'kb-card kb-proposal',
        selected && 'selected',
        status === 'superseded' && 'superseded',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={onOpen}
    >
      <span className="type">
        <TypeTag type={type} />
      </span>
      <span className="main">
        <span className="title">
          <span className="kb-id">{article?.id ?? 'new'}</span> ·{' '}
          {article?.title ?? proposed?.title}
        </span>
        <span className="rationale">{rationale}</span>
        <span className="kb-meta kb-muted">
          <span>
            <EditOutlined /> {editSummary(proposal)}
          </span>
          {appliedLessons.length > 0 && (
            <Tag color="cyan" variant="filled" icon={<BulbFilled />}>
              Applied {plural(appliedLessons.length, 'lesson')}
            </Tag>
          )}
          {proposal.warnings.length > 0 && (
            <Tag color="warning" variant="filled" icon={<WarningOutlined />}>
              Lesson warning
            </Tag>
          )}
          {isOutdated && <StatusTag status="outdated" />}
          {status !== 'pending' && <StatusTag status={status} />}
          <span>
            <ClockCircleOutlined /> {timeAgo(proposal.createdAt)}
          </span>
        </span>
      </span>
    </button>
  );
}
