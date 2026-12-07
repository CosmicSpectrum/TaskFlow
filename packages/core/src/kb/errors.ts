import type { ValidationErrorDetails } from '@kb/shared';

import { CoreError } from '../errors.ts';

/**
 * 400 VALIDATION_ERROR for a rule the request schema cannot check on its own, because it depends on
 * the stored proposal.
 */
export class InvalidReviewError extends CoreError {
  readonly code = 'VALIDATION_ERROR' as const;
  override readonly details: ValidationErrorDetails;

  constructor(path: string, message: string) {
    super(message);
    this.name = 'InvalidReviewError';
    this.details = { issues: [{ path, message }] };
  }
}
