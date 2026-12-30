# Releasing

How to release a new version of OntoForge.

## Versioning

OntoForge uses two levels of versioning:

- **System version** — the git tag (e.g., `v0.2.0`). Represents the overall OntoForge release and triggers the CI pipeline.
- **Component versions** — defined in each component's package file:
  - Backend: `version` in `server/package.json`
  - Frontend: `version` in `frontend/package.json`

Component versions are embedded in container image labels during the build. Both components version in lockstep with the system version: the git tag `v{x.y.z}` always matches `version` in `server/package.json` and `frontend/package.json`.

## Release Process

1. Bump component versions in `server/package.json` and `frontend/package.json`
2. Sync lock files: `npm install --package-lock-only` in `server/` and `frontend/`
3. Commit the version bump (include both manifests and lock files)
4. Tag: `git tag v{version}` (e.g., `git tag v0.2.0`)
5. Push the branch, then that one tag by name:
   ```bash
   git push origin main
   git push origin v{version}          # the tag from step 4 — never a hardcoded one
   ```

Never push with `--tags`. It publishes every local tag, and tags that exist only
locally — milestone or working markers — must stay local. Only release tags belong on
the remote.

The tag push triggers the GitHub Actions workflow (`.github/workflows/release-images.yml`), which runs `make release` to build and push container images to GHCR.
A tag with a suffix (e.g. `v8.0.0-beta.1`) is a pre-release: its images get only the version tag, never `latest`.

## Deploying a release

Releasing builds the images; deploying them is the operator's step. A release that keeps
the storage version replaces the servers one by one, as a normal rolling update. A release
that raises it starts only after every older server has stopped: stop them all, then start
the new image. Backing up the database first is the operator's business. Its release notes
say that the storage version rises.

## Storage upgrades

The storage version is its own number, not the release version — see the
[storage lifecycle](../storage-adapters/contract.md#lifecycle). It lives with its upgrade steps in
`server/src/adapters/postgres/storageVersion.ts`. Each step carries its own statements
and shares nothing with the DDL, so a major release can delete the steps without
touching anything else.

**A release that changes the PostgreSQL layout** (a table, column, index, function or trigger):

1. Change the ontology DDL — new storage is always created at the current layout.
2. Add one upgrade step that only adds — tables, columns with a default, indexes,
   functions, triggers — and raise `STORAGE_VERSION` to it. Never edit a released step.
3. `tests/integration/postgres/storage-version.test.ts` must still prove that upgraded
   storage equals freshly created storage.
4. When it changes columns of `entity` or `relation`, check the trigger function
   `journal_capture`, which reads them: PostgreSQL does not check a function's body then
   ([how the journal is stored](../storage-adapters/postgresql.md#how-the-journal-is-stored)).

**A major release clears the upgrade steps out:**

1. Delete the upgrade steps of the previous major line and set `OLDEST_UPGRADABLE_VERSION`
   to the version it ended on.
2. Renaming or removing storage happens only here, as the major release's own step.
3. Freeze the oldest upgradable layout as SQL produced by the last release of the
   previous major line (`server/tests/fixtures/storage-<x.y.z>.sql`), delete the previous
   frozen layout, and start the upgrade test from the new one.
4. A step that rewrites the contents of `entity` or `relation` disables their triggers for
   it and starts every enabled journal anew: it deletes the entries, sets the counter to 0 and
   leaves the journal on.
5. Write what operators must do before booting the major release against existing
   storage into the release notes, under "Upgrading from <previous major>".

## Local Build

```bash
make release VERSION=0.2.0              # Build locally
make release VERSION=0.2.0 PUSH=true    # Build and push
```
