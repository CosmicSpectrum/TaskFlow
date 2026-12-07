Feature: Knowledge-base proposals from product changes
  For each product change, Knowledge Brain finds the affected articles and proposes to create,
  update or archive them. Updates are targeted find-and-replace edits with a reason per edit,
  applied by code. Every proposal shows its triggering change, a rationale and the version it
  was drafted against. Drafting knows today's date.

  Background:
    Given the knowledge base is seeded with the 30 TaskFlow articles at version 1
    And today is 2026-12-07

  @llm @demo
  Scenario: CHG-001 produces targeted updates for every article that repeats the old limits
    When CHG-001 "Higher monthly automation limits" is processed
    Then there are update proposals that change the limits like this:
      | article | Standard limit becomes | Pro limit becomes |
      | kb-023  | 1,000                  |                   |
      | kb-024  | 1,000                  | 50,000            |
      | kb-025  | 1,000                  | 50,000            |
      | kb-028  | 1,000                  | 50,000            |
      | kb-030  | 1,000                  | 50,000            |
    And each proposal shows CHG-001 as its trigger, a rationale, and the version it was drafted against
    And each edit replaces a short passage and gives its own reason
    And no edit changes the Enterprise limit of 250,000
    And the new limits are stated as current, because December 1, 2026 has passed

  @llm
  Scenario: Articles that mention automations but not the limits are left alone
    When CHG-001 is processed
    Then there is no proposal for kb-021, kb-027 or kb-029

  @llm
  Scenario: A new feature gets a new article and fixes to articles that say it doesn't exist
    When CHG-002 "New: Automation Run History" is processed
    Then there is a create proposal for an article about Automation Run History that says:
      | fact                                                                   |
      | it is opened from Automate > Run history                               |
      | it lists failed runs and runs that made no changes                     |
      | failed runs can be retried with one click                              |
      | history is kept 30 days on Standard and 90 days on Pro and Enterprise  |
    And there is an update proposal for kb-026 that removes "TaskFlow doesn't keep a history of automation runs"
    And there is an update proposal for kb-027 that replaces the answer "Not at the moment." about seeing every automation run

  @llm
  Scenario: A future retirement updates articles now instead of archiving them
    When CHG-003 "Classic Gantt view retired; dependencies move to Timeline view" is processed
    Then kb-019 gets an update proposal, not an archive proposal
    And the kb-019 update adds a notice that Classic Gantt will be retired on January 15, 2027 and existing views will be converted to Timeline views
    And there are update proposals for kb-015, kb-018, kb-020 and kb-030
    And the kb-018 update removes "Timeline view doesn't show dependencies between items"
    And the kb-020 update no longer says dependencies can only be set in Classic Gantt

  @llm
  Scenario: A manual change can lead to archiving an outdated article
    When Dana submits the manual change "Retire the 2024 article 'Sharing a board with people outside your team': guests can now edit items assigned to them, as 'Invite guests to a shareable board' explains."
    Then there is an archive proposal for kb-009, drafted against version 1
    And its rationale says kb-009 contradicts the newer kb-007 and kb-008

  @llm
  Scenario: Drafts never add facts the change doesn't state
    When CHG-003 is processed
    Then no edit gives steps for creating a dependency in Timeline view
    And every edit that mentions dependencies in Timeline view limits them to Pro and Enterprise
    And no edit says Timeline view can export a PDF or image

  @llm @demo
  Scenario: A correction supersedes pending proposals and keeps the facts that still hold
    Given CHG-001's proposals for kb-024, kb-025, kb-028 and kb-030 are pending
    When CHG-004 "Correction: Standard plan automation limit" is processed
    Then those CHG-001 proposals are marked "superseded"
    And CHG-004 has update proposals for kb-024, kb-025, kb-028 and kb-030, drafted against version 1
    And they set the Standard limit to 1,500 and the Pro limit to 50,000
    And no CHG-004 proposal mentions a Standard limit of 1,000

  @llm
  Scenario: A correction that arrives after the original was accepted edits the current text
    Given CHG-001's proposal for kb-024 was accepted, so kb-024 version 2 says Standard 1,000 and Pro 50,000
    When CHG-004 is processed
    Then the CHG-004 proposal for kb-024 is drafted against version 2
    And it changes the Standard limit from 1,000 to 1,500
    And it leaves the Pro limit of 50,000 as it is

  @deterministic
  Scenario: Only pending proposals are superseded by a correction
    Given CHG-001 has a pending proposal for kb-025, an accepted proposal for kb-024 and a rejected proposal for kb-023
    When CHG-004 is recorded as superseding CHG-001
    Then the kb-025 proposal becomes "superseded"
    And the kb-024 proposal stays "accepted"
    And the kb-023 proposal stays "rejected"

  @deterministic
  Scenario: Proposals saved after their correction arrived are superseded on save
    Given CHG-004 is already recorded as superseding CHG-001
    When proposals for CHG-001 are saved afterwards
    Then they are saved as "superseded", not "pending"

  @deterministic
  Scenario: Edits are applied by code and leave the rest of the article untouched
    Given kb-024 version 1
    When these edits are applied:
      | find                                | replace                               | reason                            |
      | **Standard:** 250 actions per month | **Standard:** 1,500 actions per month | CHG-004 sets Standard to 1,500    |
      | **Pro:** 25,000 actions per month   | **Pro:** 50,000 actions per month     | CHG-001 raises Pro to 50,000      |
    Then the resulting text contains "**Standard:** 1,500 actions per month"
    And the resulting text contains "**Pro:** 50,000 actions per month"
    And the resulting text still contains "**Enterprise:** 250,000 actions per month"
    And every other line of kb-024 version 1 is unchanged

  @deterministic
  Scenario Outline: An edit's find text must match the base version exactly once
    Given a draft for kb-024 version 1 with an edit that finds "<find>"
    When the draft is validated
    Then validation fails with "<error>"

    Examples:
      | find                            | error            |
      | Standard: 300 actions per month | no match         |
      | 250                             | 2 matches        |

  @deterministic
  Scenario: A draft that fails validation is retried once with the error
    Given the first CHG-004 draft for kb-024 has an edit that finds "250", which matches 2 times
    And the second draft finds "**Standard:** 250 actions per month", which matches once
    When CHG-004 is processed
    Then the kb-024 draft is retried once, given the "2 matches" error
    And the kb-024 proposal is saved with the second draft's edits

  @deterministic
  Scenario: A draft that fails validation twice is not saved
    Given both CHG-004 drafts for kb-024 have an edit whose find text doesn't match exactly once
    When CHG-004 is processed
    Then no CHG-004 proposal for kb-024 is saved
    And the validation error for kb-024 is recorded on CHG-004
