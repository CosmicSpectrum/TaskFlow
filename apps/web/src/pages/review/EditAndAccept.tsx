import type { Proposal, ProposedContent } from '@kb/shared';
import { Suspense, lazy } from 'react';

import { ContentFields } from '../../components/ContentFields.tsx';
import { DiffView } from '../../components/DiffView.tsx';
import { proposalHunks } from '../../lib/diff.ts';

const MarkdownEditor = lazy(() => import('../../components/MarkdownEditor.tsx'));

interface EditAndAcceptProps {
  proposal: Proposal;
  content: ProposedContent;
  onChange: (content: ProposedContent) => void;
}

/** The reviewer's own version of the text, with the agent's proposed diff underneath. */
export function EditAndAccept({ proposal, content, onChange }: EditAndAcceptProps) {
  const { base, proposed, edits } = proposal;
  return (
    <>
      <div className="kb-form-grid">
        <ContentFields content={content} onChange={onChange} />
      </div>
      <section>
        <h4 className="kb-section-title">Proposed Markdown (editable)</h4>
        <Suspense fallback={<div className="kb-muted">Loading editor…</div>}>
          <MarkdownEditor
            value={content.bodyMd}
            onChange={(bodyMd) => onChange({ ...content, bodyMd })}
          />
        </Suspense>
      </section>
      {base && proposed && (
        <section>
          <h4 className="kb-section-title">What the agent proposed</h4>
          <DiffView mode="split" hunks={proposalHunks(base.bodyMd, proposed.bodyMd, edits)} />
        </section>
      )}
    </>
  );
}
