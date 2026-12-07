import type { Element, ElementContent, Root, RootContent, Text } from 'hast';

import { unescapeQuote } from './format.ts';

/*
 * Small rehype plugins run on the already-sanitized tree (see components/Markdown.tsx). They only add
 * `mark` and `a` elements that we build ourselves.
 */

/*
 * Same comparison as the answer graph's quote check (D7: whitespace, Markdown symbols, case,
 * typographic quotes and `&lt;` / `&gt;` escaping are ignored), so whatever the server verified can be found on the page.
 */
const MARKDOWN_SYMBOLS = /[*_`#>~[\]]/;
const STRAIGHT: Record<string, string> = { '‘': "'", '’': "'", '“': '"', '”': '"' };

/** Strips Markdown syntax from a quote or body so it can be compared with rendered text. */
export function normalizeQuote(markdown: string): string {
  const text = unescapeQuote(markdown)
    .replace(/\]\([^)]*\)/g, ']') // link targets
    .replace(/^\s*(?:[-+*]|\d+\.)\s+/gm, ''); // list markers
  return indexText([text]).normalized.trim();
}

/** Builds the comparable form of some text segments, remembering where each character came from. */
function indexText(segments: string[]) {
  let normalized = '';
  const origin: { segment: number; offset: number }[] = [];
  segments.forEach((value, segment) => {
    for (let offset = 0; offset < value.length; offset += 1) {
      const char = value[offset]!;
      if (MARKDOWN_SYMBOLS.test(char)) continue;
      const space = /\s/.test(char);
      if (space && (normalized === '' || normalized.endsWith(' '))) continue;
      normalized += space ? ' ' : (STRAIGHT[char] ?? char.toLowerCase().charAt(0));
      origin.push({ segment, offset });
    }
  });
  return { normalized, origin };
}

type Parent = Root | Element;

function textNodes(parent: Parent, found: { node: Text; parent: Parent }[] = []) {
  for (const child of parent.children) {
    if (child.type === 'text') found.push({ node: child, parent });
    else if (child.type === 'element') textNodes(child, found);
  }
  return found;
}

function replaceChild(parent: Parent, node: RootContent, replacement: ElementContent[]) {
  const children = parent.children as RootContent[];
  children.splice(children.indexOf(node), 1, ...replacement);
}

const text = (value: string): Text => ({ type: 'text', value });

/** Wraps the quoted passage in `<mark class="kb-quote-hit">` (the citation landing state). */
export function rehypeHighlightQuote({ quote }: { quote: string }) {
  return (tree: Root) => {
    const nodes = textNodes(tree);
    const { normalized, origin } = indexText(nodes.map(({ node }) => node.value));
    const target = normalizeQuote(quote);
    const at = target ? normalized.indexOf(target) : -1;
    if (at === -1) return;

    const first = origin[at]!;
    const last = origin[at + target.length - 1]!;
    for (let i = first.segment; i <= last.segment; i += 1) {
      const { node, parent } = nodes[i]!;
      const from = i === first.segment ? first.offset : 0;
      const to = i === last.segment ? last.offset + 1 : node.value.length;
      const hit = node.value.slice(from, to);
      if (hit.trim() === '') continue; // whitespace between list items or paragraphs
      const mark: Element = {
        type: 'element',
        tagName: 'mark',
        properties: { className: ['kb-quote-hit'] },
        children: [text(hit)],
      };
      replaceChild(parent, node, [
        text(node.value.slice(0, from)),
        mark,
        text(node.value.slice(to)),
      ]);
    }
  };
}

/** Turns `[1]` markers in an answer into links to the cited quote. */
export function rehypeCitations({ hrefs }: { hrefs: ReadonlyMap<number, string> }) {
  return (tree: Root) => {
    for (const { node, parent } of textNodes(tree)) {
      // split() with a capture group yields: text, number, text, number, ...
      const parts = node.value.split(/\[(\d+)\]/);
      if (parts.length === 1) continue;
      const replacement = parts.map((part, i): ElementContent => {
        if (i % 2 === 0) return text(part);
        const href = hrefs.get(Number(part));
        if (href === undefined) return text(`[${part}]`);
        return {
          type: 'element',
          tagName: 'a',
          properties: { href, className: ['kb-cite'], ariaLabel: `Source ${part}` },
          children: [text(part)],
        };
      });
      replaceChild(parent, node, replacement);
    }
  };
}
