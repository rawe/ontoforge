# Schema transfer

Export produces one JSON document describing the whole design of one ontology. Import
recreates that design in another ontology — on the same server or elsewhere. It is how a
design moves between a laptop, a staging deployment and production, and how an ontology
is cloned.

## What the format carries

One payload, covering one ontology's entire design. There is no partial export: no
per-lens export, no per-type export, no filter — and no wider one: nothing spans
ontologies, transfer included.

| Carried | Detail |
|---|---|
| Entity types | Key, display name, description, the key of its name property, its [identity](entity-identity.md) properties (`identityProperties`, omitted when it has none), and every property definition |
| Relation types | The same, plus the keys of the source and target entity types and their [relation rules](schema-modeling.md#relation-rules): the parent end, `parent`, null when unset, and `onePerPair`, omitted when off |
| Property definitions | Key, display name, description, data type, required flag, default |
| Lenses | Key, name, description, their type inclusions — absent entirely for an unscoped lens — and the keys of the search indices they include |
| Assistants | Every assistant of every lens, one list per kind under the lens's `assistants`: its agents under `agents` — key, name, description, system prompt, tool allowlist, skill allowlist — its retrievers under `retrievers` and its navigators under `navigators`, both in their portable form — key, name, description, configVersion, config |
| Saved queries | Every saved query of every lens: key, name, description, steps, parameters |
| Search profiles | Every search profile of every lens: key, name, description, tree |
| Runtime skills | Every runtime skill of every lens, under the lens's `skills`: key, description, requires, content |
| Keyword language set | The languages keyword search stems in, at the top level of the payload |
| Search indices | The custom index definitions and the managed indices switched off, at the top level of the payload |

Assistants, saved queries, search profiles and runtime skills are nested inside the lens
they belong to, because that is where they belong ([agents.md](agents.md),
[saved-queries.md](saved-queries.md), [search-profiles.md](search-profiles.md),
[runtime-skills.md](runtime-skills.md), [retrievers.md](retrievers.md),
[navigators.md](navigators.md)).

> **Instance data is not part of the format.** No entities, no relations, no document
> content, no chunks, no embedding vectors. Exporting a design and importing it elsewhere
> produces an empty graph with the right shape. There is no instance-data export anywhere
> in the system, so this format is not a backup and must not be used as one — a database
> backup is.

> **App data is not part of the format.** What applications keep beside an ontology
> ([app-data.md](app-data.md)) is neither exported nor imported, and an import leaves the
> target's app data as it is.

> **The journal is not part of the format,** nor are its settings
> ([journal.md](journal.md)). An import changes the design only and leaves no entry.

> **The ontology's identity is not part of the format either.** No ontology key and no
> display name appear in the document. An ontology's key is addressing, chosen by
> whoever creates the target — never content. "Identifiers regenerated, keys preserved"
> extends one level up: the document is portable into any ontology under any key.

Server-managed timestamps are not carried either. Imported objects are new objects and are
timestamped as such.

The payload carries the ontology's
[keyword language set](search.md#keyword-language) as `keywordLanguages`. Import replaces
the target's set with it once the design is written; the set is the one part of the
target an import overwrites rather than adds to.

The payload carries the ontology's [search indices](search-indices.md) as
`searchIndices`: `custom`, every custom definition in the index wire format, in key
order, and `disabled`, the keys of the managed indices switched off. Managed definitions
are not carried — the imported schema derives them. The field is optional: without it a
payload has no custom index and every managed index on. Import adds the payload's
custom indices and switched-off keys to the target's, and every index's entries are then
built in the background ([below](#side-effects-of-import)).

Each lens carries `indexInclusions`, the keys of the search indices it includes — managed
and custom alike — in key order
([ontology-lenses.md](ontology-lenses.md#search-through-a-lens)). Import writes each list
as it comes once every index exists, in place of the managed indices the import would
include in that lens on its own; a scoped lens without the field keeps those: the
managed indices of the types it exposes, a passage index only when the lens shows its
document property too, as for any managed index that comes into existence
([ontology-lenses.md](ontology-lenses.md#search-through-a-lens)).

## The format version

The payload declares a format version, and export always writes the current one: `8.0`.
The version is the format's own line, bumped only when the payload shape changes
incompatibly. A relation type's `parent` is optional in `8.0`: without it, or with null,
the relation type is an ordinary one, and the older versions' relation types import as
ordinary ones too. Its `onePerPair` is optional as well: without it, the relation type is
one per pair only when it is a parent relation. A lens's `searchProfiles` and `skills` are
optional in `8.0`; the older versions carry none.

**Import upgrades older versions step by step.** It accepts three older versions and brings
each up to the current one first, one version at a time, so an older export needs no
external conversion tool: a `5.0` payload becomes a `6.0` one, a `6.0` payload a `7.0`
one, a `7.0` payload an `8.0` one. Every other version is refused with a field error on
the version naming the four it accepts:

| Version | Import |
|---|---|
| `8.0`, or no version at all | The current format, validated as described below |
| `7.0` | Upgraded to `8.0` |
| `6.0` | Upgraded to `7.0`, then to `8.0` |
| `5.0` | Upgraded to `6.0`, then to `7.0` and `8.0` |

A `7.0` payload differs from `8.0` in its saved queries' search steps: each names one
entity type in `entityTypeKey`, and later steps may bind any field of its rows. The upgrade
makes each an [entity search](saved-queries.md#the-pipeline) over `types: [<that type>]`,
with no method block and every other field kept. A saved query in which a step binds a
field of a search step other than `_id`, `_entityTypeKey` or `name` cannot be converted:
it is left out, and the import result names it. The same conversion brings stored saved
queries up to date ([../storage-adapters/](../storage-adapters/README.md)).

A `6.0` payload differs from `7.0` in one way: its lenses carry their agents under
`aiAgents` and their retrievers under `retrieverAgents`, in place of `assistants`.
The upgrade moves both lists under `assistants`, as `agents` and `retrievers`; each entry
stays as it is.

A `5.0` payload differs from `6.0` in four ways. It carries no search indices — a
`searchIndices` field in it is ignored, and so is a lens's `indexInclusions`: each scoped
lens includes the managed indices the import includes on its own
([above](#what-the-format-carries)). Its lenses carry retrievers of
configuration version 1 under `retrievers`, in place of `retrieverAgents`; the upgrade
converts each into a retriever
([retrievers.md](retrievers.md#converting-version-1-configurations)) —
renaming a key with `-`, which version 1 allowed, unique among its lens's agents — and
the agent keeps the conversion's warnings, the rename among them. It carries one
`textSearchLanguage`, `english` or `german`, in place of `keywordLanguages`; the upgrade
takes that language alone as the set. And its entity types carry no name property
([schema-modeling.md](schema-modeling.md#the-name-property)); the upgrade derives one per
entity type: the first `string` property among `name`, `title`, `label` and
`display_name`, in that order; otherwise the type's first `string` property in payload
order. A type without any `string` property is given a new non-required `string`
property `name` — `name_2`, `name_3`, … when `name` is taken — and that becomes its name
property. The same derivation brings storage written before name properties existed up to
date ([../storage-adapters/](../storage-adapters/README.md)).

**Each version reads only its own fields.** An upgrade checks the fields it reads and
reports a malformed one at its path in the payload's own version, every offending path
named together, like a payload of the wrong shape: `7.0` checks each lens's key and its
saved queries' keys and steps; `6.0` checks each lens's `aiAgents` and `retrieverAgents`; `5.0` checks `textSearchLanguage` — its absence is a field error
on it — and each lens's `retrievers`, a retriever without a readable configuration of
version 1 among them. Fields of another version are ignored unchecked, however they
look. The current version requires `keywordLanguages` — its absence is a field error on
it — and the lenses field; a malformed field fails like a payload of the wrong shape,
every offending path named together.

## Rules

### The target is an existing ontology, named by the request

Import writes into the ontology the request addresses. The target may be bare or
populated, but it must exist: **import never creates its target.** Creating an ontology
is a registry operation — over REST or the web UI, or, for an MCP client that owns its
mount, `ensure_ontology` followed by `import_schema`
([../interfaces/](../interfaces/README.md)).

**Cloning** is therefore a composition, not a feature: export ontology A, create
ontology B, import into B — the same design over an empty graph. There is no first-class
clone or template operation.

### Conflicts: all-or-fail on an existing key

Import refuses to touch anything that already exists in the target. If any entity type
key, relation type key, lens key or custom search index key in the payload is already
present in the target ontology — or appears twice among the payload's custom indices —
the import fails with a conflict naming every such key. Only the target's own
key space is consulted — the same keys in other ontologies are invisible and irrelevant.
There is no merge, no skip-existing and no per-object choice.

Two consequences:

- **A payload must be self-contained.** A relation type's endpoint entity types must be
  present in the same payload; referring to an entity type that exists only in the target
  is rejected. In practice this is not a restriction, because such a type would have
  triggered a conflict anyway.
- **Import validates before it writes.** The entire payload is checked first, in order:
  its format version, then the fields each upgrade reads, then the shape of the current
  version ([above](#the-format-version)), then every [rule](#what-import-validates), then
  key conflicts, then the relation rules, and last the search profiles against their lenses.
  Each step rejects on its own, and a later one runs
  only when the earlier ones pass — so rule violations and key conflicts are separate
  rejections: every rule violation is reported together in one validation error, and only
  a payload without violations is checked for conflicts, every conflicting key then
  reported together in one conflict. The relation rules are checked like a
  [rules change](schema-modeling.md#relation-rules): the payload's parent relations,
  together with the target's own, and its one-per-pair relation types are read against
  the relations already stored in the target — which a deleted relation type leaves
  behind — and a violation is refused with the same conflict and its list. A rejected payload writes
  nothing. Only a clean payload starts writing, and the writing is one design change: a
  failure at any point, a crash included, leaves the target as it was.

### Replacing an existing design

There is no overwrite, replace or merge mode. Replacing a design means deleting the
clashing objects first, subject to the cascade protocol in
[schema-modeling.md](schema-modeling.md), and importing into the space that leaves —
or deleting and recreating the whole ontology and importing into it bare.

### Identifiers are regenerated, keys are preserved

Every imported object — type, property, lens, agent, saved query, search profile, runtime
skill, retriever, navigator, search index — receives a freshly generated internal identifier. Nothing in the payload carries
one, and nothing from the source ontology's identifiers survives.

Keys, by contrast, are preserved verbatim. That is what makes the format portable: after
an import, the same key names the same thing in both ontologies, while the identifiers
behind them differ.

For a caller this means: **an identifier obtained from the source ontology is meaningless
against the target.** Any script, saved artifact or external reference that pins a type by
identifier breaks across a transfer; one that pins it by key does not. This is the same
reason runtime and MCP address schema and design objects by key; modeling REST may use
internal identifiers ([path addressing](../interfaces/README.md#what-a-path-segment-identifies)).

Instance identifiers are unaffected, since there are no instances in the payload.

### What import validates

Import is a write path, and the write-path rules apply to it:

- Every entity type names its name property, and it must be one of that type's own
  `string` properties; a missing or unsuitable one is rejected, naming the type.
- `document` properties are permitted on entity types only. One on a relation type is
  rejected, naming the property and its type.
- An entity type's `identityProperties` must follow the rules of a
  [declared identity](entity-identity.md#declaring-an-identity): 1 to 5 distinct keys of
  its own `string`, `integer` or `date` properties, each required and without a default.
  Import never cascades, so a breach is rejected, naming the type. An older document has
  no identities.
- Every custom search index is validated against the payload's own schema, exactly as at
  definition time ([search-indices.md](search-indices.md#validation-and-limits)), and
  every switched-off key must name a managed index that schema derives. An invalid one
  fails the import, naming the index and the offending path. A definition holding a field
  the wire format does not define is refused earlier, with the shape of the current
  version ([above](#the-format-version)), at its position in `searchIndices.custom`.
- Every key in a lens's `indexInclusions` must name a custom index of the payload or a
  managed index its schema derives, once per lens; an unknown or repeated key fails the
  import, naming the lens and the index. Whether the lens includes the index's root type
  is not checked: like type inclusions, index inclusions are written as they come, and
  lens validation warns about an index the lens cannot search
  ([ontology-lenses.md](ontology-lenses.md#validation-warnings)).
- Every agent's tool allowlist is checked against the read-only agent tool set, exactly as
  at definition time. An unknown tool name fails the import; `get_schema` and
  `list_relations` are left out of the allowlist instead ([agents.md](agents.md#rules)).
- Every saved query's steps are checked structurally, exactly as at definition time:
  known step types, unique step names, required fields per type, well-formed bindings
  referring only to earlier steps — to a search step's references only — and the
  parameter cross-checks in both directions. A search step carrying a field the current
  version does not define is refused at its path, like a payload of the wrong shape.
  Saved-query parameters may not have the `document` data type.
- Every search profile is checked by the [rules of a save](search-profiles.md#checks-at-save),
  its tree against its lens as imported.
- Every runtime skill is checked by the [rules of a save](runtime-skills.md#rules), and its
  key is unique in its lens. A skill without `requires` requires nothing.
- Every agent's skill allowlist is checked as a save checks it ([agents.md](agents.md#skills)).
  An agent without `skills` reads none.

One difference from definition time is worth knowing: an imported saved query's steps are
**not** checked against the lens — no OQL parsing, no search scope or filter check. A
pipeline that is structurally sound but names a type the lens does not expose imports
successfully and fails when it is first run.

Retrievers are checked for shape only: a key following the key rules and unique in
its lens — a `5.0` key once renamed — a name of 1 to 200 characters, and a configuration
of version 2 that has its shape and limits — a `5.0` one once converted. A violation fails
the import. What
an agent references is not checked: export carries every agent as stored, including one
that became invalid, and it imports and is reported invalid on read, like any agent its
lens cannot run ([retrievers.md](retrievers.md#validation-and-warnings)).
Navigators are checked like retrievers, against configuration version 1
([navigators.md](navigators.md#validation)), and written last with them.
Omitting `assistants`, or any of its lists, is valid.

### Side effects of import

Import is not purely additive to the target's schema — it also provisions search
artefacts and computes embeddings, all within the target ontology.

- **Index creation.** If an embedding provider is configured, the target ontology's
  index for saved-query descriptions is ensured once at the end. Without one it stays
  missing until the server starts with a provider configured, or the rebuild operation
  described in [search.md](search.md#rebuild) runs against one.
- **Search indices.** The managed search indices of the imported schema come into
  existence and are included in every scoped lens that exposes their root types, the
  imported ones among them — a passage index only where the lens shows its document
  property too ([search-indices.md](search-indices.md#managed-indices)) —
  and the payload's custom indices are created. An imported lens that carries
  `indexInclusions` then includes exactly those indices. Import provisions no entries: each
  index gets its generations, which the worker builds in the background
  ([search-indices.md](search-indices.md#lifecycle)); with no instance data imported,
  there is nothing to build until data is written.
- **Embedding.** Each imported saved query's description is embedded before anything is
  written, so the queries are semantically discoverable immediately. Nothing else is
  embedded — there is no instance data to embed.
- **Retrievers** are written last, once the indices exist. They embed nothing; a
  `5.0` payload's converted agents keep their conversion warnings, key renames among them
  ([above](#the-format-version)).

Import answers with the lenses it created and `leftOutSavedQueries`: the lens and key of each saved query an upgrade could not convert — empty for a current payload.

## Through the interfaces

Both operations are modeling operations on one ontology, so both live under the
ontology's modeling surface and neither takes a lens. Complete operation index:
[../interfaces/](../interfaces/README.md).

| | Export | Import |
|---|---|---|
| REST | One operation returning the payload | One operation writing into the addressed ontology |
| MCP | `export_schema` | `import_schema` — the bound ontology is the target |
| Web UI | The studio's transfer surface downloads the payload as a file | The same surface uploads one into the current ontology, and reports a key conflict as such |

The modeling MCP server's schema-introspection tool returns this same payload, so a model
can read the entire design in one call.
