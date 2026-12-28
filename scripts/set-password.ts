/**
 * Asks for a new sign-in password and saves its hash in .env.local:  npm run set-password
 * What is typed is not shown and does not end up in the shell history. All other settings stay as they are.
 */
import fs from 'node:fs'
import path from 'node:path'
import { hashPassword } from '../src/lib/password'

const FILE = path.resolve('.env.local')
const MIN = 10

/** Reads one line without showing it. */
function askHidden(question: string): Promise<string> {
  const { stdin, stdout } = process
  return new Promise((resolve) => {
    let typed = ''
    const onData = (data: string) => {
      for (const c of data) {
        if (c === '\r' || c === '\n') {
          stdin.off('data', onData)
          stdin.setRawMode(false)
          stdin.pause()
          stdout.write('\n')
          return resolve(typed)
        }
        if (c === '\u0003') {
          stdin.setRawMode(false)
          stdout.write('\nNothing was changed.\n')
          process.exit(130)
        }
        if (c === '\u007f' || c === '\b') typed = [...typed].slice(0, -1).join('')
        else if (c >= ' ') typed += c
      }
    }
    stdin.setEncoding('utf8')
    stdin.setRawMode(true) // before the question, or fast typing would show
    stdout.write(question)
    stdin.on('data', onData)
    stdin.resume()
  })
}

async function main() {
  if (!process.stdin.isTTY) throw new Error('Run this in a terminal window.')
  if (!fs.existsSync(FILE)) throw new Error('No .env.local here. Follow "Quickstart" in README.md first.')
  let password = ''
  for (;;) {
    password = await askHidden(`New password (at least ${MIN} characters, it is not shown while you type): `)
    if (password.length < MIN) console.log(`Too short, it needs at least ${MIN} characters.`)
    else if ((await askHidden('The same password again: ')) !== password) console.log('The two are not the same. Try again.')
    else break
  }
  const line = `APP_PASSWORD_HASH=${hashPassword(password)}`
  const old = fs.readFileSync(FILE, 'utf8')
  const text = /^APP_PASSWORD_HASH=.*$/m.test(old)
    ? old.replace(/^APP_PASSWORD_HASH=.*$/m, () => line)
    : `${old}${old && !old.endsWith('\n') ? '\n' : ''}${line}\n`
  // Write next to the file and swap, so that a crash never leaves half a file.
  fs.writeFileSync(`${FILE}.new`, text, { mode: 0o600 })
  fs.renameSync(`${FILE}.new`, FILE)
  console.log('Saved. If the app is running, stop it (Ctrl+C) and start it again.')
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
