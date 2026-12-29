/**
 * The authorization service (`access/authorize.ts`) over a mocked
 * registry and lens table: each role against each need, not found for
 * what a caller holds no role in, forbidden for what it knows but lacks
 * the role for; the role level of a lens and the list filters.
 */

import { describe, expect, it, vi } from "vitest";

import type { Access, Caller, Need } from "../../src/access/caller.js";
import type { Assignment, Role } from "../../src/access/store.js";
import { ForbiddenError, NotFoundError, UnauthenticatedError } from "../../src/core/exceptions.js";

const O_FAIR = "00000000-0000-4000-8000-00000000000f";
const O_OTHER = "00000000-0000-4000-8000-00000000000e";
const L_VISITOR = "00000000-0000-4000-8000-0000000000a1";
const L_STAFF = "00000000-0000-4000-8000-0000000000a2";
/** A lens deleted while a role on it was left behind. */
const L_GONE = "00000000-0000-4000-8000-0000000000a3";

const ONTOLOGIES: Record<string, { ontologyId: string; key: string }> = {
  fair: { ontologyId: O_FAIR, key: "fair" },
  other: { ontologyId: O_OTHER, key: "other" },
};
const LENSES = [
  { lensId: L_VISITOR, key: "visitor" },
  { lensId: L_STAFF, key: "staff" },
];

vi.mock("../../src/core/ports.js", () => ({
  getOntologyRegistry: () => ({ getOntology: async (key: string) => ONTOLOGIES[key] ?? null }),
  getModelingStore: async () => ({
    getLensByKey: async (key: string) => LENSES.find((l) => l.key === key) ?? null,
    getLens: async (id: string) => LENSES.find((l) => l.lensId === id) ?? null,
    listLenses: async () => LENSES,
  }),
}));

const { authorize, lensFilter, lensLevel, ownerOf, visibleOntologies } = await import("../../src/access/authorize.js");

let next = 0;
function caller(...roles: [Role, string?, string?][]): Access {
  const principalId = `p${++next}`;
  const assignments: Assignment[] = roles.map(([role, ontologyId, lensId]) => ({
    id: `a${++next}`,
    principalId,
    role,
    ontologyId: ontologyId ?? null,
    lensId: lensId ?? null,
    createdAt: new Date(),
    createdBy: null,
  }));
  const principal = {
    id: principalId,
    kind: "user" as const,
    displayName: principalId,
    email: null,
    username: null,
    status: "active" as const,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastLoginAt: null,
  };
  const value: Caller = { principal, assignments, via: "session" };
  return { kind: "caller", caller: value };
}

const TRUSTED: Access = { kind: "trusted" };
const ANONYMOUS: Access = { kind: "anonymous" };
const PLATFORM_ADMIN = caller(["platform_admin"]);
const CREATOR = caller(["ontology_creator"]);
const ADMIN = caller(["ontology_admin", O_FAIR]);
const READER = caller(["reader", O_FAIR, L_VISITOR]);
const PROPOSER = caller(["proposer", O_FAIR, L_VISITOR]);
const WRITER = caller(["writer", O_FAIR, L_VISITOR]);
const NOBODY = caller();
const LEFTOVER = caller(["reader", O_FAIR, L_GONE], ["writer", O_FAIR, L_GONE]);

const READ: Need = { kind: "lens", operation: "read" };
const WRITE: Need = { kind: "lens", operation: "write" };
const STAGE: Need = { kind: "lens", operation: "stage" };
const COMMIT: Need = { kind: "lens", operation: "commit" };
const UNSTAGEABLE: Need = { kind: "lens", operation: "write", unstageable: true };
const DESIGN: Need = { kind: "lens", operation: "read", orAdmin: true };
const FAIR = { ontologyKey: "fair" };
const VISITOR = { ontologyKey: "fair", lensKey: "visitor" };

type Outcome = "ok" | 401 | 403 | 404;

async function outcome(access: Access, need: Need, params: Record<string, string> = {}): Promise<Outcome> {
  try {
    await authorize(access, need, params);
    return "ok";
  } catch (error) {
    if (error instanceof UnauthenticatedError) return 401;
    if (error instanceof ForbiddenError) return 403;
    if (error instanceof NotFoundError) return 404;
    throw error;
  }
}

describe("authorize", () => {
  it("trusted passes everything; the anonymous only public needs", async () => {
    for (const need of [{ kind: "signed-in" }, { kind: "user-admin" }, { kind: "ontology-admin" }, WRITE] as Need[]) {
      expect(await outcome(TRUSTED, need, VISITOR)).toBe("ok");
      expect(await outcome(ANONYMOUS, need, VISITOR)).toBe(401);
    }
    expect(await outcome(ANONYMOUS, { kind: "public" })).toBe("ok");
  });

  it("platform roles, by name, nothing inherited", async () => {
    const create: Need = { kind: "platform", role: "ontology_creator" };
    expect(await outcome(CREATOR, create)).toBe("ok");
    expect(await outcome(PLATFORM_ADMIN, create)).toBe(403);
    expect(await outcome(ADMIN, create)).toBe(403);
    expect(await outcome(NOBODY, { kind: "signed-in" })).toBe("ok");
  });

  it("user management: Platform Administrators and any Ontology Administrator", async () => {
    const need: Need = { kind: "user-admin" };
    expect(await outcome(PLATFORM_ADMIN, need)).toBe("ok");
    expect(await outcome(ADMIN, need)).toBe("ok");
    expect(await outcome(WRITER, need)).toBe(403);
    expect(await outcome(CREATOR, need)).toBe(403);
  });

  it("an ontology: members and Platform Administrators know it, anyone else gets not found", async () => {
    const member: Need = { kind: "ontology-member" };
    for (const access of [PLATFORM_ADMIN, ADMIN, READER, PROPOSER, WRITER]) expect(await outcome(access, member, FAIR)).toBe("ok");
    expect(await outcome(NOBODY, member, FAIR)).toBe(404);
    expect(await outcome(CREATOR, member, FAIR)).toBe(404);
    expect(await outcome(ADMIN, member, { ontologyKey: "other" })).toBe(404);
    expect(await outcome(PLATFORM_ADMIN, member, { ontologyKey: "nope" })).toBe(404);
  });

  it("ontology administration: its administrator; forbidden for the rest who know it", async () => {
    const admin: Need = { kind: "ontology-admin" };
    expect(await outcome(ADMIN, admin, FAIR)).toBe("ok");
    expect(await outcome(READER, admin, FAIR)).toBe(403);
    expect(await outcome(PLATFORM_ADMIN, admin, FAIR)).toBe(403);
    expect(await outcome(NOBODY, admin, FAIR)).toBe(404);
    expect(await outcome(ADMIN, admin, { ontologyKey: "other" })).toBe(404);
  });

  it("a runtime lens: Reader reads, Writer does everything, administrators get no data", async () => {
    expect(await outcome(READER, READ, VISITOR)).toBe("ok");
    expect(await outcome(WRITER, READ, VISITOR)).toBe("ok");
    expect(await outcome(WRITER, WRITE, VISITOR)).toBe("ok");
    expect(await outcome(WRITER, STAGE, VISITOR)).toBe("ok");
    expect(await outcome(READER, WRITE, VISITOR)).toBe(403);
    expect(await outcome(READER, STAGE, VISITOR)).toBe(403);
    expect(await outcome(ADMIN, READ, VISITOR)).toBe(403);
    expect(await outcome(PLATFORM_ADMIN, READ, VISITOR)).toBe(403);
    expect(await outcome(NOBODY, READ, VISITOR)).toBe(404);
  });

  it("a runtime lens: Proposer reads and stages, but neither writes directly nor commits", async () => {
    expect(await outcome(PROPOSER, READ, VISITOR)).toBe("ok");
    expect(await outcome(PROPOSER, STAGE, VISITOR)).toBe("ok");
    expect(await outcome(PROPOSER, WRITE, VISITOR)).toBe(403);
    expect(await outcome(PROPOSER, COMMIT, VISITOR)).toBe(403);
    expect(await outcome(PROPOSER, READ, { ontologyKey: "fair", lensKey: "staff" })).toBe(404);
    expect(await outcome(WRITER, COMMIT, VISITOR)).toBe("ok");
    expect(await outcome(READER, COMMIT, VISITOR)).toBe(403);
  });

  it("a lens the caller holds no role on is not found, as an unknown one", async () => {
    expect(await outcome(READER, READ, { ontologyKey: "fair", lensKey: "staff" })).toBe(404);
    expect(await outcome(READER, READ, { ontologyKey: "fair", lensKey: "nope" })).toBe(404);
    expect(await outcome(ADMIN, READ, { ontologyKey: "fair", lensKey: "nope" })).toBe(404);
    expect(await outcome(PLATFORM_ADMIN, DESIGN, { ontologyKey: "fair", lensId: "nope" })).toBe(404);
  });

  it("the refusal says what is missing", async () => {
    await expect(authorize(READER, WRITE, VISITOR)).rejects.toThrow("Reader on lens 'visitor' cannot write");
    await expect(authorize(PROPOSER, WRITE, VISITOR)).rejects.toThrow(
      "Proposer on lens 'visitor' cannot write directly; stage the write into a changeset",
    );
    await expect(authorize(PROPOSER, COMMIT, VISITOR)).rejects.toThrow(
      "Proposer on lens 'visitor' cannot commit; submit the changeset, and a Writer commits it",
    );
    // A write no changeset can stage names the role, never a changeset.
    for (const [access, role] of [[READER, "Reader"], [PROPOSER, "Proposer"]] as const) {
      await expect(authorize(access, UNSTAGEABLE, VISITOR)).rejects.toThrow(
        `${role} on lens 'visitor' cannot write this; it needs the Writer role`,
      );
    }
    expect(await outcome(WRITER, UNSTAGEABLE, VISITOR)).toBe("ok");
    expect(await outcome(ADMIN, UNSTAGEABLE, VISITOR)).toBe(403);
    await expect(authorize(ADMIN, READ, VISITOR)).rejects.toThrow(
      "This needs a Reader, Proposer or Writer role on lens 'visitor'",
    );
    await expect(authorize(NOBODY, READ, VISITOR)).rejects.toThrow("Ontology 'fair' not found");
    await expect(authorize(READER, READ, { ontologyKey: "fair", lensKey: "staff" })).rejects.toThrow(
      "Lens 'staff' not found",
    );
  });

  it("a modeling read of a lens: its role holders and the ontology's administrator", async () => {
    expect(await outcome(ADMIN, DESIGN, { ontologyKey: "fair", lensId: L_STAFF })).toBe("ok");
    expect(await outcome(READER, DESIGN, { ontologyKey: "fair", lensId: L_VISITOR })).toBe("ok");
    expect(await outcome(READER, DESIGN, { ontologyKey: "fair", lensId: L_STAFF })).toBe(404);
    expect(await outcome(READER, DESIGN, { ontologyKey: "fair", lensKey: "visitor" })).toBe("ok");
    expect(await outcome(PLATFORM_ADMIN, DESIGN, { ontologyKey: "fair", lensId: L_VISITOR })).toBe(403);
  });

  it("the ruleset reads (no lens in the path): any lens role in the ontology, or its administrator", async () => {
    expect(await outcome(READER, DESIGN, FAIR)).toBe("ok");
    expect(await outcome(PROPOSER, DESIGN, FAIR)).toBe("ok");
    expect(await outcome(ADMIN, DESIGN, FAIR)).toBe("ok");
    expect(await outcome(PLATFORM_ADMIN, DESIGN, FAIR)).toBe(403);
    expect(await outcome(NOBODY, DESIGN, FAIR)).toBe(404);
  });

  it("a role a deleted lens left behind reveals nothing", async () => {
    expect(await outcome(LEFTOVER, { kind: "ontology-member" }, FAIR)).toBe(404);
    expect(await outcome(LEFTOVER, DESIGN, FAIR)).toBe(404);
    expect(await outcome(LEFTOVER, READ, VISITOR)).toBe(404);
  });
});

describe("what handlers ask", () => {
  it("lensLevel: Writer full, Proposer propose, Reader and administrators none, trusted full", async () => {
    expect(await lensLevel(TRUSTED, "fair", "visitor")).toBe("full");
    expect(await lensLevel(WRITER, "fair", "visitor")).toBe("full");
    expect(await lensLevel(PROPOSER, "fair", "visitor")).toBe("propose");
    expect(await lensLevel(PROPOSER, "fair", "staff")).toBe("none");
    expect(await lensLevel(READER, "fair", "visitor")).toBe("none");
    expect(await lensLevel(ADMIN, "fair", "visitor")).toBe("none");
    expect(await lensLevel(WRITER, "fair", "staff")).toBe("none");
  });

  it("visibleOntologies: every ontology for trusted and Platform Administrators, else those with a live role", async () => {
    const all = Object.values(ONTOLOGIES);
    const keys = async (access: Access) => (await visibleOntologies(access, all)).map((o) => o.key);
    expect(await keys(TRUSTED)).toEqual(["fair", "other"]);
    expect(await keys(PLATFORM_ADMIN)).toEqual(["fair", "other"]);
    expect(await keys(ADMIN)).toEqual(["fair"]);
    expect(await keys(READER)).toEqual(["fair"]);
    expect(await keys(CREATOR)).toEqual([]);
    expect(await keys(LEFTOVER)).toEqual([]);
    expect(await keys(ANONYMOUS)).toEqual([]);
  });

  it("lensFilter: every lens for administrators, else the held ones", () => {
    expect(lensFilter(ADMIN, O_FAIR)(L_STAFF)).toBe(true);
    expect(lensFilter(PLATFORM_ADMIN, O_FAIR)(L_STAFF)).toBe(true);
    expect(lensFilter(READER, O_FAIR)(L_VISITOR)).toBe(true);
    expect(lensFilter(READER, O_FAIR)(L_STAFF)).toBe(false);
  });

  it("ownerOf: the principal, null when trusted", () => {
    expect(ownerOf(TRUSTED)).toBeNull();
    expect(ownerOf(READER)).toBe((READER as { caller: Caller }).caller.principal.id);
  });
});
