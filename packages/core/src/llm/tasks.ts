import type { Config } from '@kb/shared';

/**
 * Every LLM call in core belongs to exactly one task; the task decides the model (D4). Switching a
 * model or provider is an env change. Table and rationale: `src/llm/README.md`.
 */
export const LLM_TASKS = [
  /** Answer graph: generate the cited answer. */
  'answer',
  /** Answer graph: rewrite a follow-up into a standalone question (only when there is history). */
  'rewrite',
  /** Answer graph: grade all retrieved chunks for relevance in one call. */
  'grade',
  /** Answer graph: LLM judge of the drafted answer (after the deterministic quote check). */
  'verify',
  /** Change graph: normalize a change (incl. free-text manual changes) into a structured change. */
  'normalize',
  /** Change graph: screen each candidate article (runs per article per change; dominates cost). */
  'screen',
  /** Change graph: plan the create / update / archive actions. */
  'plan',
  /** Change graph: draft each action (targeted find/replace edits or a new article). */
  'draft',
  /** Change graph: does a draft break an applied reviewer lesson? (D10, flash-lite judge). */
  'compliance',
  /** Learning loop: distill reviewer feedback into one general lesson. */
  'lesson',
  /** Eval: LLM judge of answer facts and proposal quality. */
  'judge',
] as const;
export type LlmTask = (typeof LLM_TASKS)[number];

/** Config keys holding a chat model name. */
export type ModelConfigKey = 'MODEL_ANSWER' | 'MODEL_SCREEN' | 'MODEL_DRAFT' | 'MODEL_JUDGE';

/** Which env model variable each task uses (D4, D7, D10). */
export const TASK_MODEL_KEY = {
  answer: 'MODEL_ANSWER',
  rewrite: 'MODEL_SCREEN',
  grade: 'MODEL_ANSWER',
  verify: 'MODEL_ANSWER',
  normalize: 'MODEL_DRAFT',
  screen: 'MODEL_SCREEN',
  plan: 'MODEL_DRAFT',
  draft: 'MODEL_DRAFT',
  compliance: 'MODEL_SCREEN',
  lesson: 'MODEL_DRAFT',
  judge: 'MODEL_JUDGE',
} as const satisfies Record<LlmTask, ModelConfigKey>;

/** The configured model name for a task. */
export function modelForTask(config: Pick<Config, ModelConfigKey>, task: LlmTask): string {
  return config[TASK_MODEL_KEY[task]];
}

/** Config keys holding the optional temperature of each chat model (C11). */
export type TemperatureConfigKey = `${ModelConfigKey}_TEMPERATURE`;

/**
 * The configured temperature for a task: the one next to the task's model variable (C11).
 * `undefined` = not configured, so the provider default applies.
 */
export function temperatureForTask(
  config: Pick<Config, TemperatureConfigKey>,
  task: LlmTask,
): number | undefined {
  return config[`${TASK_MODEL_KEY[task]}_TEMPERATURE`];
}
