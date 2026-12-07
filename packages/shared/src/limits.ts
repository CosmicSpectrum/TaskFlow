/**
 * Input limits enforced by the request schemas (D14: zod on every route + body limits).
 * Values marked "env" are defaults that can be overridden through config (see `config.ts`).
 */
export const LIMITS = {
  /** Default max question length (env QUESTION_MAX_CHARS). */
  questionMaxChars: 1000,
  /** Article title. */
  titleMaxChars: 200,
  /** Article body (Markdown). Seed articles are ~1,200 characters. */
  bodyMaxChars: 50_000,
  /** Tags per article and characters per tag. */
  tagsMax: 20,
  tagMaxChars: 50,
  /** Free-text person name (author, reviewer); there is no auth in the MVP. */
  personNameMaxChars: 100,
  /** Version note (manual edit, archive, rollback). */
  noteMaxChars: 1000,
  /** Reviewer reason on accept / reject. */
  reasonMaxChars: 2000,
  /** Manually submitted product change text. */
  changeTextMaxChars: 5000,
  /** Library search query. */
  searchQueryMaxChars: 200,
  /** Default and maximum page size for paginated lists. */
  defaultPageSize: 20,
  maxPageSize: 100,
} as const;

/** Dimension of every embedding column. Must equal env EMBEDDING_DIMENSIONS and the DB migration. */
export const EMBEDDING_DIMENSIONS = 768;
