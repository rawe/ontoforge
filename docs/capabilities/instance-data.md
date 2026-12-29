# Instance data

Creating, reading, changing and traversing entities and relations. Every operation is
generic over the schema: a type key names what is being addressed, the lens decides what
is reachable, the property definitions decide what is valid. Nothing is written per type.

## What it does

One entity or one relation per call, with one exception: a
[create with a parent relation](#the-create-with-a-parent-relation) writes one entity and
one relation together, on every mount. No transaction spans immediate calls: many writes
go together through a [changeset](changesets.md), which stages them, many calls to a
request, and whose commit persists all of them or none
([bulk-inserts.md](bulk-inserts.md)).

Reads come in four shapes: one instance by id (or an entity by its
[identity](entity-identity.md)), a filtered and paginated list of one type,
the immediate neighbourhood of one entity, and [OQL](oql.md) for anything a fixed shape
cannot express. Matching by meaning is [search](search.md); long-text values are
[documents](documents.md). Reads never see staged data.

Deliberately absent, because each is easily assumed:

- **No versioning, no soft delete, no audit trail.** A delete is immediate and final. The
  [journal](journal.md), when it is on, records what changed and the values before, but not
  who changed it, and restores nothing.
- **No optimistic concurrency.** Immediate entity and relation writes are last-write-wins.
  Only document range writes offer a guard, and a staged update, whose commit is rejected
  when the values it was staged against have changed ([drift](changesets.md#drift)).
- **No cursor pagination.** Offsets only, so a list that changes under a paging client can
  repeat or skip rows.
- **No instance export.** [transfer.md](transfer.md) carries schema only.

## Entities

An entity is created against one entity type with a map of property values, and comes back
with a server-assigned `_id`. Reading takes the type key and the id together — an id alone
addresses nothing on the public surface.

Updates are partial (see [Partial updates](#partial-updates)). Delete is by type key and
id, and takes three things with it:

1. the entity;
2. **every relation attached to it, in either direction**;
3. its entries in every [search index](search-indices.md#lifecycle) — its
   [document passages](documents.md) among them — and those of the relations deleted with
   it.

Wherever the schema flags a parent relation, an entity that still has children is not
deleted at all, for any client and through any lens
([Leaf-only deletes](#leaf-only-deletes)). Nor is an entity with a relation attached
whose type the lens does not show: a lens never removes what it does not show. The
refusal is a conflict, "This entity has relations this lens does not show; it can only be
deleted through a lens that shows them", and nothing is deleted. Otherwise nothing warns
first and nothing is refused: the runtime cascade is silent, unlike the schema cascade
protocol in [schema-modeling.md](schema-modeling.md). A caller that needs to know what
would be lost must traverse first.

An entity of a type that declares an [identity](entity-identity.md) carries `_identity`,
unique within the type. Every read, update, delete, path, neighbourhood and document route
by id has a twin by identity, and a create or update that would give an entity a taken
identity is refused with `IDENTITY_TAKEN`. There is no create-or-update outside a
changeset's [put](changesets.md#put). How identities are
built, renamed and resolved is in [entity-identity.md](entity-identity.md).

Addressing an entity whose type the lens does not expose fails exactly as addressing a
missing entity does: not found. A lens never reports that something exists but is hidden,
with one bit of exception: refusing to delete an entity reveals that a child, or a
relation the lens hides, exists — never its type, id or count.

## Relations

A relation is created against one relation type with two endpoints, each named by its id
or by its [identity](entity-identity.md#addressing-by-identity) (`fromEntityId` or
`fromEntityIdentity`, `toEntityId` or `toEntityIdentity`), and, optionally, property
values. A relation list filters by either form of each end too. Both endpoints must already exist, and each endpoint's entity type must
equal the relation type's declared source and target — checked against the full schema, not
the lens, so a narrow lens cannot create an edge that is invalid under a wider one.
Endpoint errors are collected alongside property errors and reported together. A
relation of a parent relation is also checked against the
[parent rules](#the-parent-rules), for every client, in the service.

A relation create of a [one-per-pair](schema-modeling.md#one-per-pair) relation type
whose source and target the type already links, in that direction, is refused once
everything else is valid, with `409 RESOURCE_CONFLICT`, `details.code` `PAIR_TAKEN` and
`details.relationTypeKey`; it never names the other relation. Two concurrent creates of
one pair give exactly one relation and this conflict.

**Endpoints are immutable.** An update that carries endpoint ids ignores them silently
rather than rejecting the request; properties in the same payload still apply. Repointing a
relation means deleting it and creating another, with a new id.

Deleting a relation removes that relation and its entries in every search index; neither
endpoint is touched.

Relations carry no document properties (the schema forbids them there) and are never a
hit of [search](search.md): hits are entities. A relation is composed into search entries
only by a custom search index with a relation group on its type — one entry per relation,
with the entity at its other end, owned by the entity on the index's root side
([search-indices.md](search-indices.md#relation-groups)). A search through such an index — the entity search naming it, over REST or as the MCP and
agent tool `search` — makes relations searchable: an entity ranks by its
relation entries too, and the result names the relation that matched and the entity at
its other end ([search.md](search.md#entity-search)). Relations themselves are reachable by listing, by
traversal and by [OQL](oql.md).

## Hierarchies

A relation type flagged with a parent end is a parent relation
([schema-modeling.md](schema-modeling.md#parent-relations)); together, the relations of
every parent relation of the ontology form its hierarchy. The parent rules and leaf-only
deletes bind every client through every lens, and follow every parent relation of the full
schema whatever the lens shows
([ontology-lenses.md](ontology-lenses.md#the-lensfull-schema-asymmetry)). A
[ruleset's anchor](rulesets.md#anchor) limits a client's writes further.

### The parent rules

A relation create of a parent relation is checked once, in the service, against the cached
schema, with its other faults:

- **A child that already has a parent** is refused on the child end — `toEntityId` for a
  `source` parent end, `fromEntityId` for a `target` one — whichever parent relation gave
  it that parent.
- **A parent that is the child itself, or one of its descendants,** is refused on the
  parent end: the relation would close a cycle.

Neither refusal names the existing parent. An end that already has an endpoint error is
not checked again. Updating a parent relation changes only its properties, so nothing is
checked; deleting one makes the child a hierarchy root, which may then take a new parent
— except through a ruleset with an anchor, which refuses it for the anchor's hierarchy.
The checks lock nothing; the race this leaves is in
[rulesets.md](rulesets.md#accepted-races).

### The create with a parent relation

An entity create may carry `parentRelation`: the key of a parent relation whose child end
is the new entity's type, the parent's id (`parentId`) or identity (`parentIdentity`), and
optionally the relation's own properties.
The new entity and that relation are written in one transaction, or not at all; the
relation runs from parent to child for a `source` parent end and from child to parent for
a `target` one. The response is the created entity.

It is validated exactly as a relation create, with every fault collected together with
the entity's own under `parentRelation.type`, `parentRelation.parentId` (or `parentRelation.parentIdentity`) and
`parentRelation.properties.<key>`: the relation type must be visible through the lens,
must be a parent relation, and must have the entity's type at its child end; the parent
must exist with the type of the parent end, checked against the full schema; the relation's
properties follow the write rules. The parent rules need no check, since a new entity has
neither a parent nor a descendant. A malformed `parentRelation` is rejected as a request
of the wrong shape. Without it, the new entity is a hierarchy root; a ruleset with an
anchor requires it for the types of the anchor's hierarchy
([rulesets.md](rulesets.md#what-is-held)).

### Leaf-only deletes

An entity that still has children — it is the parent end of at least one relation of any
parent relation — cannot be deleted: the refusal is a conflict, "This entity has children;
delete them first", naming no type, id or count, and nothing is deleted. A hierarchy is
therefore deleted bottom-up. A leaf is deleted as any entity is, with its relations. In an
ontology without a parent relation nothing is checked.

### The path read

The path of one entity is its [hierarchy path](../glossary.md#hierarchies): the
entity's ancestors, root first, followed by the entity itself, each as its type key, id,
identity and name. A hierarchy root's path is the entity alone. Through a lens the path starts below
the nearest ancestor whose type the lens hides, or that is reached over a parent relation
the lens hides, so it never names a hidden entity or one above it. `name` is the value of the type's name property, and null when unset or hidden by
the lens; `identity` is null when the type has none, or none the lens shows. An entity of a type the lens hides, a missing entity, or an id of another type is
not found, as on the entity read. On data that the accepted race left with two parents,
the path lists every visible ancestor the walk reaches.

Entity reads themselves carry no path.

## Validation

Every write runs the same pipeline, and the caller sees it as one verdict rather than a
sequence of them.

| Step | Effect |
|---|---|
| Unknown properties | Any key not defined on the type is rejected, named individually. System properties are rejected the same way, since no definition ever bears their names. |
| Required check *(creation)* | A required property that is absent or explicitly null and has no default is rejected. |
| Defaults *(creation)* | Every property with a default that the caller did not supply receives it. |
| Coercion | Each supplied value is converted to the property's declared data type, or rejected. |

An entity of a type with an identity is also checked for its identity: no identity property
may hold an empty string, the identity may be at most 512 code points, and no other entity
of the type may hold it (`IDENTITY_TAKEN`, a conflict rather than a field error).

**All errors are collected.** One rejected write names every offending field at once,
keyed by property, so a caller can correct it in one round trip rather than discover
faults one at a time.

**Coercion is strict, and it is conversion, not guessing.** The write path applies the
declared data type unchanged; the seven data types and exactly what each one accepts and
rejects are tabulated in [schema-modeling.md](schema-modeling.md#data-types). Dates and
date-times are stored as temporal values, not as text, and read back as temporal values.

Which properties a write must carry, which are filled in for it, and what happens when a
default cannot be coerced are the property definition's own rules —
[schema-modeling.md](schema-modeling.md#required-and-default) has the three states
`required` and `default` combine into, and the two ways a bad default can fail. One
consequence belongs to the write path itself: defaults come from the full schema while
validation uses the lens ([architecture.md](../architecture.md#lens-scoping)), so a
property the lens hides still receives its default and an entity created through a narrow
lens stays valid under a wide one.

## Partial updates

An update carries only the properties it changes. Anything absent from the payload keeps
its stored value, and defaults are **not** re-applied — a default acts at creation only.

**Null means remove.** An optional property set to null is deleted from the instance, not
set to an empty value; a subsequent read omits the key entirely. Null on a **required**
property is rejected. Removal is exactly the operation the required flag forbids, and no
default is substituted to rescue it: the property is required, so the instance must keep a
value, and the caller must supply the replacement in the same request.

Consequently, on **creation** an explicit null differs from an omitted key only for
properties with no default: with a default, both paths take the default, so null cannot be
used to create a property-less instance.

An update whose payload survives validation but changes nothing returns the current
instance unchanged, and does not advance the update timestamp.

## System properties

Server-managed, always readable, never writable. Their names — and the one exception to the
underscore convention, a relation's endpoint ids — are listed in
[architecture.md](../architecture.md#instance-level). One further name appears only here:
in neighbourhood results each relation carries `direction`, the edge’s orientation relative
to the starting entity. If the relation type also declares a property named `direction`,
ordinary relation reads return its stored value when the lens exposes it. Neighbourhood
results always use this field for the orientation.

Internal bookkeeping — embedding vectors, document length counters — is stripped before a
response is built and never appears, under any projection.

## Listing

A list request names one entity type or one relation type and returns `items` plus `total`,
`limit` and `offset`. `total` is the count of all matches, not of the page.

**Pagination.** A page size and an offset, both bounded — the permitted range and the
defaults are with the parameter in
[interfaces](../interfaces/README.md#listing-sorting-filtering). An out-of-range page size is
rejected, so there is no way to pull more than one capped page in a single call.

**Sorting.** `sort` accepts any property key of the type as exposed by the lens, plus the
creation and update timestamps and, on an entity type with an identity the lens shows,
`_identity` (which also filters, as a `string` property), and defaults to the creation timestamp ascending. Anything
else is a validation error naming the field. The timestamps are accepted both by their
system names and by underscore-less aliases; the aliases exist only for sorting and name
nothing in a response. Where instances lack the sort property, their relative position is
unspecified.

**Literal text search.** Entity lists accept a free-text term, whose matching rules belong
to [search.md](search.md#literal-matching). One behaviour is peculiar to listing: when the
type has no exposed string property at all the term is **silently ignored**, returning the
unfiltered list rather than nothing. Relation lists take no free-text term.

**Property filters.** Any number of filters may be combined; they and the free-text term
are ANDed. The operator suffixes themselves, and the parameter form that carries them, are
in [interfaces](../interfaces/README.md#listing-sorting-filtering). What matters here is how a
filter is evaluated: values arrive as text and are coerced to the property's data type by
the same rules as writes — except under the substring operator, which compares as text and
therefore accepts anything. Every comparison, negation included, is evaluated against a
value that is there: an instance lacking the property matches neither `status=archived`
nor `status__ne=archived`, because the negation asks for a value that exists and differs,
not for the absence of one. An unknown property, an unrecognized suffix or an uncoercible
value is a validation error. **Faults are collected**, as they are on writes: one rejection
names every faulty filter of the request at once, each under the filter key as sent
(`age__gt`, not `age`) with its own detail, and a filter key carries at most one fault. The
rejection's message lists the distinct faults, so a lone fault reads as it always did. The
operator is
taken as the segment after the **last** double underscore, so a property whose own key
contains a double underscore cannot be filtered.

**Existence filters.** `__exists` and `__missing` ask whether a value is there at all,
and take a boolean flag rather than a comparison value: `email__exists=true` keeps the
instances carrying an email, `email__missing=true` — the readable spelling of
`email__exists=false` — the instances without one. A property written as null is absent;
so is one never written. The property's data type plays no part, so a document property
is testable like any other and nothing but the flag is coerced; a flag that is not a
boolean is a validation error under the filter key. The subject may also be a query path
(below), or on entity lists a bare relation type (further below).

Relation lists additionally filter by source id, target id, or both, which is how the
relations of one entity are enumerated with a real total — the traversal operation below
does not provide one.

### Query paths

A filter key on an **entity** list may cross exactly one relation type and name a
property reached through it — a property of the related entity,
`filter.<relationTypeKey>[:out|:in].<propertyKey>[__<op>]`, or a property stored on the
relation itself, `filter.<relationTypeKey>[:out|:in]@<propertyKey>[__<op>]`. Listing
persons with `filter.works_for.name=Acme` returns the persons employed by Acme; listing
companies with `filter.works_for.age__gt=30` returns the companies with at least one
employee over thirty. Listing persons with `filter.works_for@role=CTO` returns the
persons who hold a CTO employment; listing companies with
`filter.works_for@since__lt=2025-01-01` returns the companies with an employment that
began before 2025. No schema key may contain a dot, an at sign or a colon, so a path is
never mistaken for a property key.

A path needs no schema declaration beyond the relation it follows. This keeps a related
property filter available as soon as its relation exists, without a second schema object
to keep in sync, and avoids flattening relations into properties just to filter a list.
For longer paths, [OQL](oql.md) supports multi-hop patterns. A retriever can also use
its own configured exact filters of up to two hops
([retrievers.md](retrievers.md#the-configuration)).

- **Direction is derived, or marked.** When the listed type is only the relation type's
  source, the path is followed outgoing, to the target; when it is only the target,
  incoming, to the source. The relation segment may carry a direction marker, `:out` or
  `:in` — `filter.works_for:out.name=Acme` — and a marker must agree with the derived
  direction; one that contradicts it is rejected, naming the direction the schema allows.
  On a self-relation, whose source and target are both the listed type, the marker is
  required: listing persons with `filter.manages:out.name=Bob` returns the persons who
  manage a Bob, `filter.manages:in.name=Alice` the persons managed by an Alice, and a
  path without a marker is rejected, naming both forms.
- **The two forms differ only in where the property lives.** `.` reads the related
  entity's property; `@` reads the relation's own property, and the related entity is
  never read. Both cross the relation type under the same rules — direction, matching,
  coercion, fault collection, and the lens exposing the relation type together with the
  related entity type — and combine freely with each other and with plain filters.
- **Matching is existential.** An entity matches when at least one relation of the type
  satisfies the condition — one whose related entity carries a matching value for the
  `.` form, one that carries it itself for the `@` form. Conditions are independent: two
  paths through the same relation type may be satisfied by two different relations, and
  paths combine with each other and with plain filters by AND. An entity with no
  relation of the type never matches — no null semantics, as with an absent property.
- **The value is coerced by the final property**, exactly as a plain filter is coerced by
  its own; the substring operator stays textual. Under a comparison, a path cannot end in
  a `document` property.
- **Existence rides the same path.** `filter.works_for@role__missing=true` returns the
  persons with an employment that carries no role; `filter.works_for.founded__exists=true`
  the persons employed by a company with a founding date. As on a plain filter, the final
  property's data type plays no part, so the path may end in a `document` property:
  `filter.works_for.profile__exists=true` returns the persons employed by a company with a
  profile. The quantifier is the same
  existential one: at least one relation of the type reaches a value that is present, or
  absent, so an entity with no relation of the type matches neither form. Whether the
  entity has any relation of the type at all is the next section's question.
- **Resolution uses the lens-scoped schema**, at query time. Nothing is declared or
  stored: every exposed relation type is queryable the moment it exists. A path sees
  the lens-scoped schema and nothing else: one through a relation type, a related
  entity type or a property the lens hides fails exactly as one through something that
  does not exist, and a fault's detail lists only what the lens exposes.

Path faults are collected under their filter keys like every other: an unknown first
segment (the detail lists the listed type's property keys and the relation types
touching it), a relation type that does not touch the listed type, an unknown property
on the related entity type or on the relation type (the detail lists that type's
property keys), more than one relation segment, a document-typed final property under a comparison, a
self-relation path without a direction marker, and a marker that contradicts the
derivable direction; text after the colon that is neither marker makes the first segment
unknown. Paths are a filter feature only: `sort` rejects them, `fields` treats
them as any unknown name, no response ever carries a path value, and the relation list
rejects them with a message saying so. Semantic search takes them under its own rules
([search.md](search.md#scope-and-filters)).

### Relation existence

Under `__exists` or `__missing`, and only there, a filter key on an **entity** list may be
a relation type alone — `filter.<relationTypeKey>[:out|:in]__exists=true` or
`__missing=true` — asking whether the entity has any relation of the type, in the
direction implied by the schema. Listing persons with `filter.works_for__missing=true`
returns the persons employed nowhere; listing versions with
`filter.supersedes__missing=true` returns the current ones — the entities no newer entity
supersedes — which is the invariant a derived flag such as "is current" would only
approximate, and the reason no such flag needs to be stored or kept consistent.

- **The relation segment resolves as a query path's does.** The relation type must be
  exposed together with the entity type at its other end, must touch the listed type, and
  is followed outgoing from its source type or incoming from its target type; a marker must
  agree, and on a self-relation it is required — `filter.manages:in__missing=true` for the
  persons nobody manages, `filter.manages:out__exists=true` for the managers. The same
  faults are collected under the same keys, worded for a relation filter rather than a
  path.
- **A property of the listed type wins.** When the listed type declares a property whose
  key is also a relation type's, the bare key tests the property; a direction marker names
  the relation type unambiguously.
- **Absence is an anti-existence test, never a comparison.** `__missing=true` holds when
  no relation of the type reaches the entity in that direction — nothing about the
  relation or the related entity is read or compared. `__exists=true` is the plain
  existential, and combines with every other filter by AND: `filter.works_for__exists=true`
  with `filter.manages:in__missing=true` lists the employed persons at the top of their
  reporting lines.
- **A relation type takes no comparison.** `filter.supersedes=x` and
  `filter.supersedes__ne=x` are validation errors naming the two operators the key takes
  and the query-path alternative. Relation lists take no relation subject at all: there a
  relation type key is an unknown property.

## Field projection

Any read that returns entities accepts `fields`: a list of property keys to keep. It is a
response-shaping filter, applied after scope filtering, so it can only narrow what the lens
already allows. Unknown names are not an error; they simply match nothing.

Some system fields survive projection unconditionally, so that a result stays identifiable.
Which ones, per read, is tabulated in
[interfaces](../interfaces/README.md#field-projection) alongside the routes that accept a
projection at all.

Projection is the one way to obtain a document property's real content inside an entity
payload: naming it in `fields` returns the text instead of the stub. The stub itself, and
the only other route to the content, are in
[documents.md](documents.md#the-stub-read-model). Write responses accept no projection — a
created or updated entity always comes back whole, with documents stubbed.

## Traversal

The neighbourhood operation returns one entity together with the entities directly
connected to it and the relation that connects each.

- **Direction** is `outgoing`, `incoming` or `both`, defaulting to `both`.
- **Relation type** may be named to restrict the traversal to one type. An unknown or
  out-of-scope type key is not an error; it simply yields no neighbours.
- **The limit is one shared budget, and `both` spends it unevenly.** Outgoing edges are
  taken first, up to the whole limit; incoming edges receive only what is left over. The
  result is therefore *not* balanced across the two directions, and an entity with at
  least as many outgoing edges as the limit allows comes back with **no incoming
  neighbours at all** — which reads as "this entity is pointed at by nothing" and is not.
  Asking for each direction separately is the way to see both.
- **No total and no offset.** The result says nothing about how many neighbours were left
  out. Counting or paging them means listing the relation type filtered by endpoint id
  instead.

Each entry carries the relation — with its `direction` — and the neighbour entity.
Relations whose type the lens does not expose are dropped from the result entirely, taking
their neighbour with them.

Two projections apply independently: `fields` shapes the centre entity **and** every
neighbour entity, `relationFields` shapes the connecting relations.

One trap: a neighbour is filtered to the lens only when its own entity type is in scope. A
lens that admits a relation type without admitting both of its endpoint types will return
those endpoint entities with all of their properties, not the scoped subset. Document
values are stubbed even then.

## Through the interfaces

The full index of routes and tools is [interfaces](../interfaces/README.md). All of the below
is runtime, addressed through one ontology and one lens — the same type key in another
ontology names disjoint data that no operation here can reach.

| Operation | REST | Runtime MCP |
|---|---|---|
| Entity lifecycle | create, list, read, update, delete under the entity route family | `create_entity`, `list_entities`, `get_entity`, `update_entity`, `delete_entity` |
| Relation lifecycle | same five under the relation route family | `create_relation`, `list_relations`, `get_relation`, `update_relation`, `delete_relation` |
| Traversal | neighbours of one entity | `get_neighbors` |
| Path | the path of one entity | `get_path` |

REST carries filters as `filter.<property>` query parameters and repeats `fields` per
value; MCP takes a filters object and a list, with the same keys and the same operator
suffixes. The parent relation of a create is `parentRelation` in the REST body and
`parent_relation`, with `parent_id` or `parent_identity`, as the MCP argument. The MCP
tools that name an entity take `entity_identity` beside `entity_id`, and the relation tools
`from_entity_identity` and `to_entity_identity` beside the ids; MCP names a fault by the REST
key. Both reach the same service, so every rule above holds identically. MCP clamps
`limit` and `offset` into range instead of rejecting them, where REST rejects out-of-range
values.

In the web UI, the data workbench is the surface for all of this: a per-type table with
sorting, filtering, text search and paging, an entity detail view with inline property
editing and a neighbour list, and a graph explorer built on the same traversal operation.
See [product surface](../product-surface/README.md).
