import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes, useLocation, useParams } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiRequest, setTransport } from '../src/api/client.ts';
import { uuid } from '../src/mock/fixtures.ts';
import { createMockFetch } from '../src/mock/server.ts';
import { ProposalDrawer } from '../src/pages/review/ProposalDrawer.tsx';
import { renderApp } from './render.tsx';

const PENDING = uuid(5, 1);
const SUPERSEDED = uuid(5, 3);
const OUTDATED = uuid(5, 5);
const ARCHIVE = uuid(5, 6);
const ACCEPTED = uuid(5, 7);
const REJECTED = uuid(5, 8);

let clock = 0;
let sent: { url: string; body: string }[] = [];

beforeEach(() => {
  clock = Date.now();
  sent = [];
  const mock = createMockFetch({ delayMs: 0, now: () => clock });
  setTransport((url, init) => {
    if (init.method === 'POST') sent.push({ url, body: init.body as string });
    return mock(url, init);
  });
});

function Routed() {
  const { id = '' } = useParams();
  const state = useLocation().state as { notice?: string } | null;
  return <ProposalDrawer id={id} onClose={() => {}} notice={state?.notice ?? null} />;
}

const open = (id: string) =>
  renderApp(
    <Routes>
      <Route path="/review/:id" element={<Routed />} />
    </Routes>,
    { path: `/review/${id}` },
  );

const button = (name: RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const acceptButton = () => button(/check accept$/i);
const rejectButton = () => button(/close reject$/i);

describe('proposal drawer states', () => {
  it('pending: shows each edit with its reason and all actions', async () => {
    open(PENDING);
    await screen.findByText(/What changes · 2 edits/);
    expect(screen.getAllByText('Why this edit')).toHaveLength(2);
    expect(acceptButton().disabled).toBe(false);
    expect(button(/edit & accept/i).disabled).toBe(false);
    expect(rejectButton().disabled).toBe(false);
  });

  it('outdated: warns, blocks accepting and offers to regenerate', async () => {
    open(OUTDATED);
    await screen.findByText('This article changed after the proposal was drafted');
    expect(acceptButton().disabled).toBe(true);
    expect(button(/edit & accept/i).disabled).toBe(true);
    expect(rejectButton().disabled).toBe(false);
    expect(button(/regenerate against latest/i).disabled).toBe(false);
  });

  it('superseded: names the correction and disables every action', async () => {
    open(SUPERSEDED);
    await screen.findByText('Superseded by CHG-004 (a correction)');
    expect(acceptButton().disabled).toBe(true);
    expect(button(/edit & accept/i).disabled).toBe(true);
    expect(rejectButton().disabled).toBe(true);
  });

  it.each([
    [ACCEPTED, /Accepted by Noa Cohen/],
    [REJECTED, /Rejected by Noa Cohen/],
  ])('resolved: is read-only with the reviewer (%s)', async (id, summary) => {
    open(id);
    await screen.findByText(summary);
    expect(screen.queryByRole('button', { name: /accept|reject/i })).toBeNull();
  });

  it('archive proposals have no "edit & accept"', async () => {
    open(ARCHIVE);
    await screen.findByText('Article to archive');
    expect(screen.queryByRole('button', { name: /edit & accept/i })).toBeNull();
  });
});

describe('proposal drawer actions', () => {
  it('accept publishes and the drawer turns read-only', async () => {
    open(PENDING);
    await screen.findByText(/What changes/);
    fireEvent.click(acceptButton());
    await screen.findByText(/Accepted by Dana/);
    expect(sent[0]!.url).toBe(`/api/proposals/${PENDING}/accept`);
  });

  it('reject asks for an optional reason', async () => {
    open(PENDING);
    await screen.findByText(/What changes/);
    fireEvent.click(rejectButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Reject proposal' }));
    await screen.findByText(/Rejected by Dana/);
    expect(JSON.parse(sent[0]!.body)).toEqual({ reviewer: 'Dana', reason: '' });
  });

  it('edit & accept without changes is a plain accept (no feedback to learn from)', async () => {
    open(PENDING);
    await screen.findByText(/What changes/);
    fireEvent.click(button(/edit & accept/i));
    fireEvent.click(await screen.findByRole('button', { name: /accept edited version/i }));
    await screen.findByText(/Accepted by Dana/);
    expect(JSON.parse(sent[0]!.body)).toEqual({ reviewer: 'Dana' });
  });

  it('edit & accept sends the reviewer’s text; the agent diff stays as proposed', async () => {
    open(PENDING);
    await screen.findByText(/What changes/);
    fireEvent.click(button(/edit & accept/i));
    const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', {
      name: 'Article Markdown',
    });
    fireEvent.change(editor, { target: { value: `${editor.value}\n\nStarts December 1.` } });
    expect(screen.getByText('What the agent proposed')).toBeDefined();
    expect(screen.getAllByText('Why this edit')).toHaveLength(2);

    fireEvent.click(button(/accept edited version/i));
    await screen.findByText(/Edited and accepted by Dana/);
    const request = JSON.parse(sent[0]!.body) as { edited: { bodyMd: string } };
    expect(request.edited.bodyMd).toMatch(/Starts December 1\.$/);
  });

  it('after a 409 on edit & accept, the reviewer can still copy their text', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    open(PENDING);
    await screen.findByText(/What changes/);
    fireEvent.click(button(/edit & accept/i));
    const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', {
      name: 'Article Markdown',
    });
    fireEvent.change(editor, { target: { value: 'My own wording.' } });

    // Someone else saves the article first.
    const article = await apiRequest('getArticle', { params: { id: 'kb-024' } });
    await apiRequest('updateArticle', {
      params: { id: 'kb-024' },
      body: { ...article, baseVersionId: article.currentVersion.id, author: 'Noa', note: '' },
    });
    fireEvent.click(button(/accept edited version/i));

    await screen.findByText('Your edited text wasn’t published');
    fireEvent.click(button(/copy my text/i));
    expect(writeText).toHaveBeenCalledWith('My own wording.');
  });

  it('regenerates an outdated proposal and moves to the new draft', async () => {
    const { client } = open(OUTDATED);
    await screen.findByText('This article changed after the proposal was drafted');
    fireEvent.click(button(/regenerate against latest/i));
    await screen.findByText('Regenerating against the latest version…');
    expect(acceptButton().disabled).toBe(true);

    clock += 10_000; // the mock "worker" finishes; the next poll sees it
    await act(() => client.refetchQueries());

    await screen.findByText('Regenerated against the latest version.');
    await waitFor(() => expect(acceptButton().disabled).toBe(false));
    expect(screen.queryByText('This article changed after the proposal was drafted')).toBeNull();
  });
});
