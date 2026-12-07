import { describeFeature, loadFeature } from '@amiceli/vitest-cucumber';
import { expect } from 'vitest';

import * as core from '../src/index.ts';

const feature = await loadFeature('./smoke.feature');

describeFeature(feature, ({ Scenario }) => {
  Scenario('The core package resolves its workspace dependencies', ({ Given, When, Then }) => {
    let loaded: typeof core | undefined;
    let dependsOn: readonly string[] = [];

    Given('the core package is loaded from source', () => {
      loaded = core;
      expect(loaded.PACKAGE_NAME).toBe('@kb/core');
    });

    When('I read the packages it depends on', () => {
      dependsOn = loaded?.DEPENDS_ON ?? [];
    });

    Then('the list contains "@kb/db" and "@kb/shared"', () => {
      expect(dependsOn).toEqual(['@kb/db', '@kb/shared']);
    });
  });
});
