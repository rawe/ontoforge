# Runtime skills

A runtime skill is a guide stored under a key in a lens. The lens's runtime MCP mount
publishes it as a skill: an MCP client connected to that lens discovers it, shows its
description, and loads its content when the work calls for it. The lens's
[agents](agents.md#skills) may read it too. A designer uses runtime skills to explain how
to work with the lens's data — which types to start from, which search to run, how to
stage a change — without changing any tool. Each skill states the
[affordances](#affordances) it needs, and is offered only where they are.

## What it holds

A runtime skill carries a **key**, a **description**, the **affordances it requires** and
its **content**, the guide's Markdown body. Nothing else is authored. The published skill
is generated from these: its `SKILL.md` has the key as `name`, the description as
`description`, and the content as its body.

    PUT …/lenses/visitor/skills/find-people
    {"description": "Find people by name, role or employer. Use before listing entities.",
     "requires": ["entities", "search"],
     "content": "# Find people\n\nSearch the person index first, then read each match.\n"}

## Rules

- **Key.** The key is the skill's name in MCP clients, so it follows the Agent Skill name
  rule: 1 to 64 lowercase letters, digits and single hyphens (`find-people`, `step-2`). No
  underscore, unlike the lens-resource [key](../glossary.md#schema-and-design) rule. It is
  unique within the lens.
- **Description.** 1 to 1024 characters. A client shows it and chooses a skill by it, so
  it says what the guide helps with and when to use it.
- **Requires.** Mandatory: a list of [affordances](#affordances), each at most once. An
  empty list says the guide needs nothing — a glossary, say — and offers it everywhere.
  An unknown name is refused, naming the valid ones.
- **Content.** Not empty. It is the body only; the server writes the frontmatter.
- Every violation is reported together, whichever interface saves the skill.
- Writing a runtime skill is an upsert on its key: it creates or replaces it wholesale.
- Runtime skills belong to a lens ([ontology-lenses.md](ontology-lenses.md)). Two lenses
  may hold the same key independently; changing or deleting one leaves the other as it
  is. Deleting the lens deletes its skills, and they travel with it through
  [transfer](transfer.md).

## Affordances

An affordance names something a consumer of runtime skills — a runtime MCP connection or
an agent — can do. The vocabulary is fixed:

| Affordance | The consumer can | Core tools |
|---|---|---|
| `entities` | List, read and traverse entities | `list_entities`, `get_entity`, `get_neighbors` |
| `documents` | Read the text of document properties | `get_document` |
| `search` | Run the entity and the passage search | `search`, `search_documents` |
| `query` | Run [OQL](oql.md) queries | `execute_query` |
| `savedQueries` | List and run [saved queries](saved-queries.md) | `list_saved_queries`, `run_saved_query` |
| `searchProfiles` | List and run [search profiles](search-profiles.md) | `list_search_profiles`, `run_search_profile` |
| `stage` | Work in a [changeset](changesets.md) | — |
| `commit` | Commit a changeset | — |
| `write` | Write without a changeset | — |

A consumer has a reading affordance when it has every one of its core tools; more tools of
the same family are not needed. It has the writing affordances its write access allows,
one per operation of the [write-access ladder](rulesets.md#write-access):

- A **runtime MCP connection** has every reading affordance, and the writing ones of the
  lower of its ruleset's write access — full on the plain lens URL — and the caller's
  [role](authentication.md#roles). The ruleset is read afresh on each request.
- An **agent** has the reading affordances of the tools it is granted and available, and no
  writing one: agents only read.

**One rule decides for every consumer: a skill is offered when the consumer has every
affordance it requires.** A skill not offered is neither listed nor served by its URI.

The vocabulary only grows. A new family of tools gets a new affordance; an existing
affordance never gains or splits core tools, because that would withdraw skills from
consumers that had them. Why affordances rather than tool names or a read/write label:
[ADR 0038](../adr/0038-skills-require-affordances.md).

## Publishing

Every runtime MCP mount of the lens publishes the lens's runtime skills it offers, the
ruleset mounts included, through the MCP skills extension: each at
`skill://<key>/SKILL.md`, listed with `skills/list`, fetched with `skills/get` and read as
a resource. A lens without runtime skills lists none. Every lens role may read them, each
the skills its [affordances](#affordances) allow. A mount publishes only its own lens's
skills: a key held only by another lens, or by a lens of another ontology, is not served,
neither listed nor by its URI.

A change is published on the next request, because each request reads the lens's current
design.

## Through the interfaces

| | Modeling (maintain) | Runtime (use) |
|---|---|---|
| REST | List, read, upsert by key, delete, under the lens's route | An [agent's](agents.md#skills) chat reads them |
| MCP | `list_runtime_skills`, `get_runtime_skill`, `set_runtime_skill`, `delete_runtime_skill` | [Skills](../interfaces/mcp.md#skills) on the lens's mounts |

Complete operation index: [../interfaces/](../interfaces/README.md).
