# Journal

The journal is a numbered list of the changes to one ontology's entities and relations.
Every transaction that changes some leaves one **entry**, written in that same transaction
and numbered in the order the transactions were saved. It says what was created, changed or
deleted, and which values stood there before.

For example, an application keeps a copy of an ontology's data. Instead of reading
everything again to compare, it asks "what came after number 41?" and learns of exactly the
changes since, deletions included.

It is not the journaling by which databases and file systems protect themselves against a
crash.

The journal is **off** until an Ontology Administrator [switches it on](#settings).
Vocabulary: [glossary](../glossary.md#journal). Why it is written this way:
[ADR 0040](../adr/0040-journal-captured-in-the-writing-transaction.md).

## What an entry holds

| Field | Meaning |
|---|---|
| `seq` | the **journal sequence number**, counted from 1 in each ontology |
| `at` | when the entry was written, by the database's clock |
| `note` | the [changeset's](changesets.md) note as it was at the commit; `null` without one, and always for a direct write |
| its objects | every entity and relation the transaction created, changed or deleted, each once |

An object is an entity or a relation: its id, its type, the action — `create`, `update` or
`delete` — and, for a relation, the ids of both ends. An update names the properties that
were changed, set or removed. Names of entities are not part of an entry, only their ids.

**Only `seq` gives the order.** `at` is for display and for the [retention](#retention);
nothing can be asked for by time.

| Written by | Leaves |
|---|---|
| A direct write | one entry; an entity created with its parent relation is one entry with two objects |
| A [commit](changesets.md#the-commit) | one entry for the whole changeset |
| Deleting an entity | one entry that also names every relation deleted with it |
| A write that changes nothing, such as the same value again | no entry; in a commit, an unchanged object is not named |
| A staged write, a check, a rejected commit, a discard | no entry |
| A change of the design | no entry, even when it makes entities invisible |
| [App data](app-data.md) | no entry |

An entry never changes once it is written, and it does not say who made the change.

## What can be relied on

While the journal is on:

- **No gap.** The entries kept have consecutive numbers. A write that fails uses none up, and
  none is given twice.
- **Commit order.** Whoever can read an entry can also read every kept entry before it. None
  appears later with a lower number.
- **Together or not at all.** A change and its entry are saved in one transaction.
- **Complete.** No change to an entity or relation is missing, whichever way it was written.
- **One state.** All fields of an answer are read from the same state of the data.

The price is that writes of one ontology finish one after the other, on however many
servers: each waits for the one before it to be saved. A write that waits more than five
seconds is refused as a conflict and has changed nothing. Reading, other ontologies, and
ontologies whose journal is off are not affected.

## Reading

The journal is read through a lens, at three levels, so that a list never carries values:

| Level | Question | Paged by |
|---|---|---|
| Entries | What happened after number 41? What happened last? | `after` or `before`, and `limit` |
| One entry | Which objects belong to number 43? | `limit` and `offset` |
| One object in an entry | Which values were there before, which after? | — |

**Entries.** With `after` they are ascending, otherwise descending: the newest, or those
below `before`. An entry brings its objects along, up to 100 of them. With more than 100,
`objects` is `null` rather than cut short, and the entry has to be read itself.
`objectCount` always tells how many there are.

Beside the entries, the list answers `head`, the highest number given so far; `oldest`, the
lowest one still kept, or `head + 1` when there is none; and `design`, the ontology's
[design revision](../architecture.md#design-revision).

**One entry** pages through its objects: entities first, then relations, each by id.

**One object** has the value of each property before and after: for an update only what
changed, for a create or a delete every property that had a value. `null` means that the
property had no value there. Documents come in full text, old and new.

### History of an element

`objectId` narrows the first two levels to one entity or relation: the object with that id
itself, and every relation that has it at either end. `objectCount` and the limit of 100
then count only these. A deleted entity keeps its history, and an id that is unknown, or
hidden by the lens, has an empty one.

### Following the journal

1. Read `head` and remember it, then read the data.
2. Ask for the entries after the number remembered. When the page is full, go on after its
   last entry. When it holds fewer than `limit`, there are no more: remember `head` of that
   answer, not the number of the last entry. The lens may show nothing of the newest entries,
   and once those are deleted a lower number would look like a loss.
3. Where `objects` is `null`, read the entry itself, or read the data again.
4. When the number remembered is below `oldest - 1`, entries in between have been deleted:
   read the data again.
5. When `design` differs from the last answer, what the lens shows may have changed without
   an entry: read the schema and the data again.

OntoForge does not know who follows the journal or how far anyone has read.

## Through a lens

The lens filters the journal completely. Objects of a type it hides are missing, and so is an
update of hidden properties only. An entry that has nothing left is not listed, and nothing
counts what is hidden. **Numbers missing between `oldest` and `head` are therefore normal**:
something changed there that this lens does not show. An application that needs every change
uses an unscoped lens.

The filter is the lens and the schema as they are now, not as they were when the entry was
written. A deleted type is like a hidden one. Types and properties are matched by key: when a
new type gets the key of a deleted one, a lens that shows the new type shows the kept entries
of the old one too.

Two things are visible through every lens: that a number was given, and the `note` of an
entry that has a visible object. A note is free text and is not filtered.

An entry or an object that is hidden, no longer kept or never existed is not found in each
case, so the answer does not reveal which it is.

## Settings

Each ontology has two settings, for its Ontology Administrator:

| Setting | Meaning | At first |
|---|---|---|
| `enabled` | whether the journal is on | `false`, for every ontology |
| `retentionDays` | how many days an entry is kept at least; `null` keeps every entry | `null` |

**Switching the journal off deletes it, at once and for good**: every entry, and the count.
Switched on again, it is a new journal that starts at number 1. The retention setting stays.
Entries exist only from the moment the journal was switched on.

Neither setting is part of the design: changing one does not advance the design revision.
Switching waits for running writes, and is refused as a conflict when that takes more than
five seconds.

### Retention

With `retentionDays` set, entries older than that are deleted in the background once an hour,
the oldest first and always whole. Until the next pass, expired entries can still be read.
Deleting never leaves a gap: it stops at the first entry that has not expired. The numbers go
on afterwards.

## Errors

| Case | Answer |
|---|---|
| The journal is off, at each level | `409 RESOURCE_CONFLICT` with `details.code` of `JOURNAL_OFF` |
| `after` and `before` together, `limit` outside 1 to 1000, `objectId` more than once, a number that is not whole or below 0, `retentionDays` below 1 | `422 VALIDATION_ERROR` with `details.errors` |
| `after` is greater than `head`: that number was never given | `422 VALIDATION_ERROR` with `details.fields.after` |
| The entry, or the object in it, is hidden, no longer kept or never existed | `404 RESOURCE_NOT_FOUND` |

## Who may read it

Whoever may read the data of a lens may read the journal through it, which includes values
that were overwritten or deleted since
([authentication.md](authentication.md#the-journal)). A [ruleset](rulesets.md) does not limit
it.

## Not possible

- Seeing who made a change.
- Reading the data as it was at an earlier number, or undoing an entry.
- Being notified of a new entry; an application asks.
- Searching the journal: it is in no search index, and queries do not reach it.
- Writing on the condition that nothing was written since a given number.
- Carrying the journal or its settings to another ontology by [transfer](transfer.md).

Deleting the ontology deletes its journal.

## Through the interfaces

| | REST | MCP | Web UI |
|---|---|---|---|
| Read entries, one entry, one object's values | [below a lens](../interfaces/runtime-rest.md#journal), also below a ruleset | — | the Workbench's [Journal page](../product-surface/workbench.md#journal); "History" on an entity's page |
| Read and change the settings | [modeling routes](../interfaces/modeling-rest.md#journal-settings) | — | the Studio's [Settings page](../product-surface/studio.md#settings) |
