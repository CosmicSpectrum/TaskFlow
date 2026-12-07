import { PACKAGE_NAME as CORE_PACKAGE } from '@kb/core';

/** Placeholder: the worker entrypoint lands here in step 0f / Wave 1. */
export const PACKAGE_NAME = '@kb/worker';

/** Workspace packages this app builds on (proves the workspace wiring). */
export const DEPENDS_ON = [CORE_PACKAGE] as const;
