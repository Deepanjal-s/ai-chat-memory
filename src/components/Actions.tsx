'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import type { StoreMode, TokenScope } from '@/lib/settings'
import { buttonClass } from './ui'

/** A button that POSTs (or DELETEs) to an API route, shows the outcome, and refreshes the page. */
export function ActionButton({
  url,
  method = 'POST',
  body,
  label,
  busyLabel,
  confirm,
  variant = 'secondary',
  done,
}: {
  url: string
  method?: 'POST' | 'DELETE'
  body?: unknown
  label: string
  busyLabel?: string
  confirm?: string
  variant?: 'primary' | 'secondary'
  /** Message shown on success; {field} is replaced with that field of the JSON response. */
  done?: string
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        className={buttonClass(variant)}
        disabled={busy}
        onClick={async () => {
          if (confirm && !window.confirm(confirm)) return
          setBusy(true)
          setMsg(null)
          try {
            const res = await fetch(url, {
              method,
              headers: body ? { 'content-type': 'application/json' } : undefined,
              body: body ? JSON.stringify(body) : undefined,
            })
            const json = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(json.error ?? `Failed (${res.status})`)
            setMsg(done ? { ok: true, text: done.replace(/\{(\w+)\}/g, (_m, k: string) => String(json[k] ?? '')) } : null)
            router.refresh()
          } catch (e) {
            setMsg({ ok: false, text: (e as Error).message })
          } finally {
            setBusy(false)
          }
        }}
      >
        {busy ? busyLabel ?? 'Working…' : label}
      </button>
      {msg && <span className={`text-sm ${msg.ok ? 'text-ok' : 'text-bad'}`}>{msg.text}</span>}
    </span>
  )
}

const TOKEN_FORM = {
  capture: { label: 'Chrome on office PC', button: 'Create pairing token' },
  read: { label: 'Claude Code on this PC', button: 'Create read token' },
}

/** Creates a token for the browser extension or for another AI tool, and shows it once. */
export function TokenCreator({ scope }: { scope: TokenScope }) {
  const router = useRouter()
  const [token, setToken] = useState<string | null>(null)
  const [label, setLabel] = useState(TOKEN_FORM[scope].label)
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={100} className="min-w-0 flex-1 rounded-lg border border-line bg-panel px-3 py-2 text-sm" aria-label="Token label" />
        <button
          className={buttonClass()}
          onClick={async () => {
            setError(null)
            const res = await fetch('/api/extension-tokens', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label, scope }) })
            const json = await res.json().catch(() => ({}))
            if (!res.ok) return setError(json.error ?? 'Failed')
            setToken(json.token)
            router.refresh()
          }}
        >
          {TOKEN_FORM[scope].button}
        </button>
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {token && (
        <div className="space-y-3 rounded-lg border border-ok bg-ok-soft p-3 text-sm">
          <p className="font-medium text-ok">
            {scope === 'read' ? 'Copy the lines for your tool now.' : 'Copy this token into the extension’s settings now.'} The token will not be shown again.
          </p>
          {scope === 'read' ? toolSettings(token).map((t) => <CopyText key={t.title} {...t} />) : <CopyText text={token} />}
        </div>
      )}
    </div>
  )
}

function CopyText({ title, text }: { title?: string; text: string }) {
  return (
    <div>
      {title && <p className="mb-1 text-ink-2">{title}</p>}
      <pre className="whitespace-pre-wrap break-all rounded bg-panel px-2 py-1 text-xs text-ink">{text}</pre>
      <button className="mt-1 text-sm text-accent underline" onClick={() => navigator.clipboard.writeText(text)}>
        Copy to clipboard
      </button>
    </div>
  )
}

/** What each tool needs to reach src/app/api/mcp. Only called in the browser, which knows the address of this app. */
function toolSettings(token: string): { title: string; text: string }[] {
  const url = `${window.location.origin}/api/mcp`
  const auth = `Bearer ${token}`
  return [
    { title: 'Claude Code: run this in a terminal', text: `claude mcp add --transport http chat-memory ${url} --header "Authorization: ${auth}"` },
    { title: 'Codex: add this to ~/.codex/config.toml', text: `[mcp_servers.chat-memory]\nurl = "${url}"\nhttp_headers = { Authorization = "${auth}" }` },
    {
      title: 'Cursor: add this to ~/.cursor/mcp.json',
      text: JSON.stringify({ mcpServers: { 'chat-memory': { url, headers: { Authorization: auth } } } }, null, 2),
    },
  ]
}

/** Live capture is opt-in: turning it on requires acknowledging the terms-of-service note. */
export function CaptureToggle({ enabled }: { enabled: boolean }) {
  const router = useRouter()
  const [ack, setAck] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = async (on: boolean) => {
    setError(null)
    const res = await fetch('/api/settings/capture', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: on, acknowledged: ack }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) setError(json.error ?? 'Failed')
    router.refresh()
  }
  if (enabled) {
    return (
      <button className={buttonClass('secondary')} onClick={() => set(false)}>
        Turn live capture off
      </button>
    )
  }
  return (
    <div className="space-y-2">
      <label className="flex items-start gap-2 text-sm text-ink-2">
        <input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} />
        <span>I have read the note above and the company accepts responsibility for using automatic capture with this ChatGPT account.</span>
      </label>
      <button className={buttonClass()} disabled={!ack} onClick={() => set(true)}>
        Turn live capture on
      </button>
      {error && <p className="text-sm text-bad">{error}</p>}
    </div>
  )
}

const STORING: { mode: StoreMode; title: string; text: string }[] = [
  { mode: 'everything', title: 'Everything', text: 'Every word of every message. This needs the most space.' },
  {
    mode: 'essential',
    title: 'Only the essential',
    text:
      'What you write stays whole, up to 400 words. Of a long reply an outline is kept, and a few rare words for the search. ' +
      'Small talk and repeated messages are left out.',
  },
]

/** What is stored of a chat. Choosing changes nothing that is stored already. */
export function StoringChoice({ mode }: { mode: StoreMode }) {
  const router = useRouter()
  const [chosen, setChosen] = useState(mode)
  const [error, setError] = useState<string | null>(null)
  const choose = async (next: StoreMode) => {
    setChosen(next)
    setError(null)
    const res = await fetch('/api/settings/storing', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: next }) })
    if (!res.ok) {
      setChosen(chosen)
      setError((await res.json().catch(() => ({}))).error ?? 'Failed')
    }
    router.refresh()
  }
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <legend className="sr-only">What is stored of a chat</legend>
      {STORING.map((o) => (
        <label
          key={o.mode}
          className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${chosen === o.mode ? 'border-accent bg-accent-soft' : 'border-line hover:bg-panel-2'}`}
        >
          <input type="radio" name="storing" className="mt-1" checked={chosen === o.mode} onChange={() => choose(o.mode)} />
          <span>
            <span className="block font-medium text-ink">{o.title}</span>
            {o.text}
          </span>
        </label>
      ))}
      {error && <p className="text-sm text-bad">{error}</p>}
    </fieldset>
  )
}
