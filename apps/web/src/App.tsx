import { QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp, ConfigProvider, Result } from 'antd';
import { lazy, useEffect, useState } from 'react';
import { Link, RouterProvider, createBrowserRouter } from 'react-router';

import { createQueryClient } from './api/queries.ts';
import { Shell } from './components/Shell.tsx';
import { PreferencesProvider, usePreferences } from './lib/preferences.tsx';
import { ArticlePage } from './pages/ArticlePage.tsx';
import { AskPage } from './pages/AskPage.tsx';
import { ChangesPage } from './pages/ChangesPage.tsx';
import { GapsPage } from './pages/GapsPage.tsx';
import { LibraryPage } from './pages/LibraryPage.tsx';
import { RegenerationProvider } from './pages/review/regeneration.tsx';
import { ReviewPage } from './pages/review/ReviewPage.tsx';
import { themes } from './theme.ts';

// The two pages that need the Markdown editor or the diff history load on demand.
const EditorPage = lazy(() => import('./pages/EditorPage.tsx'));
const HistoryPage = lazy(() => import('./pages/HistoryPage.tsx'));

const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      { path: '/', element: <LibraryPage /> },
      { path: '/ask', element: <AskPage /> },
      { path: '/review/:proposalId?', element: <ReviewPage /> },
      { path: '/changes', element: <ChangesPage /> },
      { path: '/gaps', element: <GapsPage /> },
      { path: '/articles/:id', element: <ArticlePage /> },
      { path: '/articles/:id/edit', element: <EditorPage /> },
      { path: '/articles/:id/history', element: <HistoryPage /> },
      {
        path: '*',
        element: <Result status="404" title="Page not found" extra={<Link to="/">Library</Link>} />,
      },
    ],
  },
]);

function Themed() {
  const { mode } = usePreferences();
  useEffect(() => {
    document.documentElement.dataset.theme = mode;
  }, [mode]);
  return (
    <ConfigProvider theme={themes[mode]}>
      {/* antd's App root carries the CSS variables our own styles use. */}
      <AntApp className="kb-app">
        <RouterProvider router={router} />
      </AntApp>
    </ConfigProvider>
  );
}

export function App() {
  const [queryClient] = useState(createQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <PreferencesProvider>
        <RegenerationProvider>
          <Themed />
        </RegenerationProvider>
      </PreferencesProvider>
    </QueryClientProvider>
  );
}
