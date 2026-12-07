import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { z } from 'zod';

import { App } from './App.tsx';
import { setTransport } from './api/client.ts';
import { mockEnabled, mockScenario, readMockSwitch } from './mock/enabled.ts';
import './styles.css';

// zod would otherwise compile validators with `new Function`, which our CSP forbids (script-src 'self').
z.config({ jitless: true });

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root element #root not found');
}

readMockSwitch();
if (mockEnabled()) {
  // Loaded on demand, so the sample data is not part of the normal bundle.
  const { createMockFetch } = await import('./mock/server.ts');
  setTransport(createMockFetch({ scenario: mockScenario() }));
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
