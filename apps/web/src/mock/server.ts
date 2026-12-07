/*
 * An in-memory stand-in for the API, speaking the shared route map. It replaces `fetch`, so the real
 * client code (paths, errors, response validation) runs unchanged. State lasts until reload.
 */
import {
  API_ROUTES,
  type ArticleDetail,
  type ArticleVersion,
  type Conversation,
  ERROR_HTTP_STATUS,
  type ErrorCode,
  type ProductChange,
  type Proposal,
  type RouteBody,
  type RouteContract,
  type RouteName,
  type RouteResponse,
  errorEnvelope,
  isGapReason,
} from '@kb/shared';

import { mockAnswer } from './answers.ts';
import { type StoredProposal, type World, createWorld } from './fixtures.ts';

class MockError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;
  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

interface Request<N extends RouteName> {
  params: Record<string, string>;
  query: Record<string, string | undefined>;
  body: RouteBody<N>;
}

type Handlers = { [N in RouteName]: (request: Request<N>) => RouteResponse<N> };

export interface MockOptions {
  scenario?: string | null;
  /** Artificial latency; tests pass 0. */
  delayMs?: number;
  now?: () => number;
}

export function createMockFetch({ scenario = null, delayMs, now = Date.now }: MockOptions = {}) {
  const world: World = createWorld(now());
  const conversations = new Map<string, Conversation>();
  /** Background "worker jobs", run lazily by the next request after they are due. */
  let jobs: { at: number; run: () => void }[] = [];
  let conflictPending = scenario === 'conflict';
  const llmConfigured = scenario !== 'nokey';
  const timestamp = () => new Date(now()).toISOString();
  const later = (ms: number, run: () => void) => jobs.push({ at: now() + ms, run });

  const found = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) throw new MockError('NOT_FOUND', `${what} not found`);
    return value;
  };
  const versionsOf = (id: string) => found(world.articles.get(id), 'Article');
  const headOf = (id: string) => versionsOf(id).at(-1)!;

  const articleDetail = (id: string): ArticleDetail => {
    const head = headOf(id);
    return {
      id,
      title: head.title,
      category: head.category,
      tags: head.tags,
      url: head.url,
      status: head.status,
      currentVersion: { id: head.id, versionNo: head.versionNo },
      createdAt: versionsOf(id)[0]!.createdAt,
      updatedAt: head.createdAt,
      pendingProposals: world.proposals.filter((p) => p.articleId === id && p.status === 'pending')
        .length,
      bodyMd: head.bodyMd,
      source: head.source,
      author: head.author,
      note: head.note,
    };
  };

  const toProposal = ({ articleId, trace: _trace, ...stored }: StoredProposal): Proposal => {
    const head = articleId ? headOf(articleId) : null;
    return {
      ...stored,
      article: head && { id: head.articleId, title: head.title },
      currentVersion: head && { id: head.id, versionNo: head.versionNo },
      isOutdated:
        stored.status === 'pending' && head !== null && head.id !== stored.baseVersion?.id,
    };
  };
  const findProposal = (id: string) =>
    found(
      world.proposals.find((p) => p.id === id),
      'Proposal',
    );
  const pendingProposal = (id: string) => {
    const proposal = findProposal(id);
    if (proposal.status !== 'pending') {
      throw new MockError('NOT_PENDING', `This proposal is already ${proposal.status}.`, {
        status: proposal.status,
      });
    }
    return proposal;
  };

  const toChange = (change: World['changes'][number]): ProductChange => {
    const counts = { pending: 0, accepted: 0, rejected: 0, superseded: 0 };
    for (const p of world.proposals) if (p.change.id === change.id) counts[p.status] += 1;
    return { ...change, proposalCounts: counts };
  };

  const requireVersion = (id: string, baseVersionId: string) => {
    const head = headOf(id);
    if (head.id !== baseVersionId) {
      throw new MockError('OUTDATED', 'The article changed since you opened it.', {
        baseVersionId,
        currentVersionId: head.id,
        currentVersionNo: head.versionNo,
      });
    }
    return head;
  };
  const writeVersion = (id: string, patch: Partial<ArticleVersion>): ArticleVersion => {
    const head = headOf(id);
    const next: ArticleVersion = {
      ...head,
      id: world.nextId(),
      versionNo: head.versionNo + 1,
      source: 'manual',
      status: 'active',
      proposalId: null,
      rolledBackFromVersionId: null,
      note: null,
      createdAt: timestamp(),
      ...patch,
    };
    versionsOf(id).push(next);
    return next;
  };

  /** A submitted change is "processed" and produces a proposal, so the queue and toast move. */
  const processChange = (change: World['changes'][number]) => {
    later(2_000, () => Object.assign(change, { status: 'processing', updatedAt: timestamp() }));
    later(7_000, () => {
      Object.assign(change, {
        status: 'proposed',
        title: change.description.slice(0, 80),
        changeType: 'new_feature',
        updatedAt: timestamp(),
      });
      const draft = findProposal(world.proposals.find((p) => p.type === 'create')!.id);
      world.proposals.unshift({
        ...draft,
        id: world.nextId(),
        status: 'pending',
        change: { id: change.id, externalId: change.externalId, title: change.title },
        rationale: `Drafted from your change: ${change.description}`,
        proposed: {
          title: change.title!,
          category: 'Boards',
          tags: ['draft'],
          bodyMd: change.description,
        },
        appliedLessons: [],
        evidence: [{ source: 'change', quote: change.description }],
        reviewer: null,
        reviewedAt: null,
        createdAt: timestamp(),
        updatedAt: timestamp(),
      });
    });
  };

  const handlers: Handlers = {
    listArticles: ({ query }) => {
      const page = Number(query.page ?? 1);
      const pageSize = Number(query.pageSize ?? 20);
      const search = query.q?.toLowerCase();
      const items = [...world.articles.keys()]
        .map(articleDetail)
        .filter(
          (a) =>
            (!query.category || a.category === query.category) &&
            (!query.status || a.status === query.status) &&
            (!search || `${a.title} ${a.bodyMd}`.toLowerCase().includes(search)),
        )
        .sort((a, b) => b.pendingProposals - a.pendingProposals || a.id.localeCompare(b.id));
      const shown = scenario === 'empty' ? [] : items;
      return {
        items: shown.slice((page - 1) * pageSize, page * pageSize),
        total: shown.length,
        page,
        pageSize,
      };
    },
    getArticle: ({ params }) => articleDetail(params.id!),
    updateArticle: ({ params, body }) => {
      const id = params.id!;
      if (conflictPending) {
        conflictPending = false;
        writeVersion(id, {
          author: 'Dana Weiss',
          bodyMd: `${headOf(id).bodyMd}\n\nUsage figures update hourly.`,
        });
      }
      requireVersion(id, body.baseVersionId);
      const { title, category, tags, bodyMd, author, note } = body;
      writeVersion(id, { title, category, tags, bodyMd, author, note: note ?? null });
      return articleDetail(id);
    },
    archiveArticle: ({ params, body }) => {
      requireVersion(params.id!, body.baseVersionId);
      writeVersion(params.id!, {
        status: 'archived',
        author: body.author,
        note: body.note ?? null,
      });
      return articleDetail(params.id!);
    },
    rollbackArticle: ({ params, body }) => {
      requireVersion(params.id!, body.baseVersionId);
      const target = found(
        versionsOf(params.id!).find((v) => v.id === body.toVersionId),
        'Version',
      );
      writeVersion(params.id!, {
        ...target,
        id: world.nextId(),
        versionNo: headOf(params.id!).versionNo + 1,
        source: 'rollback',
        rolledBackFromVersionId: target.id,
        author: body.author,
        note: body.note ?? `Rolled back to v${target.versionNo}`,
        createdAt: timestamp(),
      });
      return articleDetail(params.id!);
    },
    listArticleVersions: ({ params }) => ({
      items: versionsOf(params.id!)
        .map(({ bodyMd: _body, ...summary }) => summary)
        .reverse(),
    }),
    getArticleVersion: ({ params }) =>
      found(
        versionsOf(params.id!).find((v) => v.id === params.versionId),
        'Version',
      ),

    listChanges: () => ({
      items:
        scenario === 'empty'
          ? []
          : world.changes.map(toChange).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)),
    }),
    getChange: ({ params }) =>
      toChange(
        found(
          world.changes.find((c) => c.id === params.id),
          'Change',
        ),
      ),
    createChange: ({ body }) => {
      const id = world.nextId();
      const change: World['changes'][number] = {
        id,
        source: 'manual',
        externalId: id,
        title: null,
        changeType: null,
        plansAffected: [],
        description: body.text,
        publishedAt: timestamp(),
        author: body.author,
        status: llmConfigured ? 'received' : 'waiting_for_ai',
        error: null,
        supersedes: null,
        createdAt: timestamp(),
        updatedAt: timestamp(),
      };
      world.changes.unshift(change);
      if (llmConfigured) processChange(change);
      return toChange(change);
    },

    listProposals: ({ query }) => ({
      items:
        scenario === 'empty'
          ? []
          : world.proposals
              .filter(
                (p) =>
                  (!query.status || p.status === query.status) &&
                  (!query.type || p.type === query.type) &&
                  (!query.changeId || p.change.id === query.changeId) &&
                  (!query.articleId || p.articleId === query.articleId),
              )
              .map(toProposal)
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    }),
    getProposal: ({ params }) => {
      const stored = findProposal(params.id!);
      return { ...toProposal(stored), trace: stored.trace };
    },
    acceptProposal: ({ params, body }) => {
      const proposal = pendingProposal(params.id!);
      if (proposal.articleId) requireVersion(proposal.articleId, proposal.baseVersion!.id);
      const content = body.edited ?? proposal.proposed;
      if (!proposal.articleId) {
        proposal.articleId = `kb-${String(world.articles.size + 1).padStart(3, '0')}`;
        const first: ArticleVersion = {
          ...content!,
          id: world.nextId(),
          articleId: proposal.articleId,
          versionNo: 1,
          url: null,
          status: 'active',
          source: 'proposal',
          proposalId: proposal.id,
          rolledBackFromVersionId: null,
          author: body.reviewer,
          note: null,
          createdAt: timestamp(),
        };
        world.articles.set(proposal.articleId, [first]);
        proposal.resultingVersionId = first.id;
      } else {
        proposal.resultingVersionId = writeVersion(proposal.articleId, {
          ...(content ?? {}),
          status: proposal.type === 'archive' ? 'archived' : 'active',
          source: 'proposal',
          proposalId: proposal.id,
          author: body.reviewer,
        }).id;
      }
      Object.assign(proposal, {
        status: 'accepted',
        reviewer: body.reviewer,
        reviewReason: body.reason ?? null,
        reviewerEdited: body.edited !== undefined,
        reviewedAt: timestamp(),
      });
      return toProposal(proposal);
    },
    rejectProposal: ({ params, body }) => {
      const proposal = pendingProposal(params.id!);
      Object.assign(proposal, {
        status: 'rejected',
        reviewer: body.reviewer,
        reviewReason: body.reason ?? null,
        reviewedAt: timestamp(),
      });
      return toProposal(proposal);
    },
    regenerateProposal: ({ params }) => {
      if (!llmConfigured) throw new MockError('LLM_NOT_CONFIGURED', 'No API key is configured.');
      const old = pendingProposal(params.id!);
      later(5_000, () => {
        if (scenario === 'error') {
          const change = world.changes.find((c) => c.id === old.change.id)!;
          change.error = 'The model request timed out after 60 s.';
          change.updatedAt = timestamp();
          return;
        }
        const head = headOf(old.articleId!);
        const base = {
          title: head.title,
          category: head.category,
          tags: head.tags,
          bodyMd: head.bodyMd,
        };
        old.status = 'superseded';
        world.proposals.unshift({
          ...old,
          id: world.nextId(),
          status: 'pending',
          base,
          proposed: {
            ...base,
            bodyMd: old.edits.reduce((text, e) => text.replace(e.find, e.replace), base.bodyMd),
          },
          baseVersion: { id: head.id, versionNo: head.versionNo },
          createdAt: timestamp(),
          updatedAt: timestamp(),
        });
      });
      return { proposalId: old.id, queued: true };
    },

    ask: ({ body }) => {
      if (!llmConfigured) throw new MockError('LLM_NOT_CONFIGURED', 'No API key is configured.');
      if (scenario === 'ratelimit') {
        throw new MockError('RATE_LIMITED', 'Too many questions.', { retryAfterSeconds: 30 });
      }
      if (scenario === 'error') throw new MockError('INTERNAL', 'The AI service didn’t respond.');
      const conversation = body.conversationId
        ? found(conversations.get(body.conversationId), 'Conversation')
        : { id: world.nextId(), turns: [] };
      conversations.set(conversation.id, conversation);
      const previous = conversation.turns.at(-1);
      const turn = {
        ...mockAnswer(world, body.question),
        questionId: world.nextId(),
        standaloneQuestion: previous
          ? `${body.question} (about: ${previous.standaloneQuestion ?? previous.question})`
          : null,
      };
      conversation.turns.push({ ...turn, question: body.question, createdAt: timestamp() });
      if (turn.missingPart || (turn.declineReason && isGapReason(turn.declineReason))) {
        const known = world.gaps.find((g) => g.question === body.question);
        if (known) {
          known.timesAsked += 1;
          known.lastAskedAt = timestamp();
        } else {
          world.gaps.unshift({
            question: body.question,
            missingPart: turn.missingPart,
            reason: 'not_covered',
            timesAsked: 1,
            lastAskedAt: timestamp(),
          });
        }
      }
      return { ...turn, conversationId: conversation.id };
    },
    getConversation: ({ params }) => {
      const conversation = found(conversations.get(params.id!), 'Conversation');
      return {
        id: conversation.id,
        turns: conversation.turns.map((turn) => ({
          ...turn,
          citations: turn.citations.map((c) => ({
            ...c,
            updatedSince: headOf(c.articleId).id !== c.versionId,
          })),
        })),
      };
    },
    listGaps: () => ({ items: scenario === 'empty' ? [] : world.gaps }),

    getStatus: () => ({
      llmConfigured,
      embeddingsPending: 0,
      changesProcessing: world.changes.filter((c) => c.status === 'processing').length,
      version: 'mock',
    }),
    health: () => ({ status: 'ok' }),
  };

  const routes = (Object.entries(API_ROUTES) as [RouteName, RouteContract][]).map(
    ([name, route]) => ({
      name,
      route,
      pattern: new RegExp(`^${route.path.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`),
    }),
  );

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  return async function mockFetch(url: string, init: RequestInit = {}): Promise<Response> {
    const { pathname, searchParams } = new URL(url, 'http://mock');
    const method = init.method ?? 'GET';
    const match = routes.find((r) => r.route.method === method && r.pattern.test(pathname));
    if (!match) return json(404, errorEnvelope('NOT_FOUND', 'No such route'));

    const slow = scenario === 'slow' ? 4_000 : match.name === 'ask' ? 3_000 : 200;
    await new Promise((resolve) => setTimeout(resolve, delayMs ?? slow));
    const due = jobs.filter((job) => job.at <= now());
    jobs = jobs.filter((job) => job.at > now());
    due.forEach((job) => job.run());

    try {
      // Bodies are validated with the contract schema, exactly like the API does.
      const body = match.route.body?.safeParse(JSON.parse((init.body as string) ?? '{}'));
      if (body && !body.success) throw new MockError('VALIDATION_ERROR', body.error.message);
      const handler = handlers[match.name] as (request: Request<RouteName>) => unknown;
      const result = handler({
        params: Object.fromEntries(
          Object.entries(match.pattern.exec(pathname)?.groups ?? {}).map(([key, value]) => [
            key,
            decodeURIComponent(value),
          ]),
        ),
        query: Object.fromEntries(searchParams),
        body: body?.data as never,
      });
      return json(match.route.successStatus, result);
    } catch (error) {
      if (!(error instanceof MockError)) throw error;
      return json(
        ERROR_HTTP_STATUS[error.code],
        errorEnvelope(error.code, error.message, error.details),
      );
    }
  };
}
