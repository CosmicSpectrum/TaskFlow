import { readFileSync } from 'node:fs';

import type { Db } from '@kb/db';
import { describe, expect, it } from 'vitest';

import { buildChangeGraph } from '../../src/changes/graph.ts';
import { createTestDeps } from '../../src/testing/index.ts';
import { TraceRecorder } from '../../src/trace/index.ts';

describe('change graph diagram', () => {
  it('matches the Mermaid diagram in the README', async () => {
    const deps = createTestDeps({ db: {} as Db });
    const graph = await buildChangeGraph(deps, new TraceRecorder()).getGraphAsync();
    const readme = readFileSync(new URL('../../src/changes/README.md', import.meta.url), 'utf8');
    expect(readme).toContain(graph.drawMermaid());
  });
});
