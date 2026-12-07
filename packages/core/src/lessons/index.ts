/**
 * Learning loop (owner: B4, `core/lessons/`), D10 + C5 + C6. Model calls go through
 * `invokeStructuredModel` (one retry of an unusable reply).
 */
import type { RunnableConfig } from '@langchain/core/runnables';
import { articleVersions, lessonSources, productChanges, proposals, reviewLessons } from '@kb/db';
import { and, asc, eq, inArray, isNotNull, sql } from '@kb/db/orm';
import {
  type AppliedLesson,
  type ArticleCategory,
  CHANGE_TYPES,
  type ChangeType,
  type LessonFeedbackKind,
  type ProposalEdit,
  type ProposedContent,
} from '@kb/shared';
import type { z } from 'zod';

import {
  UnusableModelOutputError,
  invokeStructuredModel,
} from '../changes/structured-model-call.ts';
import type { CoreDeps } from '../deps.ts';
import { LlmNotConfiguredError, NotFoundError } from '../errors.ts';
import { isValidEmbedding } from '../llm/embeddings.ts';
import { embedQueries } from '../retrieval/hybrid.ts';
import { ComplianceSchema, compliancePrompt } from './prompts/compliance.ts';
import { LessonSchema, type LessonPromptInput, lessonPrompt } from './prompts/lesson.ts';

/** Lessons injected into the plan and draft prompts per change (D10: top ~5). */
export const MAX_APPLIED_LESSONS = 5;

/**
 * The `extract-lesson` job: distills a rejection reason or a reviewer's edit (diff between proposed and
 * published content) into ONE general imperative rule scoped to the change's type, or decides "no
 * lesson" for case-specific feedback. Stores it with an embedding (document task type) and links it via
 * `lesson_sources` (kind). Returns the lesson id, or null when no lesson was created (also when the
 * model's reply was unusable twice: logged, and the job is not retried for it).
 * Specs: learning-loop.feature "A lesson records where it came from" (deterministic, scripted
 * extractor); `@llm` scenarios "A rejection becomes a general reviewer lesson", "Case-specific feedback
 * produces no lesson".
 */
export async function extractLesson(
  deps: CoreDeps,
  input: { proposalId: string; kind: LessonFeedbackKind },
): Promise<{ lessonId: string | null }> {
  const log = deps.logger.child({ proposalId: input.proposalId, kind: input.kind });
  const [row] = await deps.db
    .select({ proposal: proposals, change: productChanges })
    .from(proposals)
    .innerJoin(productChanges, eq(productChanges.id, proposals.changeId))
    .where(eq(proposals.id, input.proposalId));
  if (!row) throw new NotFoundError('proposal', input.proposalId);
  const { proposal, change } = row;

  // A job retried after its insert committed must not create a second lesson.
  const [existing] = await deps.db
    .select({ lessonId: lessonSources.lessonId })
    .from(lessonSources)
    .where(and(eq(lessonSources.proposalId, proposal.id), eq(lessonSources.kind, input.kind)));
  if (existing) return { lessonId: existing.lessonId };

  const feedback = await loadReviewerFeedback(deps, proposal, input.kind);
  if (!feedback) {
    log.info('no usable reviewer feedback: no lesson');
    return { lessonId: null };
  }
  if (!deps.models.configured) throw new LlmNotConfiguredError('lesson');

  const articleTitle = await loadProposalArticleTitle(deps, proposal);
  let output: z.infer<typeof LessonSchema>;
  try {
    output = await invokeStructuredModel(deps, {
      task: 'lesson',
      schema: LessonSchema,
      outputName: 'lesson',
      prompt: lessonPrompt({
        change: {
          changeType: change.changeType ?? 'update',
          text: change.title ? `${change.title}\n\n${change.description}` : change.description,
        },
        proposal: {
          type: proposal.type,
          articleTitle,
          rationale: proposal.rationale,
          edits: proposal.edits,
        },
        feedback,
      }),
    });
  } catch (error) {
    if (!(error instanceof UnusableModelOutputError)) throw error;
    log.warn({ err: error }, 'lesson reply unusable: no lesson');
    return { lessonId: null };
  }

  const rule = output.rule.trim();
  if (output.noLesson || rule === '') {
    log.info({ explanation: output.explanation }, 'feedback is case-specific: no lesson');
    return { lessonId: null };
  }
  // The lesson always applies to the type of change it was learned from (plus any the model adds).
  const ownType = change.changeType ? [change.changeType] : [];
  const scope: ChangeType[] = [...new Set([...ownType, ...output.scope])];
  if (scope.length === 0) scope.push(...CHANGE_TYPES);

  const [embedding] = await deps.models.embeddings('document').embedDocuments([rule]);
  if (!isValidEmbedding(embedding)) {
    // Without an embedding the lesson could never be retrieved; fail so the job retries.
    throw new Error('lesson embedding is empty or invalid');
  }

  const lessonId = await deps.db.transaction(async (tx) => {
    // Two runs for the same feedback (a retried job racing the first) queue on the proposal row and
    // the second finds the first one's lesson.
    await tx
      .select({ id: proposals.id })
      .from(proposals)
      .where(eq(proposals.id, proposal.id))
      .for('update');
    const [already] = await tx
      .select({ lessonId: lessonSources.lessonId })
      .from(lessonSources)
      .where(and(eq(lessonSources.proposalId, proposal.id), eq(lessonSources.kind, input.kind)));
    if (already) return already.lessonId;

    const [lesson] = await tx
      .insert(reviewLessons)
      .values({ rule, scope, embedding })
      .returning({ id: reviewLessons.id });
    if (!lesson) throw new Error('inserting the lesson returned no row');
    await tx
      .insert(lessonSources)
      .values({ lessonId: lesson.id, proposalId: proposal.id, kind: input.kind });
    return lesson.id;
  });
  log.info({ lessonId, rule, scope }, 'reviewer lesson created');
  return { lessonId };
}

type ProposalRow = typeof proposals.$inferSelect;

/**
 * The reviewer's feedback: the rejection reason, or the drafted vs published text of an
 * edit-and-accept. Null when there is nothing to learn from (C8: no reason, no lesson).
 */
async function loadReviewerFeedback(
  deps: CoreDeps,
  proposal: ProposalRow,
  kind: LessonFeedbackKind,
): Promise<LessonPromptInput['feedback'] | null> {
  const reason = proposal.reviewReason?.trim() || null;
  if (kind === 'rejected') return reason ? { kind, reason } : null;

  if (!proposal.proposed || !proposal.resultingVersionId) return null;
  const [published] = await deps.db
    .select({ bodyMd: articleVersions.bodyMd, title: articleVersions.title })
    .from(articleVersions)
    .where(eq(articleVersions.id, proposal.resultingVersionId));
  if (!published) return null;
  return {
    kind,
    drafted: articleAsText(proposal.proposed),
    published: articleAsText(published),
    reason,
  };
}

/** An article's title and body as one Markdown text. */
function articleAsText(content: Pick<ProposedContent, 'title' | 'bodyMd'>): string {
  return `# ${content.title}\n\n${content.bodyMd}`;
}

/** Title of the proposal's article: the drafted one, else the base version's. */
async function loadProposalArticleTitle(
  deps: CoreDeps,
  proposal: ProposalRow,
): Promise<string | null> {
  if (proposal.proposed) return proposal.proposed.title;
  if (!proposal.baseVersionId) return null;
  const [base] = await deps.db
    .select({ title: articleVersions.title })
    .from(articleVersions)
    .where(eq(articleVersions.id, proposal.baseVersionId));
  return base?.title ?? null;
}

/** A lesson retrieved for a change. */
export interface RetrievedLesson {
  id: string;
  rule: string;
  /** Cosine similarity to the change text (higher is more relevant). */
  similarity: number;
}

/**
 * Once per change, right after normalize (C6): active lessons whose `scope` contains `changeType`,
 * ranked by vector similarity of their embedding to `text` (the normalized change; query task type),
 * top `k` (default `MAX_APPLIED_LESSONS`). No other filter (not by category or proposal type).
 * Without a usable query embedding, returns [] (lessons are optional context).
 * Specs: learning-loop.feature "Lessons are filtered by change type only", "Only the most relevant
 * lessons are applied", "Relevant lessons are given to drafting and recorded on the proposals".
 */
export async function retrieveLessons(
  deps: CoreDeps,
  input: { changeType: ChangeType; text: string; k?: number },
): Promise<RetrievedLesson[]> {
  const k = input.k ?? MAX_APPLIED_LESSONS;
  const [embedding] = await embedQueries(deps, [input.text]);
  if (!embedding) return [];

  const distance = sql<number>`${reviewLessons.embedding} <=> ${JSON.stringify(embedding)}::vector`;
  const rows = await deps.db.transaction(async (tx) => {
    // The scope filter runs after the HNSW scan; iterative scans keep going until k rows pass it.
    await tx.execute(sql`SELECT set_config('hnsw.iterative_scan', 'strict_order', true)`);
    return tx
      .select({ id: reviewLessons.id, rule: reviewLessons.rule, distance })
      .from(reviewLessons)
      .where(
        and(
          eq(reviewLessons.status, 'active'),
          isNotNull(reviewLessons.embedding),
          sql`${reviewLessons.scope} @> ARRAY[${input.changeType}]::change_type[]`,
        ),
      )
      .orderBy(distance, asc(reviewLessons.id))
      .limit(k);
  });
  return rows.map((row) => ({ id: row.id, rule: row.rule, similarity: 1 - Number(row.distance) }));
}

/**
 * Lessons applied earlier, in the order `retrieveLessons` ranks them for `text` (most similar first),
 * so a regenerated proposal numbers them (#1, #2, …) like the original did. Lessons disabled since
 * then are kept: they were applied. Without a query embedding, oldest first.
 */
export async function rankLessons(
  deps: CoreDeps,
  input: { lessonIds: readonly string[]; text: string },
): Promise<AppliedLesson[]> {
  if (input.lessonIds.length === 0) return [];
  const [embedding] = await embedQueries(deps, [input.text]);
  const order = embedding
    ? [sql`${reviewLessons.embedding} <=> ${JSON.stringify(embedding)}::vector`]
    : [asc(reviewLessons.createdAt)];
  return deps.db
    .select({ id: reviewLessons.id, rule: reviewLessons.rule })
    .from(reviewLessons)
    .where(inArray(reviewLessons.id, [...input.lessonIds]))
    .orderBy(...order, asc(reviewLessons.id));
}

/** A draft as seen by the compliance check. */
export interface DraftForCompliance {
  type: 'create' | 'update' | 'archive';
  articleId: string | null;
  /** Title and category of the target article (update, archive), so the judge knows which it is. */
  article: { title: string; category: ArticleCategory } | null;
  edits: readonly ProposalEdit[];
  proposed: ProposedContent | null;
  rationale: string;
}

interface ComplianceResult {
  /** True when the draft follows every applied lesson. */
  compliant: boolean;
  /** Lessons the draft breaks, with the judge's explanation (fed back into the one regeneration). */
  violations: { lessonId: string; explanation: string }[];
}

/**
 * Flash-lite judge (task `compliance`) in the validation step (D10): does the draft break any applied
 * lesson? The change graph regenerates once naming the violated lessons; if the second draft still
 * violates, the proposal is saved with a `lesson_conflict` warning "may conflict with lesson #N" (C5).
 * `config` carries a trace step's callbacks so token usage is recorded.
 * @throws UnusableModelOutputError when the judge's reply is unusable twice (the caller decides).
 * Specs: learning-loop.feature "A draft that breaks an applied lesson is regenerated once", "A draft
 * that still breaks a lesson is saved with a visible warning".
 */
export async function checkCompliance(
  deps: CoreDeps,
  input: { draft: DraftForCompliance; lessons: readonly Pick<RetrievedLesson, 'id' | 'rule'>[] },
  config?: RunnableConfig,
): Promise<ComplianceResult> {
  if (input.lessons.length === 0) return { compliant: true, violations: [] };
  const output = await invokeStructuredModel(deps, {
    task: 'compliance',
    schema: ComplianceSchema,
    outputName: 'compliance',
    prompt: compliancePrompt({
      lessons: input.lessons,
      draft: formatDraftForCompliance(input.draft),
    }),
    ...(config ? { config } : {}),
  });

  // The judge names lessons by their number in the prompt (#1 = lessons[0]); unknown numbers are ignored.
  const violations: ComplianceResult['violations'] = [];
  for (const violation of output.violations) {
    const lesson = input.lessons[violation.lesson - 1];
    if (lesson && !violations.some((v) => v.lessonId === lesson.id)) {
      violations.push({ lessonId: lesson.id, explanation: violation.explanation });
    }
  }
  return { compliant: violations.length === 0, violations };
}

/**
 * The draft as text for the judge: the target article and the edits of an update, the full text of a
 * new article, the target and rationale of an archive.
 */
export function formatDraftForCompliance(draft: DraftForCompliance): string {
  const target = draft.article
    ? `${draft.articleId ?? 'article'} "${draft.article.title}" (${draft.article.category})`
    : (draft.articleId ?? 'a new article');
  if (draft.type === 'update') {
    const edits = draft.edits.map(
      (e, i) => `Edit ${i + 1}: replace "${e.find}" with "${e.replace}" (${e.reason})`,
    );
    return `Update of ${target}.\n${edits.join('\n')}`;
  }
  if (draft.type === 'create' && draft.proposed) {
    return `New article "${draft.proposed.title}" (${draft.proposed.category}).\n\n${draft.proposed.bodyMd}`;
  }
  return `Archive ${target}. Rationale: ${draft.rationale}`;
}
