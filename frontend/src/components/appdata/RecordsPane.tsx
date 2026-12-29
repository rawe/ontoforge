import { useMutation } from '@tanstack/react-query'
import { ArrowRight, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { useAppDataRecords } from '@/api/hooks'
import { ApiError } from '@/api/http'
import * as runtime from '@/api/runtime'
import { ListPane, ListRow } from '@/components/appdata/ListPane'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { appDataSearch, lastPageOffset, nameProblem, previewValue } from '@/lib/appData'

interface RecordsPaneProps {
  ontologyKey: string
  lensKey: string
  collection: string
  selectedKey: string | null
  onOpen: (key: string) => void
}

/** The records of the selected collection, and the field that opens one by its key. */
export function RecordsPane({ ontologyKey, lensKey, collection, selectedKey, onOpen }: RecordsPaneProps) {
  const [offset, setOffset] = useState(0)
  const records = useAppDataRecords(ontologyKey, lensKey, collection, offset)

  // The shown page has vanished with its last record: back to the last one left.
  if (records.data !== undefined && !records.isPlaceholderData && offset > lastPageOffset(records.data.total)) {
    setOffset(lastPageOffset(records.data.total))
  }

  // A collection the server refuses by its name holds nothing.
  const nothing = { items: [], total: 0, limit: 0, offset: 0 }
  const page = nameProblem('Collection', collection) === null ? records.data : nothing

  return (
    <ListPane
      title={collection}
      toolbar={<KeyField {...{ ontologyKey, lensKey, collection, onOpen }} />}
      page={page}
      error={records.error}
      onRetry={() => void records.refetch()}
      onOffsetChange={setOffset}
    >
      {({ key, value }) => (
        <ListRow
          key={key}
          search={appDataSearch(collection, key)}
          selected={key === selectedKey}
          name={key}
          preview={previewValue(value)}
        />
      )}
    </ListPane>
  )
}

/** Opens the record with exactly the typed key, or says that there is none. */
function KeyField({ ontologyKey, lensKey, collection, onOpen }: Omit<RecordsPaneProps, 'selectedKey'>) {
  const [key, setKey] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  const find = useMutation({
    mutationFn: () => runtime.getAppDataRecord(ontologyKey, lensKey, collection, key),
    onError: (err) =>
      setProblem(err instanceof ApiError && err.appDataMissing ? 'No record with this key' : err.message),
  })

  const submit = () => {
    const invalid = nameProblem('Collection', collection) ?? nameProblem('Key', key)
    setProblem(invalid)
    if (invalid !== null || find.isPending) return
    find.mutate(undefined, {
      onSuccess: () => {
        setKey('')
        onOpen(key)
      },
    })
  }

  return (
    <form
      className="border-b p-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div className="flex items-center gap-1">
        <Input
          value={key}
          readOnly={find.isPending}
          onChange={(e) => {
            setKey(e.target.value)
            setProblem(null)
          }}
          placeholder="Open key"
          aria-label="Open key"
          aria-invalid={problem !== null}
          aria-describedby={problem !== null ? 'app-data-open-key-problem' : undefined}
          spellCheck={false}
          autoComplete="off"
          className="h-7 px-2 font-mono md:text-xs"
        />
        <Button type="submit" variant="ghost" size="icon-sm" disabled={key === ''} aria-label="Open record">
          {find.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <ArrowRight className="size-3.5" />}
        </Button>
      </div>
      {problem !== null && (
        <p id="app-data-open-key-problem" role="alert" className="px-0.5 pt-1.5 text-xs wrap-anywhere text-destructive">
          {problem}
        </p>
      )}
    </form>
  )
}
