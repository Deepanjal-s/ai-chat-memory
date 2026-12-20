import { beforeEach, describe, expect, it, vi } from 'vitest'

const visitor = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => ({ headers: async () => visitor.headers, cookies: async () => ({ get: () => undefined }) }))
vi.mock('../src/lib/audit', () => ({ audit: async () => {} }))
vi.mock('../src/lib/config', () => ({ config: { passwordHash: 'set', sessionSecret: 'x'.repeat(32), sessionTtlHours: 12 } }))
vi.mock('../src/lib/password', () => ({ hashPassword: () => '', verifyPassword: (p: string) => p === 'right' }))

import { POST } from '../src/app/api/auth/login/route'
import { clearLoginFailures, clientIp } from '../src/lib/auth'

const send = async (body: unknown) => {
  const headers = { origin: 'http://localhost:3000', host: 'localhost:3000' }
  return (await POST(new Request('http://localhost:3000/api/auth/login', { method: 'POST', headers, body: JSON.stringify(body) }))).status
}
const login = (password: string) => send({ password })

describe('login limit', () => {
  beforeEach(() => {
    visitor.headers = new Headers({ 'x-forwarded-for': '203.0.113.5' })
    clearLoginFailures('203.0.113.5')
  })

  it('signs in with the right password', async () => expect(await login('right')).toBe(200))

  it('refuses a body that is not an object', async () => expect(await send(null)).toBe(401))

  it('allows five failures even when the requests arrive together', async () => {
    const statuses = await Promise.all(Array.from({ length: 20 }, () => login('wrong')))
    expect(statuses.filter((s) => s === 401)).toHaveLength(5)
    expect(statuses.filter((s) => s === 429)).toHaveLength(15)
  })

  it('counts by the address the proxy added, not one the visitor made up', async () => {
    for (let i = 0; i < 5; i++) {
      visitor.headers = new Headers({ 'x-forwarded-for': `10.0.0.${i}, 203.0.113.5` })
      expect(await clientIp()).toBe('203.0.113.5')
      expect(await login('wrong')).toBe(401)
    }
    expect(await login('right')).toBe(429)
  })
})
