import type { ProposalEdit } from '@kb/shared';
import { diffArrays } from 'diff';

/** One changed block of an article, with the unchanged line on each side for orientation. */
export interface Hunk {
  before: string[];
  after: string[];
  contextBefore: string | null;
  contextAfter: string | null;
  reasons: string[];
}

function nearestText(lines: string[], from: number, step: 1 | -1): string | null {
  for (let i = from; i >= 0 && i < lines.length; i += step) {
    if (lines[i]!.trim() !== '') return lines[i]!;
  }
  return null;
}

/** A line that another hunk changes is not "context": showing it as unchanged would mislead. */
function dropChangedContext(hunks: Hunk[]): Hunk[] {
  const changed = new Set(hunks.flatMap((hunk) => hunk.before));
  const keep = (line: string | null) => (line !== null && changed.has(line) ? null : line);
  return hunks.map((hunk) => ({
    ...hunk,
    contextBefore: keep(hunk.contextBefore),
    contextAfter: keep(hunk.contextAfter),
  }));
}

/** Plain line diff, used for version comparison, conflicts and changes since a draft. */
export function lineHunks(before: string, after: string): Hunk[] {
  const oldLines = before.split('\n');
  const hunks: Hunk[] = [];
  let position = 0; // line index in `before`
  let removed: string[] = [];
  let added: string[] = [];

  const flush = () => {
    if (removed.length === 0 && added.length === 0) return;
    const start = position - removed.length;
    const push = (old: string[], next: string[], from: number, to: number) =>
      hunks.push({
        before: old,
        after: next,
        contextBefore: nearestText(oldLines, from - 1, -1),
        contextAfter: nearestText(oldLines, to, 1),
        reasons: [],
      });
    // Equal-sized blocks are line-by-line rewrites: show one hunk per line.
    if (removed.length === added.length) {
      removed.forEach((line, i) => push([line], [added[i]!], start + i, start + i + 1));
    } else {
      push(removed, added, start, position);
    }
    removed = [];
    added = [];
  };

  for (const part of diffArrays(oldLines, after.split('\n'))) {
    if (part.removed) {
      removed.push(...part.value);
      position += part.value.length;
    } else if (part.added) {
      added.push(...part.value);
    } else {
      flush();
      position += part.value.length;
    }
  }
  flush();
  return dropChangedContext(hunks);
}

/**
 * One hunk per proposal edit, so each carries its own reason (D9). Edits that touch the same line
 * are shown together. Returns null when an edit can't be located in `base`.
 */
export function editHunks(base: string, edits: readonly ProposalEdit[]): Hunk[] | null {
  const located = [];
  for (const edit of edits) {
    const start = base.indexOf(edit.find);
    if (start === -1) return null;
    const end = start + edit.find.length;
    const lineStart = base.slice(0, start).lastIndexOf('\n') + 1;
    const newline = base.indexOf('\n', edit.find.endsWith('\n') ? end - 1 : end);
    located.push({ edit, start, end, lineStart, lineEnd: newline === -1 ? base.length : newline });
  }
  located.sort((a, b) => a.start - b.start);

  const groups: { lineStart: number; lineEnd: number; items: typeof located }[] = [];
  for (const item of located) {
    const last = groups.at(-1);
    if (last && item.lineStart <= last.lineEnd) {
      last.items.push(item);
      last.lineEnd = Math.max(last.lineEnd, item.lineEnd);
    } else {
      groups.push({ lineStart: item.lineStart, lineEnd: item.lineEnd, items: [item] });
    }
  }

  const hunks = groups.map(({ lineStart, lineEnd, items }) => {
    let changed = base.slice(lineStart, lineEnd);
    // Apply from the end so earlier offsets stay valid.
    for (const { edit, start, end } of [...items].reverse()) {
      changed = changed.slice(0, start - lineStart) + edit.replace + changed.slice(end - lineStart);
    }
    const before = base.slice(lineStart, lineEnd).split('\n');
    const after = changed.split('\n');
    const above = base.slice(0, lineStart).split('\n').slice(0, -1);
    const below = base.slice(lineEnd).split('\n').slice(1);
    // Lines an edit only used as an anchor are context, not changes.
    while (before.length && after.length && before[0] === after[0]) {
      above.push(before.shift()!);
      after.shift();
    }
    while (before.length && after.length && before.at(-1) === after.at(-1)) {
      below.unshift(before.pop()!);
      after.pop();
    }
    return {
      before,
      after,
      contextBefore: nearestText(above, above.length - 1, -1),
      contextAfter: nearestText(below, 0, 1),
      reasons: items.map(({ edit }) => edit.reason),
    };
  });
  return dropChangedContext(hunks);
}

/** True when applying the edits to `base` gives `proposed` (the content that gets published). */
function reproduces(base: string, proposed: string, edits: readonly ProposalEdit[]): boolean {
  const fromEnd = [...edits].sort((a, b) => base.indexOf(b.find) - base.indexOf(a.find));
  let result = base;
  for (const { find, replace } of fromEnd) {
    const start = base.indexOf(find);
    result = result.slice(0, start) + replace + result.slice(start + find.length);
  }
  // The contract trims article bodies, so surrounding whitespace doesn't count.
  return result.trim() === proposed.trim();
}

/**
 * Hunks of an update proposal: one per edit, with its reason. If the edits don't reproduce
 * `proposed`, they would show something other than what gets published, so a plain diff is shown.
 */
export function proposalHunks(
  base: string,
  proposed: string,
  edits: readonly ProposalEdit[],
): Hunk[] {
  const hunks = editHunks(base, edits);
  return hunks && reproduces(base, proposed, edits) ? hunks : lineHunks(base, proposed);
}
