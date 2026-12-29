import { readRequestBody } from '@modelcontextprotocol/sdk/server/requestBody.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { fromOtherSite, isHttps } from '@/lib/auth'
import { getDb } from '@/lib/db/client'
import { log } from '@/lib/logger'
import { memoryServer } from '@/lib/mcp'
import { allow } from '@/lib/rate-limit'
import { verifyToken } from '@/lib/settings'

export const runtime = 'nodejs'
/** A question to the memory is short. */
const MAX_BODY = 64 * 1024

const refuse = (status: number, code: number, message: string, headers?: HeadersInit) =>
  Response.json({ jsonrpc: '2.0', error: { code, message }, id: null }, { status, headers })

/**
 * Lets other AI tools (Claude Code, Codex, Cursor) search this memory over the Model Context Protocol. Authenticated
 * with a read token from Settings, not the login cookie. It is a route of the app and not a program of its own because
 * only one process can open the embedded database.
 */
export async function POST(request: Request) {
  if (fromOtherSite(request)) return refuse(403, -32000, 'Requests from other web sites are refused')
  try {
    const db = await getDb()
    const token = await verifyToken(db, request.headers.get('authorization'), 'read')
    if (!token) return refuse(401, -32000, 'Invalid or revoked read token. Create one in the Settings of the app.')
    if (!allow(`mcp:${token.id}`, 120, 60_000)) return refuse(429, -32000, 'Too many requests, slow down')

    const body = await readRequestBody(request, MAX_BODY)
    if (body.tooLarge) return refuse(413, -32600, 'Request too large')
    let message: unknown
    try {
      message = JSON.parse(body.text)
    } catch {
      return refuse(400, -32700, 'Body must be JSON')
    }
    // Many calls in one request would get around the rate limit and the size limit of an answer.
    if (Array.isArray(message)) return refuse(400, -32600, 'Send one message per request')

    const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? new URL(request.url).host
    const server = memoryServer({ db, label: token.label, appUrl: `${isHttps(request) ? 'https' : 'http'}://${host}` })
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    try {
      await server.connect(transport)
      return await transport.handleRequest(request, { parsedBody: message })
    } finally {
      await server.close()
    }
  } catch (e) {
    log('error', 'mcp_request_failed', { error: (e as Error)?.name })
    return refuse(500, -32603, 'Internal error')
  }
}

/** There is no session and no stream to open or end. */
const notAllowed = () => refuse(405, -32000, 'Method not allowed', { Allow: 'POST' })
export { notAllowed as DELETE, notAllowed as GET }
