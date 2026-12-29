/**
 * A fully mocked app data store for unit tests: every method a mock whose
 * default answers "nothing stored".
 */

import { vi, type Mock } from "vitest";

import type { AppDataStore } from "../src/core/ports.js";

/** Every method as a mock — completeness is compiler-enforced. */
export type MockAppDataStore = { [K in keyof AppDataStore]: Mock };

export function createMockAppDataStore(): MockAppDataStore {
  return {
    get: vi.fn(async () => null),
    list: vi.fn(async () => [[], 0]),
    collections: vi.fn(async () => [[], 0]),
    put: vi.fn(async () => true),
    delete: vi.fn(async () => false),
    batch: vi.fn(async () => undefined),
  };
}
