import Link from 'next/link'
import { requirePageLogin } from '@/lib/auth'
import { ActionButton, CaptureToggle, StoringChoice, TokenCreator } from '@/components/Actions'
import { AutoRefresh } from '@/components/AutoRefresh'
import { Badge, Card, CardHeader, PageHeader } from '@/components/ui'
import { aiDescription } from '@/lib/ai/llm'
import { config } from '@/lib/config'
import { getDb } from '@/lib/db/client'
import { fmtDateTime, fmtNum } from '@/lib/format'
import { storedOtherWay } from '@/lib/queries'
import { storeMode } from '@/lib/settings'
import { captureStatus, listTokens } from '@/lib/status'

export default async function SettingsPage() {
  await requirePageLogin()
  const db = await getDb()
  const [capture, mode, browsers, tools] = await Promise.all([captureStatus(db), storeMode(db), listTokens(db, 'capture'), listTokens(db, 'read')])
  const other = await storedOtherWay(db, mode)
  const ai = aiDescription()
  return (
    <>
      <AutoRefresh active={other.importing} />
      <PageHeader title="Settings" subtitle="What is stored, automatic capture, connected browsers and AI tools, and where your data may be sent." />
      <div className="grid gap-6 lg:grid-cols-2">
        <div id="storing" className="scroll-mt-20 lg:col-span-2">
          <Card>
            <CardHeader title="What is stored of your chats" />
            <div className="space-y-4 p-4 text-sm text-ink-2">
              <StoringChoice mode={mode} />
              <p>
                Your choice counts from now on, for new conversations and for those that have new messages. All others stay as they are
                {other.conversations > 0 ? ' until you press the button below' : ''}.
              </p>
              <p>
                Your export files stay complete in <code className="break-all">{config.rawDir}</code>, so nothing is lost and you can change back at
                any time. Live captures are the exception: what they leave out is in no file until your next export.
              </p>
              <p>
                In a test with 359 questions about long chat histories, “Only the essential” stored 36% of the text, and the answer was still in it
                for 94% of the questions. In this app, 340 test chats took 9 MB in the database instead of 21 MB. It is weaker when you look for the
                exact words of a ChatGPT reply.
              </p>
              {other.importing ? (
                <p>
                  An import is running. <Link className="text-accent" href="/import">See its progress</Link>
                </p>
              ) : (
                other.conversations > 0 && (
                  <div className="space-y-3 rounded-lg border border-line p-3">
                    <p>
                      <b className="text-ink">
                        {other.conversations === 1 ? '1 conversation is' : `${fmtNum(other.conversations)} conversations are`} still stored the other
                        way.
                      </b>{' '}
                      This button reads your export files again, which can take some minutes. Summaries, decisions and tasks are then taken from
                      the newly stored text.
                    </p>
                    <ActionButton
                      url="/api/settings/storing"
                      body={{ mode, again: true }}
                      label="Store them this way too"
                      busyLabel="Starting…"
                      confirm={
                        mode === 'essential'
                          ? 'Shorten the stored text of these conversations now? The complete text stays in your export files.'
                          : undefined
                      }
                    />
                  </div>
                )
              )}
            </div>
          </Card>
        </div>

        <Card className="lg:col-span-2">
          <CardHeader title="Live capture from ChatGPT in your browser" action={<Badge tone={capture.enabled ? 'ok' : 'neutral'}>{capture.enabled ? 'On' : 'Off'}</Badge>} />
          <div className="space-y-4 p-4 text-sm text-ink-2">
            <p>
              The Conversation Memory browser extension (Chrome or Edge) saves each ChatGPT conversation you open or continue, a few seconds after a reply
              finishes. It reads only what is on your screen, never your password or cookies, and sends it only to this app.
            </p>
            <div className="rounded-lg border border-warn bg-warn-soft p-3 text-ink">
              <p className="font-semibold text-warn">Please read before turning this on</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                <li>
                  OpenAI’s Terms of Use (effective 1 January 2026) prohibit using its services to “automatically or programmatically extract data or Output”.
                  Automatic capture of your own conversations falls within that wording. Whether to use it is the company’s decision.
                </li>
                <li>
                  It captures only conversations opened in this browser. It cannot see conversations you never open, or the ChatGPT desktop and phone apps.
                  Keep importing official exports (automatic from your Downloads folder) for complete history; exports also correct live captures.
                </li>
                <li>It depends on ChatGPT’s page layout. If OpenAI changes it, capture may stop until the extension is updated; the Status page will show this.</li>
              </ul>
            </div>
            <CaptureToggle enabled={capture.enabled} />
          </div>
        </Card>

        <Card>
          <CardHeader title="Connected browsers" />
          <div className="space-y-3 p-4 text-sm text-ink-2">
            <p>
              Install the extension from the project’s <code>extension</code> folder (see README → Browser extension). Then create a pairing token here
              and paste it, with this app’s address, into the extension’s settings.
            </p>
            <TokenCreator scope="capture" />
            <TokenList tokens={browsers} confirm="Disconnect this browser?" />
          </div>
        </Card>

        <Card>
          <CardHeader title="Use this memory in other AI tools" />
          <div className="space-y-3 p-4 text-sm text-ink-2">
            <p>
              Claude Code, Codex, Cursor and other tools that support MCP can search your old chats and read them, but not change anything. This is
              off until you create a token here.
            </p>
            <p className="font-medium text-ink">What a tool reads here is sent to the company behind that tool.</p>
            <TokenCreator scope="read" />
            <TokenList tokens={tools} confirm="Stop this tool from reading your memory?" />
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title="AI and data privacy" />
          <div className="space-y-3 p-4 text-sm text-ink-2">
            <p>
              <b className="text-ink">AI provider:</b> {ai.provider}
              {ai.model && <> ({ai.model})</>}.{' '}
              {ai.enabled
                ? 'Conversation excerpts are sent to this provider to extract knowledge, answer questions and write document overviews. Every call is logged on the Status page.' +
                  (config.aiProvider === 'gemini'
                    ? ' Note: on Google’s free (unpaid) Gemini tier, Google may use submitted content to improve its products and humans may review it. Enable billing on the Google project before processing confidential conversations.'
                    : '')
                : 'Knowledge extraction uses local rules and answers show verified records only. ' +
                  (tools.some((t) => !t.revoked_at)
                    ? 'This app sends nothing to an AI service by itself; the AI tools that you connected send on what they read here.'
                    : 'Nothing is sent to any AI service.')}
            </p>
            <p>
              <b className="text-ink">Semantic search:</b> {config.embeddingProvider === 'none' ? 'off (keyword search only; nothing sent).' : `${config.embeddingProvider} (${config.embeddingModel}); message text is sent to build the index.`}
            </p>
            <p className="text-xs text-ink-3">
              These are set by the administrator in the server configuration (<code>AI_PROVIDER</code>, <code>GEMINI_API_KEY</code> or{' '}
              <code>ANTHROPIC_API_KEY</code>, <code>EMBEDDING_PROVIDER</code>)
              because they decide where confidential data may go. Data is stored in <code className="break-all">{config.dataDir}</code>.
            </p>
          </div>
        </Card>
      </div>
    </>
  )
}

function TokenList({ tokens, confirm }: { tokens: Awaited<ReturnType<typeof listTokens>>; confirm: string }) {
  if (!tokens.length) return null
  return (
    <ul className="divide-y divide-line rounded-lg border border-line">
      {tokens.map((t) => (
        <li key={t.id} className="flex items-center justify-between gap-2 px-3 py-2">
          <span>
            <span className="text-ink">{t.label}</span>
            <span className="block text-xs text-ink-3">
              Created {fmtDateTime(t.created_at)} · last used {fmtDateTime(t.last_used_at)}
            </span>
          </span>
          {t.revoked_at ? <Badge>Revoked</Badge> : <ActionButton url={`/api/extension-tokens/${t.id}`} method="DELETE" label="Revoke" confirm={confirm} />}
        </li>
      ))}
    </ul>
  )
}
