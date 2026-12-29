# Lenses

A lens is a named aperture onto one ontology's schema. It decides what a
runtime caller can see, name and write — and nothing else.

Vocabulary: [glossary](../glossary.md). The schema it looks at:
[schema-modeling.md](schema-modeling.md).

## What a lens is

A lens belongs to exactly one ontology. It has a key, a name and an optional
description. The key follows the schema [key](../glossary.md#schema-and-design) rule at up to 64
characters, is chosen at creation, is never updatable, and is what every interface uses
to address the lens — always together with its ontology, because lens keys are unique
only within their ontology: every ontology can have its own `default`. The name is
unique within the ontology too, but purely for display.

Any number of lenses may exist in an ontology, including any number that expose
everything — and none at all: an ontology starts with no lens, and runtime access
to it begins when its first lens is created.

**A lens is not a container.** It holds no types, no properties and no instance
data. It cannot define a type, override a property, or rename anything. Its entire
content is a set of declarations about types that exist independently of it.

Six things do belong to a lens, keyed within it, exported with it and deleted with
it: **agent configurations** ([agents.md](agents.md)), **saved queries**
([saved-queries.md](saved-queries.md)), **search profiles**
([search-profiles.md](search-profiles.md)), **runtime skills**
([runtime-skills.md](runtime-skills.md)), **retrievers** ([retrievers.md](retrievers.md))
and **navigators** ([navigators.md](navigators.md)). They are lens-local because they are
written in terms of what that lens exposes.

A lens also holds its [changesets](changesets.md): staged changes bound to it, reached,
submitted and committed only through it, and never exported. Every read, submit and
commit of a changeset applies the lens as it is at that moment, so a changeset never shows
or writes what the lens hides now.

Deleting a lens deletes those configurations and its changesets, draft and submitted, and
nothing else; it reports how many changesets went with it. Types, property definitions
and every entity and relation survive untouched, and so does the ontology's
[app data](app-data.md); other lenses are unaffected.
There is no consent step and no protection: lens deletion is always permitted,
because nothing outside the lens depends on it. (Deleting the whole *ontology* is
a different operation with a different blast radius — the registry cascade takes
the schema and all instance data with it.)

One thing reached through a lens is not subject to it: the app data applications keep
beside the ontology is the same through every lens, and the lens decides only who may
read and write it ([app-data.md](app-data.md#what-belongs-there)). The ontology's
[journal](journal.md#through-a-lens), by contrast, is filtered like the data itself.

## Unscoped and scoped

A lens is scoped **if and only if it has at least one type inclusion.** There is no
flag, no mode and no third state — declaring no type is what makes a lens
unscoped. Search-index inclusions ([below](#search-through-a-lens)) never make a lens
scoped.

An unscoped lens exposes its ontology's entire schema, and keeps doing so as the
schema changes: a type created tomorrow is visible through it immediately, with no
edit. It can never be broken by a schema change and never appears in a cascade
refusal.

A scoped lens exposes what it declares, and everything else is invisible through
it — absent from schema reads, rejected on write, stripped from results.

## Inclusions

One inclusion is one declaration that a lens exposes one type. At most one
inclusion exists per lens and type; adding the same type again is an upsert that
replaces the previous declaration rather than a duplicate or a conflict.

Each inclusion optionally carries a **property allowlist**:

| Allowlist | Meaning | Behaviour as the schema changes |
|---|---|---|
| absent | every property of the type | tracks the type automatically — properties appear and disappear on their own |
| present | exactly the listed properties | pinned; a listed key that no longer resolves simply matches nothing |

That is the difference between the two stability classes of a scoped lens, and it
decides which lenses the cascade protocol defends: only an allowlist can be
invalidated by a property change, so only lenses with allowlists are ever named in
a cascade refusal over a property ([schema-modeling.md](schema-modeling.md#the-cascade-protocol)).

Four rules bind an inclusion. They are enforced when it is added or updated, and
re-checked by lens validation (which also warns about the search indices the lens
includes, [below](#validation-warnings)):

- the type it names must exist
- every key in the allowlist must be a property of that type
- every required property of that type with no default must be in the allowlist —
  otherwise creates through the lens could never satisfy it
- for a relation type, **when the lens already has entity inclusions**, both its
  source and target entity types must themselves be included

The italic in that last rule is a real ordering hazard. A lens with no entity
inclusions yet accepts any relation type inclusion unchecked; adding entity
inclusions afterwards can leave an included relation type whose endpoints are not
exposed. Import writes inclusions without applying any of the four rules at all.
In both cases the result is a lens that validation reports as invalid. The runtime still
loads and serves it, but never such a relation type: it is skipped like an inclusion
naming a type that no longer exists, so no relation type of a lens leads to an entity type
the lens hides.

## The scoping matrix

Entity scoping and relation scoping are **independent dimensions**, and their
combination — not the presence of inclusions in general — decides what a lens
exposes. This is the single most consequential rule in the document.

| Entity inclusions | Relation inclusions | Entity types exposed | Relation types exposed |
|---|---|---|---|
| none | none | **all** | **all** |
| some | none | only those included | **inferred**: every relation type whose source *and* target are both exposed |
| none | some | **all** | only those included |
| some | some | only those included | only those included |

The inferred case exists because a relation whose endpoint is invisible would be
unusable: you could neither read the entity it points at nor create one to point
at. Naming entity types alone therefore yields a coherent subgraph without any
relation bookkeeping.

**The cliff edge.** Adding the *first* relation inclusion to a lens in the inferred
case moves it to the fourth row, and every inferred relation type disappears at
once — including ones the caller never intended to remove. Nothing warns about
this; the transition is a consequence of the matrix, not a separate rule. It is
deliberate: declaring one relation type explicitly is read as taking explicit
control of the whole dimension.

Two corollaries fall out of the matrix and are easy to miss:

- Only an inclusion can carry an allowlist. So in the inferred case relation types
  always expose all their properties, and in the third row entity types always
  expose all of theirs — property narrowing is unavailable on a dimension that is
  not explicitly scoped.
- An inclusion naming a type that no longer exists is skipped silently when the
  lens is assembled. It costs nothing at runtime and is reported only by
  validation.

## What scoping cuts

Three places, matching the three things a caller can do with a schema.

**Schema reads.** The runtime schema surface returns only exposed types, each
carrying only its exposed properties. Asking for a type the lens does not expose
answers *not found* — indistinguishable from asking for a type that does not
exist. The lens does not advertise what it hides — an entity type whose
[name property](schema-modeling.md#the-name-property) the lens hides is read without
one (null).

**Writes.** A property the lens does not expose is an unknown property: the write
is rejected and names it, alongside every other offending field. Creating,
updating or deleting through an unexposed type answers *not found*.

**Read results.** Every entity and relation in a response is stripped to the
exposed properties. System properties always survive stripping — they are never
part of a lens's declaration and never removable by one. The one exception is `_identity`: a lens
that hides any of a type's [identity](entity-identity.md#through-a-lens) properties
withholds it, and that type has no identity through the lens.

Three behaviours follow from those three, and each is a place a reimplementation
tends to leak:

- **Query results are filtered per column.** Node and relation values in a result
  row are stripped exactly as a read result is, and a scalar projection of a
  document property is replaced by its stub. The column list itself is never
  filtered, because a query naming an out-of-scope type or property fails
  validation before execution — the lens is enforced when the query is parsed, not
  only when its rows come back. See [oql.md](oql.md).
- **Traversal drops what the lens does not acknowledge.** A neighbour reached
  through a relation type the lens does not expose, or of an entity type it does not
  expose, is omitted from the neighbourhood entirely, not returned with an empty
  relation.
- **Search is restricted to exposed types**, and passage search only to exposed
  document properties, through the search indices the lens may search
  ([below](#search-through-a-lens)). Each index is ranked on its own, so outside types
  do not consume a narrow lens's candidate budget ([search.md](search.md)).

## The lens/full-schema asymmetry

A lens governs what a caller may name. It does not govern what the ontology
knows. Four operations deliberately consult the full schema instead of the lens,
and getting any of them wrong produces data that is valid under one lens and
broken under another:

- **Defaults on create come from the full schema.** A property the lens hides
  cannot be written through it, yet if that property has a default the created
  entity still receives it, so data created through a narrow lens remains valid under
  a wider one ([write validation](instance-data.md#validation)).
- **Relation endpoint checks use the full schema.** The source and target entity
  types a new relation is validated against are the type's real endpoints, not
  whatever the lens exposes.
- **Hierarchies follow the full schema.** The [parent rules](instance-data.md#the-parent-rules),
  the has-children check of a [delete](instance-data.md#leaf-only-deletes), an
  [anchor's hierarchy](rulesets.md#the-anchors-hierarchy) and whether an entity is covered
  all follow every parent relation of the ontology, those the lens hides included. A
  narrow lens therefore cannot give an entity a second parent, close a cycle through a
  relation it hides, or delete a parent whose children it cannot see. Nor does a lens
  delete an entity with any relation attached that it hides
  ([delete](instance-data.md#entities)). The lens cuts only what is shown: a
  [path](instance-data.md#the-path-read) starts below the nearest ancestor it hides, or
  the nearest parent relation it hides, and through a ruleset with an anchor a hierarchy
  type into which it shows no parent relation cannot be created.
- **Search entries are composed from the full schema's properties.** A scoped
  lens's ranking can therefore be driven by text it cannot see — a result may be
  highly ranked for reasons invisible through that lens. This is inherent to
  sharing one stored record between lenses, and is documented rather than
  prevented; the match's snippet is withheld instead
  ([below](#search-through-a-lens)).

"Full schema" always means the owning ontology's schema, never anything wider —
no operation anywhere consults another ontology.

Defaults apply on creation only. A lens that hides a property never causes that
property to be re-defaulted on update, so widening or narrowing a lens does not
rewrite anything already stored.

## Search through a lens

[Search indices](search-indices.md) belong to the ontology, not to a lens; a lens only
decides which of them it searches. An unscoped lens searches every index. A scoped lens
searches the indices it **includes** — a third kind of inclusion, beside entity and
relation types — and each only while it exposes the index's root entity type.

An index inclusion names the index by key and carries nothing else — no allowlist, and
no update. At most one exists per lens and index; including an index twice is a
conflict, not an upsert. One rule binds it when it is added: a lens with entity
inclusions may include an index only if it includes the index's root entity type. A lens
with relation inclusions only exposes every type and accepts any index, and so does an
unscoped lens — it searches every index anyway, keeps the inclusion, and the inclusion
counts once the lens is scoped. Adding or removing an index inclusion changes what the
lens searches at once.

The server adds index inclusions on one occasion of its own: a managed index that comes
into existence is included in every scoped lens that exposes its root type — by an entity
inclusion of the type, or, in a lens with relation inclusions only, because every type
is exposed. A passage index needs its document property shown as well — the type's
inclusion has no allowlist, or its allowlist names the document — so a scoped lens is
never given a way to find entities by text it hides. Including such an index explicitly
is still allowed, and reported as a [warning](#validation-warnings). Nothing else adds
one: a scoped lens created after an index exists, or an entity type included in a scoped
lens after its indices exist, includes none of those indices until they are included
explicitly, and ranked search through that lens finds nothing through them.

Removing a type inclusion keeps the index inclusions rooted on that type: they stay, are
not searchable while the lens does not expose the root type, and are reported by lens
validation ([below](#validation-warnings)). Index inclusions are removed with their lens,
and with their index — deleting a custom index a lens includes follows the cascade
protocol, naming the lens, and so does a property deletion whose cascade deletes an
index a lens includes ([schema-modeling.md](schema-modeling.md#the-cascade-protocol)).
[Transfer](transfer.md) carries each lens's index inclusions.

The lens still governs what a search returns:

- **Hits are projected** through the lens like every read result.
- **Relation entries the lens cannot see are skipped.** An entry of a relation whose
  relation type or target entity type the lens hides does not rank — at query time,
  with nothing rebuilt.
- **Hidden properties stay inside entry text.** An index may read a property the lens
  hides; its entries still carry the value, so it can still drive the ranking. The
  match's snippet is then withheld, and the label of a relation's target is withheld
  when the lens hides the target's name property. Entries are shared across lenses;
  composing separate entries for each lens would multiply storage and embedding cost.
- **The search catalog is projected too.** It lists only the indices the lens can
  search, and of each only the fields, relation groups and document the lens shows; a
  managed index's description names only those fields
  ([search.md](search.md#the-search-catalog)).

### Validation warnings

Lens validation reports what limits the indices a scoped lens includes as **warnings**,
beside its errors. A warning never makes a lens invalid. It is reported for:

- an included index whose root type the lens does not expose — it is not searchable
  there, and nothing else is reported for it;
- every property an included index reads that the lens hides: an own or header field of
  the root — the name property too, when it is the index's default header — and a
  relation or target field of a group the lens shows.

A group whose relation type, or the entity type at its other end, the lens hides is no
warning: its entries are skipped at query time. Each warning's path is
`lenses.<lens>.includes.searchIndices.<index>.` followed by the dotted path into the
definition (`relations.0.target.company.1`). An unscoped lens has no warnings.

## Instance data is shared

Within an ontology, an entity is not *in* a lens. It exists once, and every lens
of that ontology exposing its type sees it — the same identifier, the same
record.

- An entity created through one lens is readable and writable through every other
  lens of the same ontology that exposes its type. There is no copy and no
  synchronization.
- Two lenses over the same entity see different property subsets of one stored
  record. Hiding a property does not remove it, and does not stop another lens
  from writing it.
- Concurrent writes through different lenses to the same property are last-write-
  wins. Nothing partitions the data by lens, so nothing detects the collision — except
  the [drift](changesets.md#drift) of a staged update.
- There is no lens-scoped data deletion, and deliberately so: wiping "the lens's
  data" would destroy instances other lenses depend on. Data is removed one
  entity or relation at a time ([instance-data.md](instance-data.md)) — or all at
  once, with everything else, by deleting the ontology.

Sharing stops at the ontology boundary: lenses of two ontologies share nothing,
whatever their keys.

A lens is assembled once per process, cached under its ontology and lens keys, and
used only while the ontology's design is unchanged; the caching rules are in
[../architecture.md](../architecture.md#schema-cache).

## Through the interfaces

Full index: [../interfaces/](../interfaces/README.md).

Defining a lens is a modeling operation; using one is a runtime operation. The two
never mix — that separation is what makes it safe to hand an autonomous agent a
lens without handing it the schema.

| | REST | MCP | Web UI |
|---|---|---|---|
| Lens create, read, update, delete | modeling routes | modeling server, by key | schema studio |
| Inclusions | separate operations per dimension: add, list, update, remove — for search indices add, list, remove | add and remove per dimension | schema studio |
| Lens validation | per-lens operation | per-lens tool | schema studio |
| Using a lens | ontology key and lens key are path segments on every runtime route | bound once, by the mount URL | data workbench |

Two interface facts are load-bearing:

**MCP has no update-inclusion tool.** Adding an inclusion again with a different
allowlist is how an allowlist is changed there, which works because adding is an
upsert. REST offers the explicit update as well.

**The runtime MCP server is bound to exactly one ontology and one lens by its
mount URL** ([MCP binding](../interfaces/mcp.md#how-a-mount-is-bound)). A model never chooses
a lens and can never reach across two — nor across two ontologies.

What the web UI does with all of this is described in
[../product-surface/](../product-surface/README.md).
