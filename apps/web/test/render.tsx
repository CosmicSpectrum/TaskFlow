import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type RenderResult, render } from '@testing-library/react';
import { App as AntApp, ConfigProvider } from 'antd';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';

import { createQueryClient } from '../src/api/queries.ts';
import { PreferencesProvider } from '../src/lib/preferences.tsx';
import { RegenerationProvider } from '../src/pages/review/regeneration.tsx';

export function testQueryClient(): QueryClient {
  const client = createQueryClient();
  client.setDefaultOptions({ queries: { retry: false, staleTime: 2_000 } });
  return client;
}

/** Renders with the same providers as the app, as the reviewer "Dana". */
export function renderApp(
  ui: ReactNode,
  { path = '/', client = testQueryClient() } = {},
): RenderResult & { client: QueryClient } {
  localStorage.setItem('kb.reviewerName', 'Dana');
  const view = render(
    <QueryClientProvider client={client}>
      <PreferencesProvider>
        <RegenerationProvider>
          <ConfigProvider theme={{ token: { motion: false } }}>
            <AntApp>
              <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
            </AntApp>
          </ConfigProvider>
        </RegenerationProvider>
      </PreferencesProvider>
    </QueryClientProvider>,
    // As in development, where effects run twice.
    { reactStrictMode: true },
  );
  return { ...view, client };
}
