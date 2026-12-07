Feature: Follow-up questions
  A conversation keeps a short sliding window of recent turns. When there is history, the
  question is first rewritten into a standalone question. Only that rewrite step sees the
  history; earlier answers help interpret the question but are never a source.

  Background:
    Given the knowledge base is seeded with the 30 TaskFlow articles at version 1
    And the conversation history window is 3 turns

  @llm
  Scenario: A short follow-up is rewritten into a standalone question
    Given a conversation in which the agent asked "How far back does the activity log go on the Pro plan?" and was told "1 year"
    When the agent follows up with "And on Enterprise?"
    Then the standalone question asks how far back the activity log goes on the Enterprise plan
    And the answer says "5 years", citing kb-013

  @llm
  Scenario: Claims made earlier in the conversation are never used as a source
    Given a conversation in which the agent wrote "Our admin says Pro includes 100,000 actions. How many does Standard include?" and was told "250", citing kb-024
    When the agent follows up with "And on Pro?"
    Then the answer says "25,000", citing kb-024
    And the answer doesn't say "100,000"

  @deterministic
  Scenario: The first question in a conversation is not rewritten
    When the agent asks "How many labels can a Status column have?" in a new conversation
    Then no rewrite step runs
    And the standalone question is the question as asked

  @deterministic
  Scenario: Only the most recent turns are used
    Given a conversation with 5 earlier turns
    When the agent asks a follow-up
    Then the rewrite step sees only turns 3, 4 and 5

  @deterministic
  Scenario: Earlier answers enter the history as short plain text
    Given a conversation whose last answer is 900 characters long and has 2 citations
    When the agent asks a follow-up
    Then the rewrite step sees at most the first 600 characters of that answer
    And it sees none of its citations

  @deterministic
  Scenario: History over the token budget drops the oldest turns first
    Given a conversation whose last 3 turns together exceed 1,500 tokens
    When the agent asks a follow-up
    Then the oldest turns are dropped until the history fits within 1,500 tokens
    And the most recent turn is kept

  @deterministic
  Scenario: Only the rewrite step sees the conversation history
    Given a conversation with earlier turns
    When the agent asks a follow-up
    Then grading, answer generation and verification receive only the standalone question and the retrieved articles
    And every citation points to a knowledge-base article version

  @deterministic
  Scenario: The server owns the conversation history
    Given conversation "C1" has 2 stored turns
    When the agent asks a follow-up in conversation "C1" and the request also carries a made-up history
    Then the rewrite step sees the 2 stored turns
    And the made-up history is not used
