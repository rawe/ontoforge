/** The hourly pass over every ontology's journal: portions, a failing
 * ontology, stopping, and the next pass. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  deleteExpiredEntries,
  startJournalRetention,
  stopJournalRetention,
} from "../../src/runtime/journalRetention.js";

const deleteExpired = vi.fn<(key: string, limit: number) => Promise<number>>();
const listOntologies = vi.fn(async () => ["a", "b", "c"].map((key) => ({ key })));
vi.mock("../../src/core/ports.js", () => ({
  getOntologyRegistry: () => ({ listOntologies }),
  getRuntimeStore: async (key: string) => ({ journal: () => ({ deleteExpired: (limit: number) => deleteExpired(key, limit) }) }),
}));

const asked = () => deleteExpired.mock.calls.map(([key]) => key).join("");
let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  deleteExpired.mockReset().mockResolvedValue(0);
  logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await stopJournalRetention();
  vi.useRealTimers();
  logged.mockRestore();
});

describe("one pass", () => {
  it("goes on in an ontology while portions are full, then to the next", async () => {
    deleteExpired.mockResolvedValueOnce(100).mockResolvedValueOnce(100).mockResolvedValueOnce(99);
    await deleteExpiredEntries();
    expect(asked()).toBe("aaabc");
    expect(deleteExpired.mock.calls.every(([, limit]) => limit === 100)).toBe(true);
  });

  it("logs an ontology that fails and goes on", async () => {
    deleteExpired.mockRejectedValueOnce(new Error("down"));
    await deleteExpiredEntries();
    expect(asked()).toBe("abc");
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0]![0]).toContain("'a'");
  });

  it("ends after the current portion when it is stopped", async () => {
    deleteExpired.mockResolvedValue(100);
    await deleteExpiredEntries(() => deleteExpired.mock.calls.length >= 2);
    expect(asked()).toBe("aa");
  });
});

describe("the hourly run", () => {
  it("runs at the start and an hour after each pass, once however often it is started, until it is stopped", async () => {
    vi.useFakeTimers();
    startJournalRetention();
    startJournalRetention();
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked()).toBe("abc");
    listOntologies.mockRejectedValueOnce(new Error("down"));
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(asked()).toBe("abc");
    expect(logged).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(asked()).toBe("abcabc");
    await stopJournalRetention();
    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
    expect(asked()).toBe("abcabc");
  });

  it("stopping waits for the portion that runs", async () => {
    let finish!: (deleted: number) => void;
    deleteExpired.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    startJournalRetention();
    await vi.waitFor(() => expect(deleteExpired).toHaveBeenCalled());
    let ended = false;
    const stopped = stopJournalRetention().then(() => (ended = true));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ended).toBe(false);
    finish(100);
    await stopped;
    expect(asked()).toBe("a");
  });
});
