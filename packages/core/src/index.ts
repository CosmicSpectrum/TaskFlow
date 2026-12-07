import { PACKAGE_NAME as DB_PACKAGE } from '@kb/db';
import { PACKAGE_NAME as SHARED_PACKAGE } from '@kb/shared';

/** Placeholder: domain and AI modules land here in step 0e. */
export const PACKAGE_NAME = '@kb/core';

/** Workspace packages this package builds on (proves the workspace wiring). */
export const DEPENDS_ON = [DB_PACKAGE, SHARED_PACKAGE] as const;
