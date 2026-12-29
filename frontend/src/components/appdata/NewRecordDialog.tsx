import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useAppDataCollections } from '@/api/hooks'
import { ApiError } from '@/api/http'
import { qk } from '@/api/queryKeys'
import * as runtime from '@/api/runtime'
import type { AppDataRecord } from '@/api/types'
import { JsonEditor } from '@/components/appdata/JsonEditor'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { nameProblem, parseJson } from '@/lib/appData'
import { cn } from '@/lib/utils'

const MAX_SUGGESTIONS = 1000

interface NewRecordDialogProps {
  ontologyKey: string
  lensKey: string
  /** Prefills the collection. */
  collection: string | null
  onClose: () => void
  onCreated: (collection: string, key: string) => void
}

export function NewRecordDialog({ open, ...rest }: NewRecordDialogProps & { open: boolean }) {
  return open && <NewRecordForm {...rest} />
}

interface Problems {
  collection?: string | null
  key?: string | null
  value?: string | null
  /** A failure that belongs to no field. */
  form?: string | null
}

function NewRecordForm({ ontologyKey, lensKey, collection: selected, onClose, onCreated }: NewRecordDialogProps) {
  const queryClient = useQueryClient()
  const suggestions = useAppDataCollections(ontologyKey, lensKey, 0, MAX_SUGGESTIONS)
  const [collection, setCollection] = useState(selected ?? '')
  const [key, setKey] = useState('')
  const [text, setText] = useState('')
  const [problems, setProblems] = useState<Problems>({})

  /** False when the record exists already; then nothing is written. */
  const create = useMutation({
    mutationFn: async (record: AppDataRecord) => {
      try {
        await runtime.getAppDataRecord(ontologyKey, lensKey, record.collection, record.key)
        return false
      } catch (err) {
        if (!(err instanceof ApiError && err.appDataMissing)) throw err
      }
      await runtime.putAppDataRecord(ontologyKey, lensKey, record)
      return true
    },
    onSuccess: (created) => {
      if (created) void queryClient.invalidateQueries({ queryKey: qk.appData(ontologyKey) })
      else setProblems({ key: 'A record with this key already exists in the collection' })
    },
    onError: (err) => setProblems({ form: err.message }),
  })

  const submit = () => {
    if (create.isPending) return
    const parsed = parseJson(text)
    const found: Problems = {
      collection: nameProblem('Collection', collection),
      key: nameProblem('Key', key),
      value: 'problem' in parsed ? parsed.problem : null,
    }
    setProblems(found)
    if (found.collection !== null || found.key !== null || 'problem' in parsed) return
    create.mutate(
      { collection, key, value: parsed.value },
      { onSuccess: (created) => created && onCreated(collection, key) },
    )
  }

  return (
    <Dialog open onOpenChange={(next) => !next && !create.isPending && onClose()}>
      <DialogContent
        className="sm:max-w-2xl"
        aria-describedby={undefined}
        // A click beside the dialog does not throw the typed value away.
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>New record</DialogTitle>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <Field id="app-data-collection" label="Collection" problem={problems.collection}>
            <Input
              id="app-data-collection"
              list="app-data-collections"
              value={collection}
              autoFocus={selected === null}
              spellCheck={false}
              autoComplete="off"
              placeholder="my-app.mapping"
              className="font-mono"
              aria-invalid={problems.collection != null}
              aria-describedby={problems.collection != null ? 'app-data-collection-problem' : undefined}
              onChange={(e) => {
                setCollection(e.target.value)
                setProblems({})
              }}
            />
            <datalist id="app-data-collections">
              {suggestions.data?.items.map((item) => <option key={item.collection} value={item.collection} />)}
            </datalist>
          </Field>
          <Field id="app-data-key" label="Key" problem={problems.key}>
            <Input
              id="app-data-key"
              value={key}
              autoFocus={selected !== null}
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
              aria-invalid={problems.key != null}
              aria-describedby={problems.key != null ? 'app-data-key-problem' : undefined}
              onChange={(e) => {
                setKey(e.target.value)
                setProblems({})
              }}
            />
          </Field>
          <Field label="Value" problem={problems.value}>
            <div
              className={cn(
                'h-[min(20rem,40vh)] overflow-hidden rounded-lg border focus-within:border-ring',
                problems.value != null && 'border-destructive',
              )}
            >
              <JsonEditor
                value={text}
                onChange={(next) => {
                  setText(next)
                  setProblems({})
                }}
                aria-label="Value as JSON"
              />
            </div>
          </Field>
          {problems.form != null && (
            <p role="alert" className="text-xs wrap-anywhere text-destructive">
              {problems.form}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={create.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending && <Loader2 className="size-3.5 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** A labelled field with its problem below. */
function Field({
  id,
  label,
  problem,
  children,
}: {
  id?: string
  label: string
  problem: string | null | undefined
  children: ReactNode
}) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {problem != null && (
        <p id={id && `${id}-problem`} role="alert" className="text-xs wrap-anywhere text-destructive">
          {problem}
        </p>
      )}
    </div>
  )
}
