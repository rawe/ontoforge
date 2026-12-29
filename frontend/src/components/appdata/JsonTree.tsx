import { ChevronDown, ChevronRight } from 'lucide-react'
import { useMemo, useState, type CSSProperties } from 'react'
import type { JsonValue } from '@/api/types'
import {
  describeBranch,
  hasEntries,
  showMoreEntries,
  showMoreRows,
  toggle,
  treeRows,
  type TreeRow,
  type TreeState,
} from '@/components/appdata/treeRows'
import { Button } from '@/components/ui/button'
import { head } from '@/lib/appData'
import { cn } from '@/lib/utils'

const LONG_TEXT = 200

/** A text, quoted and escaped like JSON; a long one is cut until it is opened. */
function TextValue({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > LONG_TEXT
  return (
    <span className="whitespace-pre-wrap text-(--tc-emerald)">
      {long && !open ? `${JSON.stringify(head(text, LONG_TEXT)).slice(0, -1)}…` : JSON.stringify(text)}
      {long && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="ml-2 rounded font-sans text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring/60"
        >
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </span>
  )
}

/** A value in one place: a scalar in its kind's colour, an object or list by its size. */
function InlineValue({ value }: { value: JsonValue }) {
  if (typeof value === 'string') return <TextValue text={value} />
  if (value !== null && typeof value === 'object') {
    return <span className="text-muted-foreground">{describeBranch(value)}</span>
  }
  return (
    <span
      className={cn(
        typeof value === 'number' && 'text-(--tc-blue)',
        typeof value === 'boolean' && 'text-(--tc-orange)',
        value === null && 'text-(--tc-fuchsia)',
      )}
    >
      {JSON.stringify(value)}
    </span>
  )
}

/** Indentation per level, and the name column that lines the values up while names are short. */
const rowStyle = (depth: number): CSSProperties => ({ paddingLeft: `${depth * 1.25 + 0.25}rem` })
const nameStyle = (depth: number): CSSProperties => ({ minWidth: `${Math.max(0, 9 - depth * 1.25)}rem` })

function EntryRow({ row, onToggle }: { row: Extract<TreeRow, { kind: 'entry' }>; onToggle: () => void }) {
  const name = (
    <span className="max-w-72 shrink-0 wrap-anywhere text-foreground" style={nameStyle(row.depth)}>
      {row.name}
    </span>
  )
  if (row.open === null) {
    return (
      <div className="flex items-start gap-1.5 py-0.5 pr-2" style={rowStyle(row.depth)}>
        <span className="w-3.5 shrink-0" />
        {name}
        <span className="min-w-40 flex-1 wrap-anywhere">
          <InlineValue value={row.value} />
        </span>
      </div>
    )
  }
  const Chevron = row.open ? ChevronDown : ChevronRight
  return (
    <button
      type="button"
      aria-expanded={row.open}
      onClick={onToggle}
      style={rowStyle(row.depth)}
      className="flex w-full items-start gap-1.5 rounded py-0.5 pr-2 text-left hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/60"
    >
      <Chevron className="mt-[3px] size-3.5 shrink-0 text-muted-foreground" />
      {name}
      {!row.open && <InlineValue value={row.value} />}
    </button>
  )
}

function ShowMore({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="xs" className="font-sans text-muted-foreground" onClick={onClick}>
      {label}
    </Button>
  )
}

/**
 * A JSON value as a tree: the first level visible, objects and lists below it
 * open and close one by one or, through `state`, all at once.
 */
export function JsonTree({
  value,
  state,
  onStateChange,
}: {
  value: JsonValue
  state: TreeState
  onStateChange: (state: TreeState) => void
}) {
  const tree = useMemo(() => (hasEntries(value) ? treeRows(value, state) : null), [value, state])

  return (
    <div className="px-3 py-2 font-mono text-[12.5px] leading-5">
      {tree === null ? (
        <span className="wrap-anywhere">
          <InlineValue value={value} />
        </span>
      ) : (
        <>
          <ul>
            {tree.rows.map((row) =>
              row.kind === 'entry' ? (
                <li key={`entry:${row.path}`}>
                  <EntryRow row={row} onToggle={() => onStateChange(toggle(state, row.path))} />
                </li>
              ) : (
                <li key={`more:${row.path}`} style={rowStyle(row.depth)}>
                  <ShowMore
                    label={`Show more (${row.remaining.toLocaleString('en-US')} left)`}
                    onClick={() => onStateChange(showMoreEntries(state, row.path))}
                  />
                </li>
              ),
            )}
          </ul>
          {tree.cut && <ShowMore label="Show more" onClick={() => onStateChange(showMoreRows(state))} />}
        </>
      )}
    </div>
  )
}
