import { z } from 'zod';

import { EMBEDDING_DIMENSIONS, LIMITS } from './limits.ts';

/**
 * Environment configuration for api, worker, eval and core. One entry per variable in
 * `.env.example`, with the same defaults. Parse once at startup with `parseConfig(process.env)`.
 * Empty values (`GOOGLE_API_KEY=`) count as unset. Never import this into the browser bundle's
 * runtime paths: it describes secrets (the schema itself contains none).
 */

const positiveInt = z.coerce.number().int().positive();
/** Optional sampling temperature (C11): unset = the provider's default, which is recommended. */
const optionalTemperature = z.coerce.number().min(0).max(2).optional();

/**
 * How much a model may think before it replies (C20). `default` = send nothing, so the provider
 * default applies. Gemini 3+ gets the level itself; older Gemini models get a token budget.
 */
export const THINKING_LEVELS = ['default', 'minimal', 'low', 'medium', 'high'] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
/** Optional per-task thinking level (C20): unset = the task's code default (`TASK_THINKING_DEFAULTS`). */
const optionalThinkingLevel = z.enum(THINKING_LEVELS).optional();

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;

/** Supported LLM providers. Only Google (Gemini) is wired up in v1; others are an env change later (D4). */
export const LLM_PROVIDERS = ['google'] as const;

export const ConfigSchema = z.object({
  // --- LLM provider (D4)
  LLM_PROVIDER: z.enum(LLM_PROVIDERS).default('google'),
  /** Optional: the app boots without it; AI features report LLM_NOT_CONFIGURED (D14). */
  GOOGLE_API_KEY: z.string().optional(),

  // --- Models per task (D4)
  MODEL_EMBEDDINGS: z.string().default('gemini-embedding-001'),
  /** Must equal the vector column size in the migrations (768); anything else fails at startup. */
  EMBEDDING_DIMENSIONS: positiveInt
    .default(EMBEDDING_DIMENSIONS)
    .refine((n) => n === EMBEDDING_DIMENSIONS, {
      message: `EMBEDDING_DIMENSIONS must be ${EMBEDDING_DIMENSIONS} to match the database vector columns; changing it requires a new migration`,
    }),
  MODEL_ANSWER: z.string().default('gemini-3.8-flash'),
  MODEL_SCREEN: z.string().default('gemini-3.5-flash-lite'),
  MODEL_DRAFT: z.string().default('gemini-4-hydrogen'),
  MODEL_JUDGE: z.string().default('gemini-4-hydrogen'),
  // Per-model temperature (C11). Unset = not passed to the provider at all.
  MODEL_ANSWER_TEMPERATURE: optionalTemperature,
  MODEL_SCREEN_TEMPERATURE: optionalTemperature,
  MODEL_DRAFT_TEMPERATURE: optionalTemperature,
  MODEL_JUDGE_TEMPERATURE: optionalTemperature,
  // Per-task thinking level (C20). Unset = the task's code default in core's `llm/tasks.ts`.
  THINKING_LEVEL_ANSWER: optionalThinkingLevel,
  THINKING_LEVEL_REWRITE: optionalThinkingLevel,
  THINKING_LEVEL_GRADE: optionalThinkingLevel,
  THINKING_LEVEL_VERIFY: optionalThinkingLevel,
  THINKING_LEVEL_REVERIFY: optionalThinkingLevel,
  THINKING_LEVEL_NORMALIZE: optionalThinkingLevel,
  THINKING_LEVEL_SCREEN: optionalThinkingLevel,
  THINKING_LEVEL_PLAN: optionalThinkingLevel,
  THINKING_LEVEL_DRAFT: optionalThinkingLevel,
  THINKING_LEVEL_COMPLIANCE: optionalThinkingLevel,
  THINKING_LEVEL_LESSON: optionalThinkingLevel,
  THINKING_LEVEL_JUDGE: optionalThinkingLevel,

  // --- Database (D2, D12)
  DATABASE_URL: z.url().default('postgres://kb:kb@localhost:5432/knowledge_brain'),
  EVAL_DATABASE_URL: z.url().default('postgres://kb:kb@localhost:5432/knowledge_brain_eval'),

  // --- Network (D5). Containers set HOST=0.0.0.0; the local default only listens on loopback.
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  API_PORT: positiveInt.default(3000),
  CHANGELOG_MOCK_PORT: positiveInt.default(4000),

  // --- API (D14)
  WEB_ORIGIN: z.url().default('http://localhost:5173'),
  RATE_LIMIT_ASK_PER_MIN: positiveInt.default(10),
  RATE_LIMIT_CHANGES_PER_MIN: positiveInt.default(5),
  RATE_LIMIT_DEFAULT_PER_MIN: positiveInt.default(300),
  /**
   * Reverse proxies in front of the api, trusted for the client IP (see `buildApp`). 1 = nginx in
   * docker compose (or the Vite dev proxy): the client IP for rate limits comes from the last
   * X-Forwarded-For entry it appends. 0 = no proxy: use the socket address.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(1),

  // --- Chat context window (D7)
  CHAT_HISTORY_TURNS: z.coerce.number().int().min(0).default(3),
  CHAT_HISTORY_MAX_TOKENS: positiveInt.default(1500),
  CHAT_ANSWER_TRUNCATE_CHARS: positiveInt.default(600),
  QUESTION_MAX_CHARS: positiveInt.default(LIMITS.questionMaxChars),

  // --- Change intake and jobs (D5, D8)
  CHANGELOG_FEED_URL: z.url().default('http://localhost:4000'),
  FEED_POLL_CRON: z.string().trim().min(1).default('* * * * *'),
  /** 0 = the mock feed releases every change at once. */
  FEED_RELEASE_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(60),
  WORKER_CONCURRENCY: positiveInt.default(2),

  // --- Seed data (@kb/db seed). Unset → the repository's `data/` directory.
  DATA_DIR: z.string().optional(),

  // --- Observability (D16)
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  LANGSMITH_TRACING: z.stringbool().default(false),
  LANGSMITH_API_KEY: z.string().optional(),
});

export type Config = z.infer<typeof ConfigSchema>;

/** Parses environment variables; empty strings count as unset. Throws a readable error when invalid. */
export function parseConfig(env: Record<string, string | undefined>): Config {
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== undefined && value.trim() !== ''),
  );
  const result = ConfigSchema.safeParse(cleaned);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/** True when the configured provider has an API key (AI features available). */
export function isLlmConfigured(config: Pick<Config, 'LLM_PROVIDER' | 'GOOGLE_API_KEY'>): boolean {
  switch (config.LLM_PROVIDER) {
    case 'google':
      return config.GOOGLE_API_KEY !== undefined && config.GOOGLE_API_KEY !== '';
  }
}
