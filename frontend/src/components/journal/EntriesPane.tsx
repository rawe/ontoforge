import { Loader2 } from 'lucide-react'
import type { useJournalEntries } from '@/api/hooks'
import { ListLink } from '@/components/appdata/ListPane'
import { LoadError } from '@/components/appdata/LoadError'
import { journalSearch, objectCountText, type JournalSelection } from '@/components/journal/journal'
import { absoluteTime } from '@/components/table/format'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

/** The entries, newest first; older ones are appended on request. */
export function EntriesPane({
  entries,
  selection,
}: {
  entries: ReturnType<typeof useJournalEntries>
  selection: JournalSelection
}) {
  return (
    <section aria-label="Entries" className="flex min-h-0 min-w-0 flex-col border-r">
      <h2 className="flex h-10 shrink-0 items-center border-b px-3 text-[13px] font-medium">Entries</h2>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {entries.data !== undefined ? (
          <ul>
            {entries.data.pages.flatMap((page) =>
              page.entries.map(({ seq, at, note, objectCount }) => (
                <ListLink
                  key={seq}
                  search={journalSearch({ ...selection, entry: seq, object: undefined })}
                  selected={seq === selection.entry}
                >
                  <span className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                    <span className="font-mono text-[12px] font-semibold tabular-nums">{seq}</span>
                    <span>{absoluteTime(at)}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{objectCountText(objectCount)}</span>
                  </span>
                  {note !== null && (
                    <span title={note} className="line-clamp-2 text-xs break-words text-muted-foreground">
                      {note}
                    </span>
                  )}
                </ListLink>
              )),
            )}
          </ul>
        ) : entries.isError ? (
          <LoadError message={entries.error.message} onRetry={() => void entries.refetch()} />
        ) : (
          <div className="space-y-1.5 p-1.5">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        )}
        {entries.isFetchNextPageError ? (
          <LoadError message={entries.error.message} onRetry={() => void entries.fetchNextPage()} />
        ) : (
          entries.hasNextPage && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-1 w-full text-muted-foreground"
              disabled={entries.isFetching}
              onClick={() => void entries.fetchNextPage()}
            >
              {entries.isFetchingNextPage && <Loader2 className="size-3.5 animate-spin" />}
              Show older entries
            </Button>
          )
        )}
      </div>
    </section>
  )
}
