Feature: Running without an LLM API key
  The repository never contains an API key. The app must boot without one: the library,
  editor and version history work, AI features say clearly that no model is configured,
  product changes are kept until a model is available, and embeddings are filled in once a
  key is added.

  Background:
    Given the app is started with no LLM API key

  @deterministic
  Scenario: The library loads the seeded articles
    Then the library lists 30 articles, each at version 1 from the seed
    And kb-009 version 1 is dated 2024-03-11, its original update date

  @deterministic
  Scenario: Editing, history and rollback work without a key
    When Noa saves a manual edit to kb-006 changing "up to 40 labels" to "up to 50 labels"
    And Noa rolls kb-006 back to version 1
    Then kb-006's history lists version 2 from Noa's manual edit and version 3 from the rollback
    And kb-006 version 3 says "up to 40 labels"

  @deterministic
  Scenario: A manual edit is keyword-searchable straight away without a key
    When Noa saves a manual edit to kb-006 changing "up to 40 labels" to "up to 50 labels"
    Then a keyword search for "up to 50 labels" finds kb-006 version 2
    And kb-006 version 2 is waiting for its embedding

  @deterministic
  Scenario: Asking a question says clearly that no model is configured
    When a support agent asks "How many labels can a Status column have?"
    Then the response says "LLM not configured"
    And no answer is given

  @deterministic
  Scenario: Embeddings are filled in once a key is added
    Given the seeded articles and a manual edit to kb-006 have no embeddings yet
    When the app is restarted with an LLM API key
    Then the worker embeds every current article chunk that has no embedding
    And running the backfill again embeds nothing

  @deterministic
  Scenario: Product changes are kept and wait for AI
    When the feed releases CHG-001
    And Dana submits the manual change "Status columns can now have up to 60 labels instead of 40, on every plan."
    Then both changes are stored
    And both show "Waiting for AI" on the Changes page
    And no processing job is queued for either

  @deterministic
  Scenario: Waiting changes are processed once a key is added
    Given CHG-001 and CHG-002 are stored and waiting for AI
    When the worker starts with an LLM API key
    Then exactly one processing job is queued for CHG-001 and one for CHG-002
    And restarting the worker again queues no further jobs for them

  @deterministic
  Scenario: Seeding twice changes nothing
    When the seed runs a second time
    Then there are still 30 articles, each with exactly one version
