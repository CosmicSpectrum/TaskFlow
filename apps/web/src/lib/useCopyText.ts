import { App } from 'antd';

/** Copies the reviewer's or editor's own text, so a conflict never costs them their work. */
export function useCopyText() {
  const { message } = App.useApp();
  return (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => void message.success('Your text is on the clipboard'),
      () => void message.error('Couldn’t copy. Select the text and copy it by hand.'),
    );
}
