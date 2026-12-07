import { PACKAGE_NAME as CORE_PACKAGE } from '@kb/core';

/** Placeholder: the eval runner lands here in Wave 2. */
export const PACKAGE_NAME = '@kb/eval';

/** Workspace packages the eval builds on (proves the workspace wiring). */
export const DEPENDS_ON = [CORE_PACKAGE] as const;
