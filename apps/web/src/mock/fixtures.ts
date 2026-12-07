/*
 * Sample world for mock mode: the 30 seed articles and four release notes from `data/`, plus a few
 * invented rows that show the remaining states. All shapes are the `@kb/shared` contract types.
 */
import type {
  AppliedLesson,
  ArticleCategory,
  ArticleVersion,
  GapListItem,
  ProductChange,
  Proposal,
  ProposalEdit,
  ProposedContent,
  Trace,
} from '@kb/shared';

import seedArticles from '../../../../data/taskflow-kb-articles.json';

/** Readable, valid v4-shaped uuids: `uuid(1, 24)` is the first version of kb-024, and so on. */
export const uuid = (group: number, n: number) =>
  `00000000-0000-4000-8${String(group).padStart(3, '0')}-${String(n).padStart(12, '0')}`;

export interface StoredProposal extends Omit<
  Proposal,
  'currentVersion' | 'isOutdated' | 'article'
> {
  articleId: string | null;
  trace: Trace;
}

export interface World {
  /** Versions per article id, oldest first. */
  articles: Map<string, ArticleVersion[]>;
  changes: Omit<ProductChange, 'proposalCounts'>[];
  proposals: StoredProposal[];
  gaps: GapListItem[];
  nextId: () => string;
}

export function createWorld(now: number): World {
  const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  let counter = 0;
  const nextId = () => uuid(9, (counter += 1));

  const articles = new Map<string, ArticleVersion[]>(
    seedArticles.map((article, i) => [
      article.id,
      [
        {
          id: uuid(1, i + 1),
          articleId: article.id,
          versionNo: 1,
          title: article.title,
          category: article.category as ArticleCategory,
          tags: article.tags,
          url: article.url,
          bodyMd: article.body,
          status: 'active',
          source: 'seed',
          proposalId: null,
          rolledBackFromVersionId: null,
          author: 'Seed import',
          note: null,
          createdAt: new Date(`${article.updated_at}T09:00:00Z`).toISOString(),
        },
      ],
    ]),
  );

  const head = (id: string) => articles.get(id)!.at(-1)!;
  const contentOf = (id: string): ProposedContent => {
    const { title, category, tags, bodyMd } = head(id);
    return { title, category, tags, bodyMd };
  };
  const addVersion = (id: string, patch: Partial<ArticleVersion>) => {
    const previous = head(id);
    articles.get(id)!.push({
      ...previous,
      id: uuid(2, (counter += 1)),
      versionNo: previous.versionNo + 1,
      source: 'manual',
      proposalId: null,
      note: null,
      ...patch,
    });
    return head(id);
  };

  const changeDefaults = {
    source: 'feed',
    author: null,
    error: null,
    supersedes: null,
    plansAffected: [] as string[],
    status: 'proposed',
  } as const;
  const change = (
    n: number,
    hours: number,
    fields: Pick<ProductChange, 'title' | 'changeType' | 'description'> & Partial<ProductChange>,
  ): World['changes'][number] => ({
    ...changeDefaults,
    id: uuid(3, n),
    externalId: `CHG-00${n}`,
    publishedAt: ago(hours),
    createdAt: ago(hours),
    updatedAt: ago(hours),
    ...fields,
  });

  const chg1 = change(1, 100, {
    title: 'Higher monthly automation limits',
    changeType: 'update',
    plansAffected: ['Standard', 'Pro'],
    description:
      'Starting December 1, 2026, monthly automation and integration action limits are increasing. Standard plan: from 250 to 1,000 actions per month. Pro plan: from 25,000 to 50,000 actions per month.',
  });
  const chg2 = change(2, 52, {
    title: 'New: Automation Run History',
    changeType: 'new_feature',
    plansAffected: ['Standard', 'Pro', 'Enterprise'],
    description:
      'Every board now has an Automation Run History. It lists every automation run on the board, including runs that failed or made no changes. Failed runs can be retried with one click.',
  });
  const chg3 = change(3, 6, {
    title: 'Classic Gantt view retired; dependencies move to Timeline view',
    changeType: 'deprecation',
    plansAffected: ['Pro', 'Enterprise'],
    description:
      'The Classic Gantt view will be retired on January 15, 2027. Dependencies, critical path, and baselines are now available in Timeline view. Exporting the chart as a PDF or image is not yet available in Timeline view.',
  });
  const chg4 = change(4, 28, {
    title: 'Correction: Standard plan automation limit',
    changeType: 'update',
    plansAffected: ['Standard'],
    description:
      'Correction to the November 16 announcement (CHG-001): starting December 1, 2026, the Standard plan limit rises to 1,500 automation and integration actions per month, not 1,000.',
    supersedes: { id: chg1.id, externalId: chg1.externalId, title: chg1.title },
  });
  const manual = change(5, 3, {
    source: 'manual',
    externalId: uuid(3, 105),
    title: 'The 2024 guest-sharing article is obsolete',
    changeType: 'deprecation',
    author: 'Dana Weiss',
    description: 'Guests can now edit assigned items, so the old view-only article is wrong.',
  });
  const noImpact = change(6, 30, {
    title: 'Faster board loading',
    changeType: 'update',
    description: 'Boards with more than 5,000 items now load twice as fast.',
    status: 'no_impact',
  });
  const failed = change(7, 4, {
    title: 'Slack notifications can target channels',
    changeType: 'new_feature',
    description: 'Automations can now post to a chosen Slack channel.',
    status: 'failed',
    error: 'The model request timed out after 3 attempts.',
  });
  const changes = [chg3, manual, failed, chg4, noImpact, chg2, chg1];

  const lessons: AppliedLesson[] = [
    {
      id: uuid(4, 1),
      rule: 'When a plan limit changes, check every article that quotes plan numbers.',
    },
    {
      id: uuid(4, 2),
      rule: 'Quote figures exactly as written in the release note; never round or estimate.',
    },
  ];

  const trace: Trace = [
    {
      name: 'normalize',
      startedAt: ago(28),
      latencyMs: 640,
      model: 'gemini-3.5-flash-lite',
      inputTokens: 520,
      outputTokens: 140,
      output: { features: ['automation limits'], searchQueries: ['automation action limit'] },
    },
    {
      name: 'candidates',
      startedAt: ago(28),
      latencyMs: 90,
      output: ['kb-024', 'kb-025', 'kb-030', 'kb-021'],
    },
    {
      name: 'screen:kb-024',
      startedAt: ago(28),
      latencyMs: 720,
      model: 'gemini-3.5-flash-lite',
      inputTokens: 900,
      outputTokens: 60,
      output: { affected: true, how: 'contradicts', reason: 'Still lists 250 and 25,000.' },
    },
    {
      name: 'screen:kb-021',
      startedAt: ago(28),
      latencyMs: 610,
      model: 'gemini-3.5-flash-lite',
      inputTokens: 800,
      outputTokens: 40,
      output: { affected: false, reason: 'Introduces automations without quoting limits.' },
    },
    {
      name: 'draft:kb-024',
      startedAt: ago(28),
      latencyMs: 3400,
      model: 'gemini-4-hydrogen',
      inputTokens: 2100,
      outputTokens: 380,
      thinkingTokens: 1900,
      output: { edits: 2 },
    },
  ];

  const proposals: StoredProposal[] = [];
  const propose = (
    n: number,
    hours: number,
    source: World['changes'][number],
    fields: Partial<StoredProposal> & Pick<StoredProposal, 'type' | 'rationale' | 'articleId'>,
    edits: ProposalEdit[] = [],
  ) => {
    const base = fields.articleId ? contentOf(fields.articleId) : null;
    const proposed =
      fields.type === 'update' && base
        ? {
            ...base,
            bodyMd: edits.reduce((body, e) => body.replace(e.find, e.replace), base.bodyMd),
          }
        : null;
    const current = fields.articleId ? head(fields.articleId) : null;
    proposals.push({
      id: uuid(5, n),
      status: 'pending',
      change: { id: source.id, externalId: source.externalId, title: source.title },
      baseVersion: current && { id: current.id, versionNo: current.versionNo },
      proposed,
      base,
      edits,
      evidence: [{ source: 'change', quote: source.description }],
      appliedLessons: [],
      warnings: [],
      trace,
      reviewer: null,
      reviewReason: null,
      reviewerEdited: false,
      reviewedAt: null,
      resultingVersionId: null,
      createdAt: ago(hours),
      updatedAt: ago(hours),
      ...fields,
    });
    return proposals.at(-1)!;
  };

  propose(
    1,
    27,
    chg4,
    {
      type: 'update',
      articleId: 'kb-024',
      rationale:
        'CHG-004 corrects the Standard limit announced in CHG-001, and CHG-001 raises Pro to 50,000. The article still lists 250 and 25,000.',
      evidence: [
        {
          source: 'change',
          quote:
            'the Standard plan limit rises to 1,500 automation and integration actions per month, not 1,000.',
        },
        {
          source: 'article',
          articleId: 'kb-024',
          quote: '**Standard:** 250 actions per month',
        },
      ],
      appliedLessons: lessons,
    },
    [
      {
        find: '**Standard:** 250 actions per month',
        replace: '**Standard:** 1,500 actions per month',
        reason: 'Standard limit raised from 250 to 1,500 per CHG-004, which corrects CHG-001.',
      },
      {
        find: '**Pro:** 25,000 actions per month',
        replace: '**Pro:** 50,000 actions per month',
        reason: 'Pro limit raised from 25,000 to 50,000 per CHG-001 (unchanged by CHG-004).',
      },
    ],
  );
  propose(
    2,
    26,
    chg4,
    {
      type: 'update',
      articleId: 'kb-025',
      rationale: 'The upgrade example quotes the old Standard and Pro limits.',
      appliedLessons: [lessons[0]!],
      warnings: [
        {
          kind: 'lesson_conflict',
          lessonId: lessons[1]!.id,
          message: 'The example rounds the new limits; the lesson asks for exact figures.',
        },
      ],
    },
    [
      {
        find: 'moving from Standard (250 actions) to Pro (25,000 actions)',
        replace: 'moving from Standard (1,500 actions) to Pro (50,000 actions)',
        reason: 'The example used the old limits.',
      },
    ],
  );
  propose(
    3,
    99,
    chg1,
    {
      type: 'update',
      articleId: 'kb-024',
      status: 'superseded',
      rationale: 'CHG-001 raises the Standard limit to 1,000.',
    },
    [
      {
        find: '**Standard:** 250 actions per month',
        replace: '**Standard:** 1,000 actions per month',
        reason: 'Standard limit raised per CHG-001.',
      },
    ],
  );
  propose(4, 51, chg2, {
    type: 'create',
    articleId: null,
    rationale: 'No article explains the new Run History, how to open it or how long it is kept.',
    proposed: {
      title: 'View and retry automation runs',
      category: 'Automations',
      tags: ['automations', 'run history', 'retry'],
      bodyMd:
        'Every board has an **Automation Run History** that lists each automation run, including runs that failed or made no changes.\n\n1. Open the board.\n2. Go to **Automate** > **Run history**.\n3. Select a failed run and click **Retry**.\n\nHistory is kept for 30 days on the Standard plan and 90 days on Pro and Enterprise.',
    },
  });
  propose(
    5,
    50,
    chg2,
    {
      type: 'update',
      articleId: 'kb-026',
      rationale:
        'The article says TaskFlow keeps no history of automation runs, which is now false.',
    },
    [
      {
        find: "TaskFlow doesn't keep a history of automation runs.",
        replace: 'Open **Automate** > **Run history** to see every run and retry failed ones.',
        reason: 'Run History now exists (CHG-002).',
      },
    ],
  );
  // A manual edit after the draft makes proposal 5 outdated.
  addVersion('kb-026', {
    author: 'Dana Weiss',
    note: 'Clarified the support contact line',
    createdAt: ago(20),
    bodyMd: head('kb-026').bodyMd.replace(
      'Still stuck? Contact support with the board link and the automation name.',
      'Still stuck? Contact support with the board link, the automation name and the time it should have run.',
    ),
  });

  propose(6, 3, manual, {
    type: 'archive',
    articleId: 'kb-009',
    rationale:
      'The 2024 article says guests are view-only. kb-008 is newer and says they can edit assigned items.',
  });

  const accepted = propose(
    7,
    5,
    chg3,
    {
      type: 'update',
      articleId: 'kb-018',
      status: 'accepted',
      rationale: 'Timeline view gains dependencies, but export is not available yet.',
      reviewer: 'Noa Cohen',
      reviewedAt: ago(2),
    },
    [
      {
        find: "**Note:** Timeline view doesn't show dependencies between items. To work with dependencies, use the Classic Gantt view (Pro and Enterprise).",
        replace:
          '**Note:** Dependencies, critical path and baselines are available in Timeline view on Pro and Enterprise. Exporting the chart as a PDF or image is not yet available in Timeline view.',
        reason: 'CHG-003 moves dependencies to Timeline view and says export is not available yet.',
      },
    ],
  );
  accepted.resultingVersionId = addVersion('kb-018', {
    bodyMd: accepted.proposed!.bodyMd,
    source: 'proposal',
    proposalId: accepted.id,
    author: 'Noa Cohen',
    createdAt: ago(2),
  }).id;

  propose(
    8,
    98,
    chg1,
    {
      type: 'update',
      articleId: 'kb-030',
      status: 'rejected',
      rationale: 'The plan comparison quotes the old automation limits.',
      reviewer: 'Noa Cohen',
      reviewReason: 'Wait for the correction: the Standard figure in this release note is wrong.',
      reviewedAt: ago(90),
    },
    [
      {
        find: 'integrations with 250 actions per month',
        replace: 'integrations with 1,000 actions per month',
        reason: 'Standard limit raised per CHG-001.',
      },
    ],
  );

  const gaps: GapListItem[] = [
    {
      question: 'Does TaskFlow integrate with Salesforce?',
      missingPart: null,
      reason: 'not_covered',
      timesAsked: 7,
      lastAskedAt: ago(1),
    },
    {
      question: 'How much is the Pro plan, and does it include SSO?',
      missingPart: 'Whether SSO is included',
      reason: 'not_covered',
      timesAsked: 3,
      lastAskedAt: ago(9),
    },
    {
      question: 'Can I schedule a board export every Monday?',
      missingPart: null,
      reason: 'verification_failed',
      timesAsked: 1,
      lastAskedAt: ago(31),
    },
  ];

  return { articles, changes, proposals, gaps, nextId };
}
