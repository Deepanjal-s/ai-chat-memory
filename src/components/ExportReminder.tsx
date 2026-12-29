import Link from 'next/link'
import { fmtDate } from '@/lib/format'

/** Remind the director when the last import is out of date. */
export function ExportReminder({
  ageDays,
  exportAsOf,
  watchEnabled,
  watchDir,
}: {
  ageDays: number | null
  exportAsOf: string | null
  watchEnabled: boolean
  watchDir: string
}) {
  return (
    <div className="mb-6 rounded-xl border border-warn bg-warn-soft px-4 py-3 text-sm text-ink">
      <div className="font-semibold text-warn">
        {ageDays === null ? 'No export imported yet' : `Your last import was ${ageDays} day${ageDays === 1 ? '' : 's'} ago`}
        {exportAsOf && <span className="font-normal text-ink-2"> · covers conversations up to {fmtDate(exportAsOf)}</span>}
      </div>
      <p className="mt-1 text-ink-2">
        <Link href="/import" className="text-accent underline">See how to export your ChatGPT or Claude history</Link>.
        {watchEnabled ? (
          <> Save the file in <code className="break-all">{watchDir}</code> for automatic import.</>
        ) : (
          <> Upload the file on the same page.</>
        )}
      </p>
    </div>
  )
}
