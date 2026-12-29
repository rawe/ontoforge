/**
 * A fully mocked journal store for unit tests: every method a mock whose
 * default answers a journal that is off.
 */

import { vi, type Mock } from "vitest";

import type { JournalStore } from "../src/core/ports.js";

/** Every method as a mock — completeness is compiler-enforced. */
export type MockJournalStore = { [K in keyof JournalStore]: Mock };

export function createMockJournalStore(): MockJournalStore {
  return {
    settings: vi.fn(async () => ({ enabled: false, retentionDays: null })),
    changeSettings: vi.fn(async () => ({ enabled: false, retentionDays: null })),
    finish: vi.fn(async () => undefined),
    entries: vi.fn(async () => null),
    entry: vi.fn(async () => null),
    object: vi.fn(async () => null),
    deleteExpired: vi.fn(async () => 0),
  };
}
