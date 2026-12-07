import { type ComponentProps, useEffect, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import { Link } from 'react-router';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';

import { rehypeCitations, rehypeHighlightQuote } from '../lib/rehype.ts';

type Plugins = NonNullable<ComponentProps<typeof ReactMarkdown>['rehypePlugins']>;

interface MarkdownProps {
  children: string;
  /** Passage to highlight and scroll to (citation landing). */
  quote?: string | undefined;
  /** Link target for each `[n]` marker of an answer. */
  citations?: ReadonlyMap<number, string> | undefined;
}

/** An app path: one leading slash. `//host` (or `/\\host`) points at another site. */
const INTERNAL_PATH = /^\/(?![/\\])/;

function Anchor({
  href = '',
  children,
  node: _node,
  ...props
}: ComponentProps<'a'> & { node?: unknown }) {
  if (INTERNAL_PATH.test(href)) {
    return (
      <Link {...props} to={href}>
        {children}
      </Link>
    );
  }
  return (
    <a {...props} href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}

/**
 * The only place Markdown is rendered. Raw HTML is never parsed, and the tree is sanitized (D14);
 * our own plugins run afterwards.
 */
export function Markdown({ children, quote, citations }: MarkdownProps) {
  const ref = useRef<HTMLDivElement>(null);
  const plugins: Plugins = [rehypeSanitize];
  if (quote) plugins.push([rehypeHighlightQuote, { quote }]);
  if (citations) plugins.push([rehypeCitations, { hrefs: citations }]);

  useEffect(() => {
    if (quote) ref.current?.querySelector('.kb-quote-hit')?.scrollIntoView({ block: 'center' });
  }, [quote, children]);

  return (
    <div className="kb-md" ref={ref}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={plugins} components={{ a: Anchor }}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
