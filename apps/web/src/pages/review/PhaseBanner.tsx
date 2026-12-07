import {
  ArrowRightOutlined,
  EditOutlined,
  LinkOutlined,
  MinusCircleFilled,
} from '@ant-design/icons';
import type { ArticleDetail, ProductChange, Proposal } from '@kb/shared';
import { Alert, Skeleton } from 'antd';
import { Link } from 'react-router';

import { DiffView } from '../../components/DiffView.tsx';
import { FieldChanges } from '../../components/FieldChanges.tsx';
import { lineHunks } from '../../lib/diff.ts';
import { changeCode, formatDateTime } from '../../lib/format.ts';
import type { ReviewPhase } from './proposalState.ts';

interface PhaseBannerProps {
  proposal: Proposal;
  phase: ReviewPhase;
  /** The article as it is now (loaded for outdated proposals). */
  article: ArticleDetail | undefined;
  correction: ProductChange | undefined;
}

function Outdated({ proposal, article }: PhaseBannerProps) {
  return (
    <Alert
      showIcon
      type="warning"
      title="This article changed after the proposal was drafted"
      description={
        <>
          <p>
            {article
              ? `${article.author} saved v${article.currentVersion.versionNo} on ${formatDateTime(article.updatedAt)}${article.note ? ` · ${article.note}` : ''}.`
              : 'A newer version was saved.'}{' '}
            This proposal can no longer be accepted. Reject it, then edit the article manually if it
            still needs this change.
          </p>
          {!article && <Skeleton active paragraph={{ rows: 2 }} />}
          {article && proposal.base && (
            <>
              <FieldChanges before={proposal.base} after={article} />
              <DiffView mode="inline" hunks={lineHunks(proposal.base.bodyMd, article.bodyMd)} />
            </>
          )}
        </>
      }
      action={
        proposal.article && (
          <Link to={`/articles/${proposal.article.id}/edit`}>
            <EditOutlined /> Edit the article
          </Link>
        )
      }
    />
  );
}

function Superseded({ correction }: PhaseBannerProps) {
  const next = correction && {
    to: `/review?change=${correction.id}`,
    label: 'View new proposals',
  };
  return (
    <Alert
      showIcon
      type="info"
      className="kb-muted-alert"
      icon={<MinusCircleFilled />}
      title={correction ? `Superseded by ${changeCode(correction)} (a correction)` : 'Superseded'}
      description={
        correction?.title ?? 'This proposal is no longer up to date, so its actions are disabled.'
      }
      action={
        next && (
          <Link to={next.to}>
            {next.label} <ArrowRightOutlined />
          </Link>
        )
      }
    />
  );
}

/** The history page, comparing the new version with the one it was drafted against. */
function historyHref(articleId: string, baseId: string | undefined, resultId: string): string {
  const compare = baseId ? `?compare=${baseId},${resultId}` : '';
  return `/articles/${articleId}/history${compare}`;
}

function Resolved({ proposal }: { proposal: Proposal }) {
  const accepted = proposal.status === 'accepted';
  const { reviewer, reviewedAt, reviewReason, article, resultingVersionId } = proposal;
  return (
    <Alert
      type={accepted ? 'success' : 'error'}
      title={
        <b>
          {accepted ? (proposal.reviewerEdited ? 'Edited and accepted' : 'Accepted') : 'Rejected'}{' '}
          by {reviewer ?? 'unknown'}
          {reviewedAt && ` · ${formatDateTime(reviewedAt)}`}
        </b>
      }
      description={
        <>
          {reviewReason && <div>Reason: “{reviewReason}”</div>}
          {accepted && article && resultingVersionId && (
            <div className="kb-meta">
              <Link to={`/articles/${article.id}`}>
                <LinkOutlined /> View the live article
              </Link>
              <Link to={historyHref(article.id, proposal.baseVersion?.id, resultingVersionId)}>
                See what this version changed
              </Link>
            </div>
          )}
          {(reviewReason || proposal.reviewerEdited) && (
            <div className="kb-muted">Used as feedback to improve future proposals.</div>
          )}
        </>
      }
    />
  );
}

/** The banner on top of the drawer for every state other than a plain pending proposal. */
export function PhaseBanner(props: PhaseBannerProps) {
  switch (props.phase) {
    case 'pending':
      return null;
    case 'outdated':
      return <Outdated {...props} />;
    case 'superseded':
      return <Superseded {...props} />;
    case 'accepted':
    case 'rejected':
      return <Resolved proposal={props.proposal} />;
  }
}
