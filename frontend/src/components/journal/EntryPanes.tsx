import { useState } from 'react'
import { useEntityNames, useJournalEntry, useJournalObject, useRuntimeSchema } from '@/api/hooks'
import { ApiError } from '@/api/http'
import type { JournalObject } from '@/api/types'
import { ListLink, ListPane } from '@/components/appdata/ListPane'
import { objectOperation, operationLabel } from '@/components/changesets/changesets'
import { journalSearch, namedEntities, objectText, type JournalSelection } from '@/components/journal/journal'
import { ObjectPane } from '@/components/journal/ObjectPane'
import { ObjectType } from '@/components/ObjectType'
import { absoluteTime } from '@/components/table/format'

/** Said instead of an error when there is nothing to read: the entry is not there for this lens, or the journal is off. */
function absence(error: Error | null, missing: string): string | null {
  if (!(error instanceof ApiError)) return null
  if (error.journalOff) return 'The journal of this ontology is off'
  return error.status === 404 ? missing : null
}

/**
 * The opened entry's objects and, beside them, the opened object's values.
 * Both are read by their own address, so that a link works from any page of
 * the lists. The names they need are looked up together.
 */
export function EntryPanes({
  ontologyKey,
  lensKey,
  selection,
}: {
  ontologyKey: string
  lensKey: string
  selection: JournalSelection & { entry: number }
}) {
  const { entry: seq, object: openedId, objectId } = selection
  const [offset, setOffset] = useState(0)
  const entry = useJournalEntry(ontologyKey, lensKey, seq, objectId, offset)
  const opened = useJournalObject(ontologyKey, lensKey, seq, openedId)
  const schema = useRuntimeSchema(ontologyKey, lensKey).data

  const shown: Omit<JournalObject, 'properties'>[] = [
    ...(entry.data?.objects ?? []),
    ...(opened.data === undefined ? [] : [opened.data.object]),
  ]
  const names = useEntityNames(ontologyKey, lensKey, namedEntities(shown, schema))

  const missing = absence(entry.error, 'This lens shows no such entry')
  const page =
    missing !== null
      ? { items: [], total: 0, limit: 0, offset: 0 }
      : entry.data && {
          items: entry.data.objects,
          total: entry.data.objectCount,
          limit: entry.data.limit,
          offset: entry.data.offset,
        }

  return (
    <>
      <ListPane
        title={`Entry ${seq}`}
        toolbar={
          missing === null &&
          entry.data !== undefined && (
            <div className="shrink-0 border-b px-3 py-2 text-[13px]">
              <p className="text-xs text-muted-foreground">{absoluteTime(entry.data.at)}</p>
              {entry.data.note !== null && (
                <p className="mt-1 max-h-32 overflow-y-auto break-words whitespace-pre-wrap">{entry.data.note}</p>
              )}
            </div>
          )
        }
        emptyText={missing ?? 'No objects'}
        page={page}
        error={entry.error}
        onRetry={() => void entry.refetch()}
        onOffsetChange={setOffset}
      >
        {(object) => (
          <ListLink
            key={object.id}
            search={journalSearch({ ...selection, object: object.id })}
            selected={object.id === openedId}
          >
            <span className="flex flex-wrap items-center gap-x-2 text-[13px]">
              <span className="font-semibold whitespace-nowrap">{operationLabel(objectOperation(object))}</span>
              <ObjectType schema={schema} typeKey={object.type} />
            </span>
            <span title={objectText(object, names)} className="mt-0.5 block truncate text-[13px]">
              {objectText(object, names)}
            </span>
            {object.properties !== undefined && (
              <span className="mt-0.5 block font-mono text-[11px] break-words text-muted-foreground">
                {object.properties.join(', ')}
              </span>
            )}
          </ListLink>
        )}
      </ListPane>
      {openedId !== undefined && (
        <ObjectPane
          key={openedId}
          object={opened.data?.object}
          name={opened.data && objectText(opened.data.object, names)}
          schema={schema}
          missing={absence(opened.error, 'This lens shows no such object in the entry')}
          error={opened.error}
          onRetry={() => void opened.refetch()}
        />
      )}
    </>
  )
}
