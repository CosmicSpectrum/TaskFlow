import { CheckOutlined, CloseOutlined, EditOutlined } from '@ant-design/icons';
import { LIMITS, type Proposal, type ProposedContent } from '@kb/shared';
import { Alert, App, Button, Drawer, Input, Modal, Skeleton, Tag } from 'antd';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import {
  useAcceptProposal,
  useArticle,
  useChanges,
  useProposal,
  useProposals,
  useRejectProposal,
  useStatus,
} from '../../api/queries.ts';
import { contentProblem } from '../../components/ContentFields.tsx';
import { LoadError } from '../../components/Page.tsx';
import { StatusTag, TypeTag } from '../../components/Tags.tsx';
import { changeLabel } from '../../lib/format.ts';
import { useReviewer } from '../../lib/preferences.tsx';
import { useCopyText } from '../../lib/useCopyText.ts';
import { EditAndAccept } from './EditAndAccept.tsx';
import { PhaseBanner } from './PhaseBanner.tsx';
import { ProposalContent } from './ProposalContent.tsx';
import {
  findCorrection,
  findReplacement,
  reviewActions,
  reviewPhase,
  sameContent,
} from './proposalState.ts';
import { useRegenerationStore } from './regeneration.tsx';
import { useRegeneration } from './useRegeneration.ts';

const WIDTH = 'min(920px, 100%)';

function titleOf({ type, article, proposed }: Proposal): string {
  const verb = { create: 'Create', update: 'Update', archive: 'Archive' }[type];
  return `${verb} “${article?.title ?? proposed?.title ?? 'article'}”`;
}

function Header({ proposal }: { proposal: Proposal }) {
  const { type, status, isOutdated, article, change } = proposal;
  return (
    <div className="kb-drawer-title">
      <div className="kb-meta">
        <TypeTag type={type} />
        <StatusTag status={status} />
        {isOutdated && <StatusTag status="outdated" />}
      </div>
      <h2>{titleOf(proposal)}</h2>
      <div className="kb-muted">
        {article ? (
          <Link to={`/articles/${article.id}`} className="kb-id">
            {article.id}
          </Link>
        ) : (
          'new article'
        )}
        {' · Triggered by '}
        <Link to={`/changes?change=${change.id}`}>{changeLabel(change)}</Link>
      </div>
    </div>
  );
}

interface DrawerContentProps {
  proposal: Proposal;
  onClose: () => void;
  notice: string | null;
}

/** Everything that depends on one loaded proposal; remounted when another one is opened. */
function ProposalDrawerContent({ proposal, onClose, notice }: DrawerContentProps) {
  const reviewer = useReviewer();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const llmConfigured = useStatus().data?.llmConfigured !== false;
  const changes = useChanges().data?.items ?? [];
  const all = useProposals('all').data?.items ?? [];
  const article = useArticle(proposal.isOutdated ? proposal.article?.id : undefined);
  const accept = useAcceptProposal(proposal.id);
  const reject = useRejectProposal(proposal.id);
  const regeneration = useRegeneration(
    proposal,
    changes.find((change) => change.id === proposal.change.id),
    (replacement) =>
      void navigate(`/review/${replacement.id}`, {
        replace: true,
        state: { notice: 'Regenerated against the latest version.' },
      }),
  );

  const phase = reviewPhase(proposal, regeneration.running);
  const actions = reviewActions(proposal.type, phase, llmConfigured);
  const [edited, setEdited] = useState<ProposedContent | null>(null);
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  // Edit mode closes by itself if the proposal stops being acceptable while open.
  const editing = edited !== null && actions.editAndAccept;
  const busy = accept.isPending || reject.isPending;
  const failure = accept.error ?? reject.error;
  const copy = useCopyText();
  // Their text can't be published as it stands (409, or the proposal moved on): keep it reachable.
  const unpublished =
    edited !== null &&
    proposal.proposed !== null &&
    !sameContent(edited, proposal.proposed) &&
    !accept.isPending &&
    !accept.isSuccess &&
    (!actions.editAndAccept || accept.error?.status === 409);

  const publish = (content?: ProposedContent) => {
    // Unchanged text is a plain accept, so it doesn't count as feedback.
    const changed = content && proposal.proposed && !sameContent(content, proposal.proposed);
    accept.mutate(
      { reviewer, ...(changed && { edited: content, reason: note }) },
      {
        onSuccess: () => {
          setEdited(null);
          void message.success('Accepted. The knowledge base is updated.');
        },
      },
    );
  };

  const confirmReject = () =>
    reject.mutate(
      { reviewer, reason },
      {
        onSuccess: () => {
          setRejecting(false);
          void message.success('Proposal rejected');
        },
        onError: () => setRejecting(false),
      },
    );

  const footer =
    phase === 'accepted' || phase === 'rejected' ? null : editing ? (
      <div className="kb-drawer-actions">
        <Input
          className="kb-grow"
          aria-label="Why did you change it?"
          placeholder="Why did you change it? (optional)"
          maxLength={LIMITS.reasonMaxChars}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <Button onClick={() => setEdited(null)}>Cancel editing</Button>
        <Button
          type="primary"
          icon={<CheckOutlined />}
          loading={accept.isPending}
          disabled={contentProblem(edited) !== null}
          onClick={() => publish(edited)}
        >
          Accept edited version
        </Button>
      </div>
    ) : (
      <div className="kb-drawer-actions">
        {phase === 'outdated' && (
          <span className="kb-muted kb-grow">Regenerate to re-enable Accept</span>
        )}
        <Button
          danger
          icon={<CloseOutlined />}
          disabled={!actions.reject || busy}
          onClick={() => setRejecting(true)}
        >
          Reject
        </Button>
        {proposal.type !== 'archive' && (
          <Button
            icon={<EditOutlined />}
            disabled={!actions.editAndAccept || busy}
            onClick={() => setEdited(proposal.proposed)}
          >
            Edit & accept
          </Button>
        )}
        <Button
          type="primary"
          icon={<CheckOutlined />}
          loading={accept.isPending}
          disabled={!actions.accept || busy}
          onClick={() => publish()}
        >
          Accept
        </Button>
      </div>
    );

  return (
    <Drawer
      open
      size={WIDTH}
      onClose={onClose}
      // Esc or a stray click outside must not throw away the reviewer's edits.
      keyboard={!editing && !unpublished}
      mask={{ closable: !editing && !unpublished }}
      title={<Header proposal={proposal} />}
      extra={editing && <Tag color="processing">Editing</Tag>}
      footer={footer}
    >
      <div className="kb-stack">
        {notice && <Alert type="success" showIcon title={notice} />}
        {failure && <Alert type="error" showIcon title={failure.message} />}
        {unpublished && (
          <Alert
            type="warning"
            showIcon
            title="Your edited text wasn’t published"
            description="Copy it before you regenerate or close this proposal."
            action={<Button onClick={() => void copy(edited.bodyMd)}>Copy my text</Button>}
          />
        )}
        {regeneration.error && (
          <Alert
            type="error"
            showIcon
            title="Couldn’t regenerate this proposal"
            description={regeneration.error}
            action={
              <Button danger disabled={!actions.regenerate} onClick={regeneration.start}>
                Try again
              </Button>
            }
          />
        )}
        {editing ? (
          <>
            {contentProblem(edited) && (
              <Alert type="warning" showIcon title={contentProblem(edited)} />
            )}
            <EditAndAccept proposal={proposal} content={edited} onChange={setEdited} />
          </>
        ) : (
          <>
            <PhaseBanner
              proposal={proposal}
              phase={phase}
              article={article.data}
              correction={findCorrection(proposal, changes)}
              replacement={findReplacement(proposal, all)}
              canRegenerate={actions.regenerate}
              onRegenerate={regeneration.start}
            />
            {phase === 'regenerating' ? (
              <Skeleton active paragraph={{ rows: 8 }} />
            ) : (
              <ProposalContent proposal={proposal} />
            )}
          </>
        )}
      </div>
      <Modal
        open={rejecting && actions.reject}
        onCancel={() => setRejecting(false)}
        onOk={confirmReject}
        title="Reject this proposal?"
        okText="Reject proposal"
        okButtonProps={{ danger: true }}
        confirmLoading={reject.isPending}
        centered
        destroyOnHidden
      >
        <p>The article stays as it is. You can leave a reason, but you don’t have to.</p>
        <Input.TextArea
          rows={3}
          autoFocus
          aria-label="Reason"
          maxLength={LIMITS.reasonMaxChars}
          placeholder="Why are you rejecting it? (optional)"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
        <p className="kb-muted">Your reason teaches Knowledge Brain to make better proposals.</p>
      </Modal>
    </Drawer>
  );
}

interface ProposalDrawerProps {
  id: string;
  onClose: () => void;
  notice?: string | null;
}

export function ProposalDrawer({ id, onClose, notice = null }: ProposalDrawerProps) {
  const { entries } = useRegenerationStore();
  const query = useProposal(id, { fastPoll: entries[id]?.error === null });
  // The queue already has everything but the trace, so show that while the detail loads.
  const listed = useProposals('all').data?.items.find((item) => item.id === id);
  const proposal = query.data ?? listed;

  if (!proposal) {
    return (
      <Drawer open size={WIDTH} onClose={onClose} title="Proposal">
        {query.isError ? (
          <LoadError error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <Skeleton active paragraph={{ rows: 10 }} />
        )}
      </Drawer>
    );
  }
  return <ProposalDrawerContent key={id} proposal={proposal} onClose={onClose} notice={notice} />;
}
