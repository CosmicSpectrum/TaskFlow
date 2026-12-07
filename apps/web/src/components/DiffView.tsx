import { BulbOutlined } from '@ant-design/icons';
import { diffWordsWithSpace } from 'diff';
import { Fragment } from 'react';

import type { Hunk } from '../lib/diff.ts';

/** One side of a changed line, with the words that differ highlighted. */
function Words({ before, after, side }: { before: string; after: string; side: 'del' | 'add' }) {
  const hidden = side === 'del' ? 'added' : 'removed';
  const marked = side === 'del' ? 'removed' : 'added';
  return diffWordsWithSpace(before, after)
    .filter((part) => !part[hidden])
    .map((part, i) =>
      part[marked] ? <mark key={i}>{part.value}</mark> : <Fragment key={i}>{part.value}</Fragment>,
    );
}

function Line({ hunk, index, side }: { hunk: Hunk; index: number; side: 'del' | 'add' }) {
  const before = hunk.before[index];
  const after = hunk.after[index];
  const own = side === 'del' ? before : after;
  if (own === undefined) return <div className="kb-line empty" />;
  return (
    <div className={`kb-line ${side}`}>
      {before !== undefined && after !== undefined ? (
        <Words before={before} after={after} side={side} />
      ) : (
        own
      )}
    </div>
  );
}

function SplitHunk({ hunk, labels }: { hunk: Hunk; labels: [string, string] }) {
  const rows = Math.max(hunk.before.length, hunk.after.length);
  const context = (line: string | null) =>
    line !== null && (
      <>
        <div className="kb-line ctx">{line}</div>
        <div className="kb-line ctx">{line}</div>
      </>
    );
  return (
    <div className="kb-diff-split">
      <div className="kb-col-head">{labels[0]}</div>
      <div className="kb-col-head">{labels[1]}</div>
      {context(hunk.contextBefore)}
      {Array.from({ length: rows }, (_, i) => (
        <Fragment key={i}>
          <Line hunk={hunk} index={i} side="del" />
          <Line hunk={hunk} index={i} side="add" />
        </Fragment>
      ))}
      {context(hunk.contextAfter)}
    </div>
  );
}

function InlineHunk({ hunk }: { hunk: Hunk }) {
  return (
    <div>
      {hunk.contextBefore !== null && <div className="kb-line ctx">{hunk.contextBefore}</div>}
      {hunk.before.map((_, i) => (
        <Line key={`d${i}`} hunk={hunk} index={i} side="del" />
      ))}
      {hunk.after.map((_, i) => (
        <Line key={`a${i}`} hunk={hunk} index={i} side="add" />
      ))}
      {hunk.contextAfter !== null && <div className="kb-line ctx">{hunk.contextAfter}</div>}
    </div>
  );
}

interface DiffViewProps {
  hunks: Hunk[];
  mode: 'split' | 'inline';
  labels?: [string, string];
}

/** Per-hunk before/after diff; hunks with reasons get a "Why this edit" note underneath. */
export function DiffView({ hunks, mode, labels = ['Current', 'Proposed'] }: DiffViewProps) {
  if (hunks.length === 0) return <div className="kb-muted">No text changes.</div>;
  return hunks.map((hunk, i) => (
    <div className="kb-hunk" key={i}>
      {mode === 'split' ? <SplitHunk hunk={hunk} labels={labels} /> : <InlineHunk hunk={hunk} />}
      {hunk.reasons.length > 0 && (
        <div className="kb-reason">
          <BulbOutlined />
          <div>
            <b>Why this edit</b> · {hunk.reasons.join(' ')}
          </div>
        </div>
      )}
    </div>
  ));
}
