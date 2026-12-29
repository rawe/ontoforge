# App data

App data is a store beside an ontology's schema and instance data in which client
applications keep JSON values they need for their own operation. OntoForge stores the
values without knowing what they mean and never checks their content.

For example, an application copies entities between two servers and has to remember which
entity here corresponds to which entity there. That mapping is no knowledge of the
ontology, so it is app data: entities and relations stay reserved for what the ontology
models, and nobody creates entity types for an application's bookkeeping.

Vocabulary: [glossary](../glossary.md#app-data). Why it is a store of its own, one per
ontology: [ADR 0039](../adr/0039-app-data-beside-the-ontology.md).

## What belongs there

App data belongs to exactly one ontology, and every lens of that ontology reaches the same
app data. **No lens filters it.** Whoever may read through any lens of the ontology can
read all of its app data. An application therefore stores nothing there that a reader of
the ontology must not see, and no copies of content a lens hides.

## Records and collections

App data consists of **records**. Each lies in a **collection**, under a **key** that is
unique in that collection:

```text
ontology
└── collection   my-app.mapping
    ├── key 7f3a → { "remoteId": "c91e" }
    ├── key 81b0 → { "remoteId": "d02a" }
    └── key 9c2d → { "remoteId": "e77b" }
```

| Field | Type | Rule |
|---|---|---|
| `collection` | text | 1 to 64 characters |
| `key` | text | 1 to 512 characters, unique in its collection |
| `value` | JSON | any JSON value: object, list, text, number, `true`, `false` or `null` |

A record has no other field — no version and no timestamps.

**The application assigns the key.** Unlike an entity's id, a record's key is never
generated: the application alone decides where a record lies and keeps its keys distinct.
Writing to an existing key replaces the record.

**A collection is neither created nor deleted.** It appears with its first record and is
gone with its last.

### Names

These rules hold for `collection` and `key` alike:

- Every character is allowed except control characters (U+0000 to U+001F and U+007F) and
  lone surrogates. Length counts Unicode code points.
- `.` and `..` are refused, because URL libraries resolve them as path steps.
- Comparison is exact: case and spaces count, and nothing is trimmed or normalized.

By convention, a collection is named `{app-slug}.{name}`: the slug names the application,
the name the content.

| Collection | Application | Content |
|---|---|---|
| `my-app.mapping` | `my-app` | which entity here corresponds to which one on another server |
| `my-app.pending` | `my-app` | transfers under way |
| `other-app.settings` | `other-app` | another application's settings |

This is a convention only. OntoForge does not check it and derives no rights from it: every
application that may write can write every collection.

### Values

A value comes back as the same JSON value, `null` and texts holding any character, U+0000
included, among them. A stored `null` is a record, not a missing one.

Two things are not guaranteed: the order of an object's fields, and numbers beyond the
precision or range of an IEEE 754 double. An application that needs either keeps it as
text.

## Writing

There are two ways to write. Both take effect at once.

**One record** is put or deleted at its own URL. A put creates the record or replaces its
whole value, and says which of the two it did. There is no partial change, because
OntoForge does not know how a value is built. Deleting a missing record is not found.

**A batch** is a list of operations sent in one request:

| `operation` | Other fields | Effect |
|---|---|---|
| `put` | `collection`, `key`, `value` | creates the record or replaces its whole value |
| `delete` | `collection`, `key` | deletes the record; a missing one is no error |

For example, a transfer has completed: the application stores the mapping and removes its
note that the transfer is under way.

```json
[
  { "operation": "put", "collection": "my-app.mapping", "key": "7f3a", "value": { "remoteId": "c91e" } },
  { "operation": "delete", "collection": "my-app.pending", "key": "t-42" }
]
```

- **All or nothing.** Either every operation of the list takes effect or none does.
- **At least one operation**, and no upper bound of their number.
- **Each record at most once.** The order of the operations therefore has no meaning.
- **Repeatable.** Sending the same list again leads to the same state as long as no other
  caller writes in between, so an application may resend it when a connection broke before
  the answer.

**The last writer wins.** When two callers write the same record, the later write stands,
and neither is told. An application that must prevent this arranges it itself.

## Listing

Two lists exist: the collections that hold at least one record, by name, and one
collection's records with their values, by key. Both are in ascending code point order. A
collection without records is an empty list, not an error.

Both are paged by `limit`, 50 when left out, and `offset`, and answer the `total` before
paging. `limit` has no upper bound, so an application can load a whole collection in one
call: `limit=100000` on a collection of 120 records answers all 120. When records appear or
disappear between two calls, the pages after them shift, and an element can be missed or
come twice. Loading everything in one call avoids that: a page and its total always show
one state.

There is no search and no filter by content.

## Limits

The only limit is the size of one request, `REQUEST_BODY_LIMIT` in the server's
[configuration](../../README.md#configuration). It bounds a value and a batch alike.
Nothing bounds the number of records of a collection or an ontology.

## Errors

The [error envelope](../interfaces/README.md#errors) is the shared one. A write refused
with one of these errors has changed nothing.

| Case | Answer |
|---|---|
| A read or a single delete names a record that does not exist | `404 RESOURCE_NOT_FOUND` with `details.code` of `APP_DATA_NOT_FOUND` |
| The ontology or the lens is unknown, or the caller may not know of it | `404 RESOURCE_NOT_FOUND` without a `details.code` |
| A name that breaks the rules, a missing `value`, an unknown field or `operation`, a record named twice, an empty list, a `limit` below 1, an `offset` below 0, or either not an integer | `422 VALIDATION_ERROR` with `details.errors` |
| The body is not valid JSON | `400 INVALID_JSON` |
| The request is too large | `413 PAYLOAD_TOO_LARGE` |
| Another write to the ontology's app data holds this one up for more than 5 seconds | `409 RESOURCE_CONFLICT`; the request may be sent again |

Each entry of `details.errors` is `{path, message}`, its path the place in the request,
counted from 0: a batch whose third operation lacks its value names `/2/value`.

Writes to one ontology's app data run one after the other, which is what the last case
waits for. Reads wait for nothing, and no write waits for a write to instance data or a
change of the design.

## Who may read and write

With authentication on, the caller's role on the lens in the URL decides: a Reader and a
Proposer read, a Writer also writes ([authentication.md](authentication.md#app-data)). With
it off, every caller reads and writes.

## Relation to the rest of OntoForge

| Area | Behavior |
|---|---|
| Entities, relations, types | Unrelated. App data about a deleted entity stays; the application removes it |
| [Changesets](changesets.md) and schema proposals | A write of app data is never staged and never part of a commit. An application that writes instance data and app data makes two calls, and handles a break between them itself |
| [Design revision](../architecture.md#design-revision) | A write of app data neither checks nor advances it |
| [Lenses](ontology-lenses.md) | They decide who may call, never what is shown. Deleting a lens leaves the app data |
| [Rulesets](rulesets.md) | Unrelated. App data has no routes below a ruleset's URL |
| Search, the graph, [OQL](oql.md), a lens's schema, MCP, [assistants](agents.md) | App data does not appear |
| [Transfer](transfer.md) | Not part of the format. An import leaves the target's app data as it is |
| Deleting the ontology | Deletes its app data |

## Through the interfaces

| | REST | MCP | Web UI |
|---|---|---|---|
| List collections and records, read a record | [below a lens](../interfaces/runtime-rest.md#app-data) | — | the Workbench's [App data page](../product-surface/workbench.md#app-data) |
| Put or delete one record | the record's URL | — | the same page |
| Write a batch | one route | — | — |
