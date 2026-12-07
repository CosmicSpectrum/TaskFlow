import { errorEnvelope } from '@kb/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Link, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { setTransport } from '../src/api/client.ts';
import { uuid } from '../src/mock/fixtures.ts';
import { createMockFetch } from '../src/mock/server.ts';
import { AskPage } from '../src/pages/AskPage.tsx';
import { LibraryPage } from '../src/pages/LibraryPage.tsx';
import { ReviewPage } from '../src/pages/review/ReviewPage.tsx';
import { renderApp } from './render.tsx';

let urls: string[] = [];
beforeEach(() => {
  urls = [];
  const mock = createMockFetch({ delayMs: 0 });
  setTransport((url, init) => {
    urls.push(`${init.method} ${url}`);
    return mock(url, init);
  });
});

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}
const where = () => screen.getByTestId('where').textContent;

const routes = (
  <>
    <Routes>
      <Route path="/" element={<LibraryPage />} />
      <Route path="/ask" element={<AskPage />} />
      <Route path="/review/:proposalId?" element={<ReviewPage />} />
    </Routes>
    <Link to="/">home</Link>
    <Where />
  </>
);

describe('library', () => {
  const box = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Search articles' });

  it('searches on Enter and clears the box when the URL loses the query', async () => {
    renderApp(routes);
    fireEvent.change(box(), { target: { value: 'gantt' } });
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 13 });
    await waitFor(() => expect(where()).toBe('/?q=gantt'));
    await waitFor(() => expect(urls.at(-1)).toContain('q=gantt'));

    fireEvent.click(screen.getByText('home'));
    await waitFor(() => expect(box().value).toBe(''));
    expect(where()).toBe('/');
  });

  it('hands a question from the ask bar to the chat, which asks it once', async () => {
    renderApp(routes);
    fireEvent.click(
      screen.getByRole('button', { name: 'Does TaskFlow integrate with Salesforce?' }),
    );
    await screen.findByText(/I couldn’t find this in the knowledge base/);
    expect(urls.filter((url) => url === 'POST /api/ask')).toHaveLength(1);
    await waitFor(() => expect(where()).toMatch(/^\/ask\?c=/));
  });
});

describe('ask: rate limited', () => {
  it('gives the question back and offers to ask again when the wait is over', async () => {
    const mock = createMockFetch({ delayMs: 0 });
    let limited = true;
    setTransport((url, init) => {
      if (url !== '/api/ask' || !limited) return mock(url, init);
      limited = false;
      const envelope = errorEnvelope('RATE_LIMITED', 'Slow down', { retryAfterSeconds: 1 });
      return Promise.resolve(new Response(JSON.stringify(envelope), { status: 429 }));
    });
    renderApp(routes, { path: '/ask' });
    const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });

    fireEvent.change(input(), { target: { value: 'Salesforce?' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await screen.findByText('You can ask again in 1 s.');
    expect(input().value).toBe('Salesforce?');

    fireEvent.click(await screen.findByRole('button', { name: /ask again/i }, { timeout: 3_000 }));
    await screen.findByText(/I couldn’t find this in the knowledge base/);
    expect(input().value).toBe('');
  });
});

describe('review queue', () => {
  it('opens a proposal from its card, keeping the filters', async () => {
    renderApp(routes, { path: '/review?change=' + uuid(3, 4) });
    fireEvent.click(await screen.findByText(/CHG-004 corrects the Standard limit/));
    await waitFor(() => expect(where()).toMatch(/^\/review\/.+\?change=/));
  });
});
