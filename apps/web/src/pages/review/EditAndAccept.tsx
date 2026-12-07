import type { Proposal, ProposedContent } from '@kb/shared';
import { Alert } from 'antd';
import { Suspense, lazy } from 'react';

import { ContentFields } from '../../components/ContentFields.tsx';
import { DiffView } from '../../components/DiffView.tsx';
import { FieldChanges } from '../../components/FieldChanges.tsx';
import { Markdown } from '../../components/Markdown.tsx';
import { reviewerHunks } from '../../lib/diff.ts';
import { plural } from '../../lib/format.ts';

const MarkdownEditor = lazy(() => import('../../components/MarkdownEditor.tsx'));

interface EditAndAcceptProps {
  proposal: Proposal;
  content: ProposedContent;
  onChange: (content: ProposedContent) => void;
}

/** The reviewer's own text next to a diff that updates as they type (preview for new articles). */
export function EditAndAccept({ proposal, content, onChange }: EditAndAcceptProps) {
  const { base, edits } = proposal;
  const hunks = base ? reviewerHunks(base.bodyMd, content.bodyMd, edits) : [];
  return (
    <>
      <Alert
        type="info"
        showIcon
        title={
          base
            ? 'Editing the proposed text. The diff updates as you type.'
            : 'Editing the new article. The preview updates as you type.'
        }
      />
      <div className="kb-form-grid">
        <ContentFields content={content} onChange={onChange} />
      </div>
      <div className="kb-two-columns">
        <div>
          <h4 className="kb-section-title">Proposed Markdown (editable)</h4>
          <Suspense fallback={<div className="kb-muted">Loading editor…</div>}>
            <MarkdownEditor
              value={content.bodyMd}
              onChange={(bodyMd) => onChange({ ...content, bodyMd })}
            />
          </Suspense>
        </div>
        <div>
          {base ? (
            <>
              <h4 className="kb-section-title">Live diff · {plural(hunks.length, 'edit')}</h4>
              <FieldChanges before={base} after={content} />
              <DiffView hunks={hunks} mode="inline" />
            </>
          ) : (
            <>
              <h4 className="kb-section-title">Preview</h4>
              <div className="kb-card pad flat">
                <Markdown>{content.bodyMd}</Markdown>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
