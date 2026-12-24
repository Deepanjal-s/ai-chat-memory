import { audit } from '@/lib/audit'
import { clientIp, guardApi } from '@/lib/auth'
import { getDb } from '@/lib/db/client'
import { importFilesAgain } from '@/lib/importer/import'
import { enqueueImport } from '@/lib/importer/queue'
import { STORE_MODES, setSetting } from '@/lib/settings'

/** Sets what is stored of a chat from now on. With { again: true } the stored chats follow too, from their export files. */
export async function POST(request: Request) {
  const denied = await guardApi(request)
  if (denied) return denied
  const body = (await request.json().catch(() => ({}))) as { mode?: unknown; again?: unknown }
  const mode = STORE_MODES.find((m) => m === body.mode)
  if (!mode) return Response.json({ error: 'mode must be everything or essential' }, { status: 400 })
  const db = await getDb()
  await setSetting(db, 'store_mode', mode)
  const batchIds = body.again === true ? await importFilesAgain(db) : []
  await audit('store_mode', mode, await clientIp(), { filesReadAgain: batchIds.length })
  batchIds.forEach(enqueueImport)
  return Response.json({ ok: true, mode, files: batchIds.length })
}
