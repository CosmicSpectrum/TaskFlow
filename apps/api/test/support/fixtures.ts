/** Minimal values shaped like the `@kb/shared` response contracts. */
import type {
  ArticleDetail,
  ArticleVersion,
  AskResponse,
  ProductChange,
  Proposal,
} from '@kb/shared';

export const UUID = '3f0c2b9e-6a1d-4c8e-9b2f-1a2b3c4d5e6f';
export const OTHER_UUID = '9d8c7b6a-5e4f-4d3c-8b2a-1f0e9d8c7b6a';
const AT = '2026-12-07T12:00:00.000Z';

export const articleDetail: ArticleDetail = {
  id: 'kb-001',
  title: 'Boards basics',
  category: 'Boards',
  tags: ['onboarding'],
  url: null,
  status: 'active',
  currentVersion: { id: UUID, versionNo: 1 },
  createdAt: AT,
  updatedAt: AT,
  pendingProposals: 0,
  bodyMd: 'Create a board.',
  source: 'seed',
  author: 'seed',
  note: null,
};

export const articleVersion: ArticleVersion = {
  id: UUID,
  articleId: 'kb-001',
  versionNo: 1,
  title: 'Boards basics',
  category: 'Boards',
  tags: [],
  url: null,
  bodyMd: 'Create a board.',
  status: 'active',
  source: 'seed',
  proposalId: null,
  rolledBackFromVersionId: null,
  author: 'seed',
  note: null,
  createdAt: AT,
};

export const productChange: ProductChange = {
  id: UUID,
  source: 'manual',
  externalId: OTHER_UUID,
  title: null,
  changeType: null,
  plansAffected: [],
  description: 'Guests can now be invited on Basic.',
  publishedAt: AT,
  author: 'Dana',
  status: 'received',
  error: null,
  supersedes: null,
  proposalCounts: { pending: 0, accepted: 0, rejected: 0, superseded: 0 },
  createdAt: AT,
  updatedAt: AT,
};

export const proposal: Proposal = {
  id: UUID,
  type: 'create',
  status: 'pending',
  change: { id: OTHER_UUID, externalId: 'CHG-001', title: 'Guest access' },
  article: null,
  baseVersion: null,
  currentVersion: null,
  isOutdated: false,
  proposed: { title: 'Guests', category: 'Boards', tags: [], bodyMd: 'Invite guests.' },
  base: null,
  edits: [],
  rationale: 'No article covers this.',
  evidence: [{ source: 'change', quote: 'Guests can now be invited' }],
  appliedLessons: [],
  warnings: [],
  reviewer: null,
  reviewReason: null,
  reviewerEdited: false,
  reviewedAt: null,
  resultingVersionId: null,
  createdAt: AT,
  updatedAt: AT,
};

export const askResponse: AskResponse = {
  questionId: UUID,
  conversationId: OTHER_UUID,
  outcome: 'declined',
  answer: 'The knowledge base does not cover this.',
  missingPart: null,
  declineReason: 'not_covered',
  citations: [],
  standaloneQuestion: null,
};
