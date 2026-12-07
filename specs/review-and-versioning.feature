Feature: Review queue and article versions
  Reviewers accept, edit-and-accept, or reject proposals. Accepted changes go live immediately.
  Every write (manual edit, accepted proposal, archive, rollback) adds a new article version;
  history is never rewritten. A proposal or edit based on an older version is refused as
  outdated instead of overwriting newer content. Embedding never blocks an approved write.

  Background:
    Given the knowledge base is seeded with the 30 TaskFlow articles at version 1
    And the reviewer is "Dana"

  @deterministic @demo
  Scenario: Accepting a proposal publishes a new version immediately
    Given a pending CHG-004 proposal for kb-024, drafted against version 1, that sets Standard to 1,500 and Pro to 50,000 actions per month
    When Dana accepts it
    Then kb-024 is at version 2, created from that proposal by Dana
    And the proposal is "accepted" and linked to version 2
    And searching the knowledge base for "1,500 actions per month" finds kb-024 version 2
    And kb-024's history lists version 1 and version 2

  @deterministic
  Scenario Outline: Each proposal type is applied as a new version
    Given a pending <type> proposal <target>
    When Dana accepts it
    Then <result>

    Examples:
      | type    | target                                         | result                                                                         |
      | create  | for a new article "Automation Run History"     | article kb-031 exists at version 1, active and searchable                      |
      | update  | for kb-026, drafted against version 1          | kb-026 is at version 2 with the proposal's edits applied                       |
      | archive | for kb-009 from a manual change, drafted against version 1 | kb-009 is at version 2 with status "archived" and is no longer searchable |

  @deterministic
  Scenario: Edit-and-accept publishes the reviewer's wording
    Given a pending CHG-002 proposal for kb-027, drafted against version 1
    When Dana changes the proposed answer to "Yes. Open Automate > Run history on the board." and accepts
    Then kb-027 version 2 contains "Yes. Open Automate > Run history on the board."
    And the proposal is "accepted" and marked as edited by the reviewer

  @deterministic
  Scenario: Rejecting records the reviewer's reason and leaves the article unchanged
    Given a pending CHG-001 proposal for kb-023
    When Dana rejects it with the reason "Tips shouldn't repeat plan limit numbers."
    Then the proposal is "rejected" with Dana's name and reason
    And kb-023 is still at version 1

  @deterministic
  Scenario: A reason is optional when rejecting
    Given a pending CHG-001 proposal for kb-023
    When Dana rejects it without a reason
    Then the proposal is "rejected" with Dana's name and no reason
    And kb-023 is still at version 1

  @deterministic
  Scenario Outline: Only pending proposals can be reviewed
    Given a CHG-001 proposal for kb-024 with status "<status>"
    When Dana tries to <action> it
    Then the review is refused as a conflict
    And the proposal and kb-024 don't change

    Examples:
      | status     | action |
      | accepted   | accept |
      | rejected   | accept |
      | superseded | accept |
      | accepted   | reject |
      | superseded | reject |

  @deterministic
  Scenario: A proposal drafted against an older version is shown as outdated
    Given pending proposals for kb-030 from CHG-004 and from CHG-003, both drafted against version 1
    When Dana accepts the CHG-004 proposal
    Then kb-030 is at version 2
    And the CHG-003 proposal is shown as outdated, with what changed between version 1 and version 2
    And the CHG-003 proposal's stored status is still "pending", because "outdated" is worked out when it is read

  @deterministic
  Scenario: Accepting an outdated proposal is refused instead of overwriting
    Given kb-030 is at version 2
    And a pending CHG-003 proposal for kb-030 drafted against version 1
    When Dana tries to accept the CHG-003 proposal
    Then it is refused as outdated
    And kb-030 stays at version 2
    And the proposal stays "pending"

  @deterministic
  Scenario: A manual edit made after drafting also makes a proposal outdated
    Given a pending CHG-002 proposal for kb-026 drafted against version 1
    And Noa saves a manual edit to kb-026, creating version 2
    When Dana tries to accept the proposal
    Then it is refused as outdated
    And kb-026 stays at version 2

  @deterministic
  Scenario: Two editors can't overwrite each other
    Given Noa and Dana both opened kb-006 at version 1
    And Noa saved an edit, creating version 2
    When Dana saves her edit
    Then Dana's save is refused as outdated
    And kb-006 version 2 still holds Noa's edit

  @deterministic
  Scenario: Regenerating replaces an outdated proposal with a new one
    Given kb-030 is at version 2
    And the CHG-003 proposal for kb-030 is outdated
    When Dana asks to regenerate it against the latest version
    Then there is a new pending CHG-003 proposal for kb-030 drafted against version 2
    And the outdated CHG-003 proposal for kb-030 becomes "superseded"
    And no other article is re-drafted

  @llm
  Scenario: A regenerated proposal keeps what the latest version already says
    Given kb-030 version 2 says Standard 1,500 and Pro 50,000 actions per month
    And the CHG-003 proposal for kb-030 is outdated
    When Dana asks to regenerate it against the latest version
    Then the new CHG-003 proposal for kb-030 keeps the limits 1,500 and 50,000 from version 2

  @deterministic
  Scenario: An accepted proposal goes live even when embedding fails
    Given a pending CHG-004 proposal for kb-024 drafted against version 1
    And the embedding service is failing
    When Dana accepts it
    Then kb-024 is at version 2 and the proposal is "accepted"
    And a keyword search for "1,500 actions per month" finds kb-024 version 2 immediately
    And kb-024 version 2 is waiting for its embedding

  @deterministic
  Scenario: The worker fills in missing embeddings later
    Given kb-024 version 2 is live without an embedding
    When the embedding service is available again and the worker backfills
    Then kb-024 version 2 has an embedding

  @deterministic
  Scenario: Archived articles stay in history but can never be cited
    Given a pending archive proposal for kb-009 from a manual change, drafted against version 1
    When Dana accepts it
    Then kb-009 is at version 2 with status "archived"
    And version 1 is still in kb-009's history
    And no knowledge-base search returns kb-009

  @deterministic
  Scenario: Rollback creates a new version copied from an older one
    Given kb-024 is at version 2 saying "**Standard:** 1,500 actions per month"
    When Dana rolls kb-024 back to version 1
    Then kb-024 is at version 3 with the text of version 1 and source "rollback"
    And versions 1 and 2 are unchanged in kb-024's history
    And searching the knowledge base for "250 actions per month" finds kb-024 version 3

  @deterministic
  Scenario: Rolling back an archive restores the article
    Given kb-009 is archived at version 2
    When Dana rolls kb-009 back to version 1
    Then kb-009 is at version 3, active and searchable again
