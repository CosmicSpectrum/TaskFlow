import { useEffect, useEffectEvent } from 'react';

const TYPING = 'input, textarea, select, [contenteditable="true"], [role="combobox"]';

/**
 * Single-key shortcuts (J/K/Enter/A/R). Ignored while typing, with modifier keys (so Cmd+R still
 * reloads), on key repeat, and for Enter on a focused button or link.
 */
export function useHotkeys(handlers: Record<string, () => void>, enabled = true): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.closest(TYPING)) return;
    if (event.key === 'Enter' && target.closest('button, a')) return;
    const handler = handlers[event.key.toLowerCase()];
    if (!handler) return;
    event.preventDefault();
    handler();
  });

  useEffect(() => {
    if (!enabled) return;
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [enabled]);
}
