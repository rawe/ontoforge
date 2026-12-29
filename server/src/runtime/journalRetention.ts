/**
 * Deletes expired journal entries: one pass over every ontology each hour,
 * in every server process, the first right after the start.
 *
 * A pass keeps no progress. It deletes from the start of each journal, in
 * short transactions of a few entries, so after a failure or a restart the
 * next one goes on where the journal begins. Servers need no agreement:
 * the store lets one at a time delete in an ontology and tells the others
 * that there is nothing to do.
 */

import { getOntologyRegistry, getRuntimeStore } from "../core/ports.js";

const INTERVAL_MS = 60 * 60 * 1000;
/** Entries deleted in one transaction. */
const PORTION = 100;

/** One pass; it ends after the current portion once `stopped` says so. An
 * ontology that fails is logged and holds up no other. */
export async function deleteExpiredEntries(stopped: () => boolean = () => false): Promise<void> {
  for (const { key } of (await getOntologyRegistry().listOntologies()) as { key: string }[]) {
    try {
      if (stopped()) return;
      const journal = (await getRuntimeStore(key)).journal();
      while ((await journal.deleteExpired(PORTION)) === PORTION) {
        if (stopped()) return;
      }
    } catch (error) {
      console.error(`Deleting expired journal entries of ontology '${key}' failed:`, error);
    }
  }
}

let stopRunning: (() => Promise<void>) | null = null;

/** Start the hourly pass; a second start is no other. */
export function startJournalRetention(): void {
  if (stopRunning !== null) return;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let pass: Promise<void>;
  const run = (): void => {
    pass = deleteExpiredEntries(() => stopped)
      .catch((error: unknown) => console.error("Deleting expired journal entries failed:", error))
      .then(() => {
        if (!stopped) timer = setTimeout(run, INTERVAL_MS);
      });
  };
  run();
  stopRunning = () => {
    stopped = true;
    clearTimeout(timer);
    return pass;
  };
}

/** Stop it; resolves once a running pass has ended. */
export async function stopJournalRetention(): Promise<void> {
  const stop = stopRunning;
  stopRunning = null;
  await stop?.();
}
