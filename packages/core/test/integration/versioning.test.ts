import { articleVersions, articles, seedArticles } from '@kb/db';
import { eq } from '@kb/db/orm';
import { type TestDatabase, startTestDatabase } from '@kb/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { OutdatedError } from '../../src/errors.ts';
import { toOutdatedOnVersionConflict } from '../../src/kb/index.ts';
import { type TestDeps, createTestDeps, publishVersionFixture } from '../../src/testing/index.ts';

let testDb: TestDatabase;
let deps: TestDeps;

beforeAll(async () => {
  testDb = await startTestDatabase();
  await seedArticles(testDb.db);
  deps = createTestDeps({ db: testDb.db });
});

afterAll(async () => {
  await testDb?.stop();
});

async function currentVersion(articleId: string) {
  const [row] = await testDb.db
    .select({ id: articleVersions.id, versionNo: articleVersions.versionNo })
    .from(articles)
    .innerJoin(articleVersions, eq(articleVersions.id, articles.currentVersionId))
    .where(eq(articles.id, articleId));
  if (!row) throw new Error(`${articleId} missing`);
  return row;
}

describe('versioned write recipe', () => {
  it('lets one of two concurrent writes on the same base win; the other gets OUTDATED', async () => {
    const base = await currentVersion('kb-005');
    const results = await Promise.allSettled([
      publishVersionFixture(deps, { articleId: 'kb-005', baseVersionId: base.id, note: 'first' }),
      publishVersionFixture(deps, { articleId: 'kb-005', baseVersionId: base.id, note: 'second' }),
    ]);

    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    const error: unknown = lost[0]?.reason;
    expect(error).toBeInstanceOf(OutdatedError);
    expect((error as OutdatedError).details).toEqual({
      baseVersionId: base.id,
      currentVersionId: won[0]?.value.versionId,
      currentVersionNo: 2,
    });
    expect(await currentVersion('kb-005')).toEqual({ id: won[0]?.value.versionId, versionNo: 2 });
  });

  it('reports a duplicate version number as OUTDATED (safety net for writes without the lock)', async () => {
    const current = await currentVersion('kb-005');
    const [row] = await testDb.db
      .select()
      .from(articleVersions)
      .where(eq(articleVersions.id, current.id));
    if (!row) throw new Error('version missing');
    const duplicate = testDb.db
      .insert(articleVersions)
      .values({ ...row, id: undefined, createdAt: undefined });

    const error = await duplicate.then(
      () => null,
      (error: unknown) => toOutdatedOnVersionConflict(testDb.db, 'kb-005', row.id, error),
    );
    expect(error).toBeInstanceOf(OutdatedError);
    expect((error as OutdatedError).details).toMatchObject({ currentVersionNo: 2 });
  });
});
