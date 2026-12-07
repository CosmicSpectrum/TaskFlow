import MDEditor from '@uiw/react-md-editor/nohighlight';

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
  // Light only: without this the editor would follow the operating system's dark setting.
  return (
    <div data-color-mode="light">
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
