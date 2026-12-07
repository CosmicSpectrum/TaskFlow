import { PACKAGE_NAME as CORE_PACKAGE } from '@kb/core';

/** Placeholder: the api entrypoint lands here in step 0f / Wave 1. */
export const PACKAGE_NAME = '@kb/api';

/** Workspace packages this app builds on (proves the workspace wiring). */
export const DEPENDS_ON = [CORE_PACKAGE] as const;
