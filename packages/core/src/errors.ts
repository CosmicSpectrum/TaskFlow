import type {
  ErrorCode,
  NotPendingErrorDetails,
  OutdatedErrorDetails,
  ProposalStatus,
} from '@kb/shared';

/**
 * Domain errors thrown by `@kb/core`. Each carries the `@kb/shared` error code it maps to, so the API
 * turns any `CoreError` into an `ErrorEnvelope` with `ERROR_HTTP_STATUS[error.code]` and
 * `error.details` without knowing the individual classes.
 */
export abstract class CoreError extends Error {
  abstract readonly code: ErrorCode;
  /** Code-specific details (see the `*ErrorDetailsSchema` exports of `@kb/shared`). */
  readonly details: unknown = undefined;
}

/** True for any domain error with an API error code. */
export function isCoreError(error: unknown): error is CoreError {
  return error instanceof CoreError;
}

/** Entities that can be looked up by id. */
export type EntityKind =
  'article' | 'version' | 'proposal' | 'change' | 'conversation' | 'lesson' | 'question';

/** 404: the entity does not exist. */
export class NotFoundError extends CoreError {
  readonly code = 'NOT_FOUND' as const;
  readonly entity: EntityKind;
  readonly id: string;

  constructor(entity: EntityKind, id: string) {
    super(`${entity} ${id} not found`);
    this.name = 'NotFoundError';
    this.entity = entity;
    this.id = id;
  }
}

/**
 * 409 OUTDATED (D6): a write (manual edit, archive, rollback, accept) was based on a version that is no
 * longer the article's current one. Never a silent merge.
 */
export class OutdatedError extends CoreError {
  readonly code = 'OUTDATED' as const;
  override readonly details: OutdatedErrorDetails;

  constructor(articleId: string, details: OutdatedErrorDetails) {
    super(
      `${articleId} has changed since version ${details.baseVersionId}: it is now at version ${details.currentVersionNo}`,
    );
    this.name = 'OutdatedError';
    this.details = details;
  }
}

/** 409 NOT_PENDING (C8): the proposal was already accepted, rejected or superseded. */
export class NotPendingError extends CoreError {
  readonly code = 'NOT_PENDING' as const;
  override readonly details: NotPendingErrorDetails;

  constructor(proposalId: string, status: ProposalStatus) {
    super(`Proposal ${proposalId} is ${status}, not pending`);
    this.name = 'NotPendingError';
    this.details = { status };
  }
}

/**
 * 503 LLM_NOT_CONFIGURED (D14): an AI task was requested but no LLM API key is set. The app boots
 * and every non-AI feature works without a key.
 */
export class LlmNotConfiguredError extends CoreError {
  readonly code = 'LLM_NOT_CONFIGURED' as const;

  constructor(task?: string) {
    super(
      task === undefined
        ? 'LLM not configured: set GOOGLE_API_KEY to enable AI features'
        : `LLM not configured: set GOOGLE_API_KEY to enable AI features (requested task: ${task})`,
    );
    this.name = 'LlmNotConfiguredError';
  }
}

/** Wave 1 builders that own the stubbed core modules (docs/build-plan.md). */
export type Builder =
  'B1 (core/kb)' | 'B2 (core/answer)' | 'B3 (core/intake)' | 'B4 (core/changes, core/lessons)';

/**
 * Thrown by Wave 0 stubs. Not a `CoreError`: it is a programming error and maps to 500 INTERNAL.
 */
export class NotImplementedError extends Error {
  readonly owner: Builder;

  constructor(what: string, owner: Builder) {
    super(`${what} is not implemented yet (owner: ${owner})`);
    this.name = 'NotImplementedError';
    this.owner = owner;
  }
}
