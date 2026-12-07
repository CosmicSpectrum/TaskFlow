import { ArrowRightOutlined, FlagOutlined, InfoCircleOutlined } from '@ant-design/icons';
import { type Citation, type ConversationTurn, isGapReason } from '@kb/shared';
import { Tag } from 'antd';
import { Link } from 'react-router';

import { LogoMark } from '../components/Brand.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { OutcomeTag } from '../components/Tags.tsx';
import { citationHref, formatDate, readableQuote } from '../lib/format.ts';

function SourceCard({ citation }: { citation: Citation }) {
  return (
    <div className="kb-source">
      <div className="kb-meta">
        <span className="kb-cite">{citation.n}</span>
        <b>{citation.title}</b>
        <span className="kb-id">{citation.articleId}</span>
        {citation.updatedSince && (
          <Tag color="blue" variant="filled">
            Updated since
          </Tag>
        )}
      </div>
      <blockquote className="kb-quote">“{readableQuote(citation.quote)}”</blockquote>
      <div className="kb-between">
        <span className="kb-muted">
          v{citation.versionNo} · {formatDate(citation.versionCreatedAt)}
        </span>
        <Link to={citationHref(citation)}>
          Open at this quote <ArrowRightOutlined />
        </Link>
      </div>
    </div>
  );
}

/**
 * The API ends a partial answer with "The knowledge base doesn't cover …". That part gets its own
 * note below, so the sentence is dropped from the text.
 */
function answeredPart({ answer, missingPart }: ConversationTurn): string {
  return missingPart
    ? answer.replace(/\n+The knowledge base doesn['’]t cover [^\n]*$/, '')
    : answer;
}

export function AnswerCard({ turn }: { turn: ConversationTurn }) {
  const { outcome, declineReason, citations } = turn;
  const hrefs = new Map(citations.map((citation) => [citation.n, citationHref(citation)]));
  return (
    <div className={outcome === 'declined' ? 'kb-answer declined' : 'kb-answer'}>
      <div className="kb-meta">
        <LogoMark size={22} />
        <OutcomeTag outcome={outcome} />
      </div>
      {turn.standaloneQuestion && (
        <div className="kb-muted">Understood as: “{turn.standaloneQuestion}”</div>
      )}
      <Markdown citations={hrefs}>{answeredPart(turn)}</Markdown>
      {turn.missingPart && (
        <div className="kb-missing">
          <InfoCircleOutlined />
          <div>
            <b>Not in the knowledge base</b>
            <div>{turn.missingPart}</div>
          </div>
        </div>
      )}
      {citations.length > 0 && (
        <>
          <h4 className="kb-section-title">Sources</h4>
          <div className="kb-sources">
            {citations.map((citation) => (
              <SourceCard key={citation.n} citation={citation} />
            ))}
          </div>
        </>
      )}
      {/* Off-topic and injection declines are not gaps (C9), so they carry no flag. */}
      {(turn.missingPart || (declineReason && isGapReason(declineReason))) && (
        <div className="kb-muted">
          <FlagOutlined /> Flagged as a knowledge gap so the team can cover it.{' '}
          <Link to="/gaps">See gaps</Link>
        </div>
      )}
    </div>
  );
}
