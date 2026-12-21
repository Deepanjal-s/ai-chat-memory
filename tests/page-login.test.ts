import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve('src/app/(app)')
const pages = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => path.basename(f) === 'page.tsx')

describe('page login', () => {
  it('finds the pages', () => expect(pages.length).toBeGreaterThan(10))

  // The layout alone does not protect a page (see requirePageLogin), so each page must check before it does anything.
  it.each(pages)('%s checks the login first', (file) => {
    const source = readFileSync(path.join(root, file), 'utf8')
    expect(source).toMatch(/export default async function \w+\(.*\) \{\r?\n  await requirePageLogin\(\)/)
  })
})
