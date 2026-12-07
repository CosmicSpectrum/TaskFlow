import { BulbFilled, WarningOutlined } from '@ant-design/icons';
import type { Evidence, Proposal } from '@kb/shared';
import { Alert, Descriptions, Tag } from 'antd';
import type { ReactNode } from 'react';

import { DiffView } from '../../components/DiffView.tsx';
import { FieldChanges } from '../../components/FieldChanges.tsx';
import { Markdown } from '../../components/Markdown.tsx';
import { proposalHunks } from '../../lib/diff.ts';
import { plural } from '../../lib/format.ts';
import { useBreakpoint } from '../../lib/useBreakpoint.ts';
import { TracePanel } from './TracePanel.tsx';

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="kb-section">
      <h3 className="kb-section-title">{title}</h3>
      {children}
    </section>
  );
}

/** What accepting would do: a diff, a new article, or an article to retire. */
function Change({ proposal }: { proposal: Proposal }) {
  const mobile = useBreakpoint() === 'mobile';
  const { type, base, proposed, edits } = proposal;

  if (type === 'update' && base && proposed) {
    const hunks = proposalHunks(base.bodyMd, proposed.bodyMd, edits);
    return (
      <Section title={`What changes · ${plural(hunks.length, 'edit')}`}>
        <FieldChanges before={base} after={proposed} />
        <DiffView hunks={hunks} mode={mobile ? 'inline' : 'split'} />
      </Section>
    );
  }
  if (type === 'create' && proposed) {
    return (
      <Section title="New article preview">
        <div className="kb-card body flat">
          <Descriptions
            column={1}
            size="small"
            items={[
              { key: 'title', label: 'Title', children: <b>{proposed.title}</b> },
              { key: 'category', label: 'Category', children: proposed.category },
              {
                key: 'tags',
                label: 'Tags',
                children: proposed.tags.map((tag) => (
                  <Tag key={tag} variant="filled">
                    {tag}
                  </Tag>
                )),
              },
            ]}
          />
          <hr />
          <Markdown>{proposed.bodyMd}</Markdown>
        </div>
      </Section>
    );
  }
  if (type === 'archive' && base) {
    return (
      <Section title="Article to archive">
        <div className="kb-card body flat kb-fade">
          <h4>{base.title}</h4>
          <Markdown>{base.bodyMd}</Markdown>
        </div>
      </Section>
    );
  }
  return null;
}

function Quotes({ title, items }: { title: string; items: Evidence[] }) {
  return (
    <div className="kb-card pad flat">
      <b>{title}</b>
      {items.length === 0 && <div className="kb-muted">—</div>}
      {items.map((item, i) => (
        <blockquote className="kb-quote" key={i}>
          “{item.quote.replace(/\*\*/g, '')}”
          {item.source === 'article' && <span className="kb-id"> {item.articleId}</span>}
        </blockquote>
      ))}
    </div>
  );
}

export function ProposalContent({ proposal }: { proposal: Proposal }) {
  const { rationale, warnings, evidence, appliedLessons, trace } = proposal;
  return (
    <>
      <Section title="Rationale">
        <div className="kb-card pad flat">{rationale}</div>
      </Section>
      {warnings.map((warning, i) => (
        <Alert
          key={i}
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          title="May conflict with a reviewer lesson"
          description={warning.message}
        />
      ))}
      <Change proposal={proposal} />
      <Section title="Evidence">
        <div className="kb-evidence">
          <Quotes
            title="From the release note"
            items={evidence.filter((item) => item.source === 'change')}
          />
          <Quotes
            title="From the article"
            items={evidence.filter((item) => item.source === 'article')}
          />
        </div>
      </Section>
      {appliedLessons.length > 0 && (
        <Section title={`Applied lessons · ${appliedLessons.length}`}>
          {appliedLessons.map((lesson) => (
            <div className="kb-lesson" key={lesson.id}>
              <BulbFilled />
              <span>{lesson.rule}</span>
            </div>
          ))}
        </Section>
      )}
      {trace && trace.length > 0 && (
        <Section title="Under the hood">
          <TracePanel trace={trace} />
        </Section>
      )}
    </>
  );
}
