import MDEditor from '@uiw/react-md-editor/nohighlight';

import { usePreferences } from '../lib/preferences.tsx';

interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  height?: number;
}

/**
 * Markdown source editor with a formatting toolbar. The editor's own preview is switched off: every
 * preview goes through our sanitized <Markdown> instead.
 */
export default function MarkdownEditor({ value, onChange, height = 440 }: MarkdownEditorProps) {
  const { mode } = usePreferences();
  return (
    <div data-color-mode={mode}>
      <MDEditor
        value={value}
        onChange={(next) => onChange(next ?? '')}
        preview="edit"
        extraCommands={[]}
        height={height}
        visibleDragbar={false}
        textareaProps={{ 'aria-label': 'Article Markdown' }}
      />
    </div>
  );
}
