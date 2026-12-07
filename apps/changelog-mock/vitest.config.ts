import { defineProject, mergeConfig } from 'vitest/config';

import { nodeProject } from '../../vitest.shared.ts';

export default mergeConfig(nodeProject, defineProject({ test: { name: 'changelog-mock' } }));
