# A journal captured by the database and numbered at the end of the writing transaction

Current behavior: [Journal](../capabilities/journal.md) and
[how it is stored on PostgreSQL](../storage-adapters/postgresql.md#how-the-journal-is-stored)

## Context

Client applications that keep a copy of an ontology's data need to learn what changed since
they last looked, deletions included, without reading everything again. They can rely on such
a list only when nothing is missing from it and nothing is inserted later below a number they
have already read.

## Decision

Each ontology can keep a journal: one numbered entry per transaction that changes entities or
relations, written in that transaction. On PostgreSQL triggers on the two instance tables
capture the changes, and the number is taken as the last step before `COMMIT`, under a lock
on the ontology's counter.

## Consequences

Writes of one ontology with its journal on finish one after the other. OntoForge is read far
more than it is written, so that is accepted for numbers without gaps in commit order. The
adapter has logic in the database: whoever changes the columns of the instance tables has to
check the trigger function, which PostgreSQL does not do.

## Rejected

- **A database sequence for the numbers.** A rolled-back transaction leaves a gap that looks
  like a missing entry, and a transaction that takes its number early can be saved after one
  with a higher number: a reader that is past it never sees it.
- **Timestamps to tell what is new.** Two entries can have the same time, clocks can be set
  back, and a time taken before the commit has the same flaw as an early number.
- **Capturing in each writing method of the adapter.** Completeness would depend on every
  present and future place that writes, and none of them sees the relations that a foreign
  key deletes with their entity.
- **Keeping committed changesets.** They cover only one way of writing, hold only the hash and
  length of a document's old text, and do not name relations deleted along with an entity.
  A finished changeset stays deleted ([ADR 0028](0028-changesets.md)). The
  journal of staged calls rejected there is another thing: a way to store a plan before its
  commit, where this journal records what was saved.
