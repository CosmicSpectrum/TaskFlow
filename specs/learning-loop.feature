Feature: Learning from reviewers
  Rejections with a reason and reviewer edits become reviewer lessons: one general rule,
  scoped to a change type. Lessons are retrieved once per change by similarity, given to the
  change graph as rules it must follow, and each proposal shows which lessons it applied.

  Background:
    Given the knowledge base is seeded with the 30 TaskFlow articles at version 1
    And the reviewer is "Dana"

  @deterministic
  Scenario Outline: Rejections with a reason and edits queue lesson extraction, nothing else does
    Given a pending CHG-001 proposal for kb-023
    When Dana <action>
    Then lesson extraction <queued>

    Examples:
      | action                                                          | queued                                   |
      | rejects it with the reason "Tips shouldn't repeat plan limits." | is queued with feedback kind "rejected"  |
      | rejects it without a reason                                     | is not queued                            |
      | edits it and accepts                                            | is queued with feedback kind "edited"    |
      | accepts it unchanged                                            | is not queued                            |

  @llm @demo
  Scenario: A rejection becomes a general reviewer lesson
    Given a pending CHG-001 proposal for kb-023 that changes its tip to "your plan includes 1,000 automation actions per month"
    When Dana rejects it with the reason "Tips shouldn't repeat plan limit numbers, they go stale. Point readers to 'Automation actions and monthly limits' instead."
    Then one reviewer lesson is created from that rejection
    And the lesson is a single general rule against repeating plan limits outside the limits article
    And the lesson doesn't mention kb-023 or CHG-001
    And the lesson is scoped to change type "update"

  @llm
  Scenario: Case-specific feedback produces no lesson
    Given a pending CHG-002 proposal for kb-026
    When Dana rejects it with the reason "The docs team is rewriting this article this week, I'll update it by hand."
    Then no reviewer lesson is created

  @deterministic
  Scenario: A lesson records where it came from
    Given the lesson extractor returns the rule "Point readers to the limits article instead of repeating plan limit numbers."
    When lesson extraction runs for Dana's rejected CHG-001 proposal for kb-023
    Then an active lesson with that rule is stored with an embedding
    And it is linked to the rejected kb-023 proposal with feedback kind "rejected"

  @llm @demo
  Scenario: The next proposals follow the lesson and show it
    Given the active reviewer lesson learned from Dana's kb-023 rejection
    When CHG-004 is processed
    Then the CHG-004 proposal for kb-023 lists that lesson as applied
    And it points readers to "Automation actions and monthly limits" instead of stating a number
    And the CHG-004 proposal for kb-024, the limits article itself, still states the Standard limit of 1,500

  @deterministic
  Scenario: Relevant lessons are given to drafting and recorded on the proposals
    Given an active lesson scoped to change type "update"
    When CHG-004 is processed
    Then the plan and draft steps receive the lesson as a reviewer rule that must be followed
    And each CHG-004 proposal records the lesson as applied

  @deterministic
  Scenario Outline: Lessons are filtered by change type only
    Given an active lesson scoped to change type "<scope>", about the Plans & Billing category
    When CHG-004, a change of type "update", is processed
    Then the lesson <applied>

    Examples:
      | scope       | applied            |
      | update      | is applied         |
      | new_feature | is not applied     |
      | deprecation | is not applied     |

  @deterministic
  Scenario: Only the most relevant lessons are applied
    Given 8 active lessons scoped to change type "update"
    When CHG-004 is processed
    Then at most 5 lessons are applied, the ones most similar to CHG-004

  @deterministic
  Scenario: A draft that breaks an applied lesson is regenerated once
    Given lesson #3 is applied to CHG-004
    And the compliance check finds that the first draft for kb-023 breaks lesson #3 and the second doesn't
    When CHG-004 is processed
    Then the kb-023 draft is regenerated once, naming lesson #3
    And the kb-023 proposal is saved without a warning

  @deterministic
  Scenario: A draft that still breaks a lesson is saved with a visible warning
    Given lesson #3 is applied to CHG-004
    And the compliance check finds that both drafts for kb-023 break lesson #3
    When CHG-004 is processed
    Then the kb-023 proposal is saved as "pending"
    And it shows the warning "may conflict with lesson #3" for the reviewer to decide
