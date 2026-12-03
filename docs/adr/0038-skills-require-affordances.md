# A runtime skill requires affordances, and every consumer is offered by one rule

Current behavior: [runtime-skills.md](../capabilities/runtime-skills.md#affordances),
[agents.md](../capabilities/agents.md#skills)

## Context

Runtime skills were served to every runtime MCP connection of their lens alike, and
agents could not read them. A guide that stages a changeset misleads a read-only ruleset
connection, and an agent only reads. Using skills in agents needed a way to tell which
skill a consumer can follow, without coupling the skill to one consumer.

## Decision

A runtime skill states, in a mandatory `requires` list, the affordances it needs from a
fixed vocabulary: entities, documents, search, query, savedQueries and searchProfiles for
reading, one per family of read tools; stage, commit and write for writing, the operations
of write access. A consumer has the read affordances whose core tools it all has, and the
write affordances of its effective write access. Every consumer — a runtime MCP
connection, an agent — is offered exactly the skills whose requirements it has; an
agent's skill allowlist only narrows that. The vocabulary only grows: a new tool family is
a new affordance, and an existing one never gains or splits its tools.

## Consequences

Every skill stored before this requires nothing, so each is offered everywhere,
the default agent included, until a designer states what it needs. The default agent reads
every skill offered to it; a configured agent reads only those it names. The skill
catalog an agent sees is part of its state, so a changed catalog reaches a running thread.

## Rejected

- **Tool names.** The runtime MCP connection and the agents have different tool sets and
  arguments; a skill naming tools would be bound to one of them.
- **A read or write label.** Too coarse: it cannot tell an agent without search from one
  with it, nor a connection that only proposes from one that commits.
- **A label naming the consumer** ("agent-capable"). It couples the skill to one feature
  and becomes wrong the moment a consumer's tools change, such as a writing agent.
- **Unknown requirements (`null`).** It needs a second visibility rule for skills nobody
  described; stating an empty list explicitly keeps one rule for every consumer.
- **Finer or hierarchical names** (per tool, or `read.*` wildcards). They bring back tool
  names, or matching rules, for no distinction a skill author needs.
