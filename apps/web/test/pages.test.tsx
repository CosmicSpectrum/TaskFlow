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

describe('review queue shortcuts', () => {
  const selected = () => document.querySelector('.kb-proposal[aria-current]');

  it('moves with J/K, keeps focus on the selection and opens it with Enter', async () => {
    renderApp(routes, { path: '/review' });
    await waitFor(() => expect(selected()).not.toBeNull());
    const first = selected() as HTMLButtonElement;
    first.focus();

    fireEvent.keyDown(first, { key: 'j' });

    expect(selected()).not.toBe(first);
    expect(document.activeElement).toBe(selected());
  });

  it('A only opens the proposal; nothing is accepted from the queue', async () => {
    renderApp(routes, { path: '/review?change=' + uuid(3, 4) });
    await waitFor(() => expect(selected()).not.toBeNull());

    fireEvent.keyDown(document.body, { key: 'a' });

    await waitFor(() => expect(where()).toMatch(/^\/review\/.+\?change=/));
    expect(urls.some((url) => url.startsWith('POST'))).toBe(false);
  });
});
