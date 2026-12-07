import { useSyncExternalStore } from 'react';

export type Breakpoint = 'mobile' | 'tablet' | 'desktop';

/** Mobile < 768, tablet 768–1199, desktop ≥ 1200 (antd's `md` and `xl`). */
function current(): Breakpoint {
  const width = window.innerWidth;
  if (width < 768) return 'mobile';
  return width < 1200 ? 'tablet' : 'desktop';
}

function subscribe(onChange: () => void) {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

export function useBreakpoint(): Breakpoint {
  return useSyncExternalStore(subscribe, current);
}
