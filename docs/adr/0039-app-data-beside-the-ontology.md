# App data beside the ontology

Current behavior: [App data](../capabilities/app-data.md)

## Context

Client applications need to keep data for their own operation, such as which entity
corresponds to which one on another server. It is no knowledge of the ontology, yet it
belongs to one ontology and should live and die with it.

## Decision

Each ontology has one store of JSON records beside its schema and instance data. It is
addressed through a lens, which decides who may read and write but never filters what is
stored.

## Consequences

Every reader of any lens sees all of the ontology's app data, so an application must not
store there what a lens hides. App data is not written together with instance data: an
application makes two calls and handles a break between them.

## Rejected

- **Entities of hidden types.** The bookkeeping would still stand in the graph and in the
  search indices, and every application would add types to the ontology's schema.
- **App data stored separately per lens.** The same data is needed through several lenses,
  so an application would have to keep copies of it in step.
