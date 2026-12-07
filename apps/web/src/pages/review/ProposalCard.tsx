import { BulbFilled, ClockCircleOutlined, EditOutlined, WarningOutlined } from '@ant-design/icons';
import type { Proposal } from '@kb/shared';
import { Tag } from 'antd';

import { StatusTag, TypeTag } from '../../components/Tags.tsx';
import { plural, timeAgo } from '../../lib/format.ts';

function editSummary({ type, edits }: Proposal): string {
  if (type === 'create') return 'New article';
  if (type === 'archive') return 'Archive';
  return plural(edits.length, 'edit');
}

interface ProposalCardProps {
  proposal: Proposal;
  onOpen: () => void;
}

export function ProposalCard({ proposal, onOpen }: ProposalCardProps) {
  const { type, status, isOutdated, article, proposed, rationale, appliedLessons } = proposal;

  return (
    <button
      type="button"
      className={status === 'superseded' ? 'kb-card kb-proposal superseded' : 'kb-card kb-proposal'}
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
