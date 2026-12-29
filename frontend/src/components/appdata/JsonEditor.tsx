import { useMemo } from 'react'
import CodeMirror, { EditorView } from '@uiw/react-codemirror'
import { StreamLanguage } from '@codemirror/language'
import { json } from '@codemirror/legacy-modes/mode/javascript'
import { useTheme } from 'next-themes'

/** The mode marks a field name as `string property`, which has no colour of its own. */
const jsonMode: typeof json = {
  ...json,
  token: (stream, state) => json.token(stream, state)?.replace('string property', 'property') ?? null,
}

interface JsonEditorProps {
  value: string
  /** Absent: the text can be read, selected and searched, not changed. */
  onChange?: (value: string) => void
  readOnly?: boolean
  autoFocus?: boolean
  'aria-label': string
}

/** JSON text in CodeMirror, filling its parent's height; set up like `QueryEditor`. */
export function JsonEditor({ value, onChange, readOnly, autoFocus, 'aria-label': label }: JsonEditorProps) {
  const { resolvedTheme } = useTheme()

  const extensions = useMemo(
    () => [
      StreamLanguage.define(jsonMode),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ 'aria-label': label }),
      EditorView.theme({
        '&': { fontSize: '12.5px' },
        '.cm-content': { fontFamily: 'var(--font-mono)', padding: '10px 0' },
        '.cm-gutters': {
          fontFamily: 'var(--font-mono)',
          background: 'transparent',
          border: 'none',
        },
        '&.cm-focused': { outline: 'none' },
      }),
    ],
    [label],
  )

  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      readOnly={readOnly ?? onChange === undefined}
      extensions={extensions}
      theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
      height="100%"
      className="h-full"
      autoFocus={autoFocus}
      // Tab moves on, as in every other field.
      indentWithTab={false}
      basicSetup={{
        foldGutter: false,
        autocompletion: false,
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
      }}
      style={{ background: 'transparent' }}
    />
  )
}
