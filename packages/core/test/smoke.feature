Feature: Test toolchain smoke check
  Gherkin features run inside Vitest through vitest-cucumber.

  Scenario: The core package resolves its workspace dependencies
    Given the core package is loaded from source
    When I read the packages it depends on
    Then the list contains "@kb/db" and "@kb/shared"
