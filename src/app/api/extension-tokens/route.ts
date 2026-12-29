import { audit } from '@/lib/audit'
import { clientIp, guardApi } from '@/lib/auth'
import { getDb } from '@/lib/db/client'
import { createExtensionToken } from '@/lib/settings'

/**
 * Creates a pairing token for the browser extension, or with scope 'read' a token for another AI tool (src/app/api/mcp).
 * The token is shown once and only its hash is stored.
 */
export async function POST(request: Request) {
  const denied = await guardApi(request)
  if (denied) return denied
  const body = (await request.json().catch(() => ({}))) as { label?: unknown; scope?: unknown }
  const label = typeof body.label === 'string' ? body.label.trim() : ''
  const scope = body.scope ?? 'capture'
  if (scope !== 'capture' && scope !== 'read') return Response.json({ error: 'scope must be capture or read' }, { status: 400 })
  const { id, token } = await createExtensionToken(await getDb(), label, scope)
  await audit('extension_token_created', `token:${id}`, await clientIp(), { scope })
  return Response.json({ id, token })
}
