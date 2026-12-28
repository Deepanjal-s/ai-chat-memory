import { textHash } from '../hash'

/**
 * Decides what is worth storing of a chat, for people who chose to store only the essential text
 * (see storeMode in src/lib/settings.ts):
 *
 *   What the person writes                   all of it, up to 400 words
 *   A short answer to a question of the AI   together with the question: "(Are you allergic to nuts?) Yes"
 *   A reply                                  all of a short one, of a long one an outline and up to 25 rare words of the
 *                                            rest, which only the search uses
 *   Small talk, or a message sent twice      nothing
 *
 * The rule comes from threadrecall (https://github.com/Deepanjal-s/threadrecall), which has it in JavaScript and
 * Python. tests/fixtures/sift.json is a copy of its examples: all versions must answer them alike.
 */

/** all = short enough to keep whole. The other reasons are explained to the reader by STORED_WHY in src/lib/format.ts. */
export type Why = 'all' | 'mine' | 'answer' | 'gist' | 'small' | 'again'

export interface Decision {
  how: 'full' | 'short' | 'skip'
  why: Why
  /** What is stored as text: a part, or a short answer together with its question. */
  kept: string
  /** Rare words of the part that is left out. Only the search uses them. */
  keywords: string[]
}

export interface ChatMessage {
  role: string | null
  text: string
  /** The message above this one in the chat. */
  before?: { role: string | null; text: string } | null
}

/** All limits are numbers of words. */
const MAX = { mine: 400, reply: 25, answer: 10, question: 30, listItem: 6, outline: 60, keywords: 25 }

/** Accents and vowel signs belong to the word they stand in, the signs that only colour an emoji do not. */
const WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}]|(?=[\u0300-\u1fff\ua800-\uabff])\p{M})*/gu
const POLITE = new Set(
  'thanks thank thx ty hi hello hey bye ok okay k kk great nice cool perfect awesome wow lol haha hmm welcome got understood'.split(' '),
)
const ORDER = new Set('yes yeah yep yup no nope sure continue go on ahead more next again please pls plz'.split(' '))
const FILL = new Set('you u good so much very a lot that s it is the this right correct exactly done re'.split(' '))
/** Offers such as "Would you like a table?" ask nothing about the person. */
const OFFER =
  /^["“”']|\b(?:i|me|my|would you like|do you want|want to|is there anything|any (?:\w+ )?questions|(?:assist|help) you|that sound|make sense|ready)\b/i
const LIST_ITEM = /^(?:[-*•]|\d+[.)])\s+(.*)/
const SENTENCE_END = /(?<=[.!?])\s+/
const SUFFIXES = ['ingly', 'edly', 'ing', 'ed', 'es', 's', 'ly']

const words = (text: string) => text.toLowerCase().match(WORD) ?? []
const count = (text: string) => (text.match(WORD) ?? []).length
/** Letters, not UTF-16 units: some letters, such as those in formulas, take two. */
const letters = (word: string) => (/[\ud800-\udbff]/.test(word) ? [...word].length : word.length)

function stem(word: string): string {
  const suffix = SUFFIXES.find((s) => word.endsWith(s) && word.length - s.length >= 3)
  return suffix ? word.slice(0, -suffix.length) : word
}

/** The first words of a text, with the spaces between them as they were, and a mark where it was cut. */
function head(text: string, limit: number): string {
  const found = [...text.matchAll(/\S+/g)]
  if (found.length <= limit) return text
  const last = found[limit - 1]
  return `${text.slice(0, last.index + last[0].length)}…`
}

/** A few words, and none of them says anything. */
function isSmallTalk(text: string): boolean {
  if (text.length > 90) return false
  const all = words(text)
  return all.length > 0 && all.every((w) => POLITE.has(w) || ORDER.has(w) || FILL.has(w))
}

/** "Thanks!" or "ok", but not "yes" or "continue": the reply to those can hold something new. */
function isPolite(text: string): boolean {
  const all = words(text)
  return isSmallTalk(text) && all.some((w) => POLITE.has(w)) && !all.some((w) => ORDER.has(w))
}

/** The questions about the person at the end of a reply. */
const questions = (reply: string) =>
  reply
    .trim()
    .split(/\s*\n\s*/)
    .slice(-3)
    .flatMap((line) => line.replace(LIST_ITEM, '$1').split(SENTENCE_END))
    .filter((s) => s.endsWith('?') && count(s) <= MAX.question && !OFFER.test(s))
    .slice(-3)
    .join(' ')

/** The first sentence of a reply, then the first words of every list item, heading and piece of code. */
function outline(text: string): string {
  const lines: string[] = []
  let first = true
  let code: 'no' | 'starts' | 'goes on' = 'no'
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      code = code === 'no' ? 'starts' : 'no'
      continue
    }
    if (!line || code === 'goes on') continue
    if (code === 'starts') {
      code = 'goes on'
      lines.push(head(line, MAX.listItem))
      continue
    }
    const listed = line.match(LIST_ITEM)
    if (listed) lines.push(head(listed[1], MAX.listItem))
    else if (first) {
      lines.push(line.split(SENTENCE_END)[0])
      first = false
    } else if (line.endsWith(':') || line.startsWith('#')) lines.push(head(line, MAX.listItem))
  }
  return head(lines.join('\n'), Math.min(MAX.outline, Math.max(MAX.reply, Math.ceil(count(text) * 0.35)))).replace(/……$/, '…')
}

/** The decision for one message, without the search words. `before` is the message above it. */
function decide(role: string | null, text: string, before: ChatMessage['before']): Omit<Decision, 'keywords'> {
  const full = (why: Why) => ({ how: 'full' as const, why, kept: text })
  const skip = { how: 'skip' as const, why: 'small' as const, kept: '' }
  if (role === 'user') {
    const answers = before && before.role !== 'user' && !isPolite(text) && !text.endsWith('?') && count(text) <= MAX.answer
    const asked = answers ? questions(before.text) : ''
    if (asked) return { how: 'full', why: 'answer', kept: `(${asked}) ${text}` }
    if (isSmallTalk(text)) return skip
    const kept = head(text, MAX.mine)
    return kept === text ? full('mine') : { how: 'short', why: 'mine', kept }
  }
  if (count(text) <= MAX.reply) return (before?.role === 'user' ? isPolite(before.text) : isSmallTalk(text)) ? skip : full('all')
  const kept = outline(text) || head(text, MAX.reply)
  return kept.length >= text.length ? full('all') : { how: 'short', why: 'gist', kept }
}

/** Counts in how many messages each word occurs. Together all chats tell which words are rare. */
export function countWords(seenIn: Map<string, number>, text: string): void {
  for (const w of new Set(words(text))) {
    const n = seenIn.get(w)
    // A word that is cut out of a text keeps the whole text in memory. A copy of the word does not.
    seenIn.set(n ? w : Buffer.from(w).toString(), (n ?? 0) + 1)
  }
}

/** Rare words of the part that is left out: they take little space and make it possible to find the message. */
function rareWords(text: string, kept: string, seenIn: Map<string, number>): string[] {
  const all = words(text)
  const stored = new Set(words(kept).map(stem))
  const often = (w: string) => seenIn.get(w) ?? 0
  return [...new Set(all)]
    .filter((w) => letters(w) > 2 && !stored.has(stem(w)))
    .sort((a, b) => often(a) - often(b) || letters(b) - letters(a) || (a < b ? -1 : 1))
    .slice(0, Math.min(MAX.keywords, Math.ceil((all.length - count(kept)) / 4)))
}

/** Decides for the messages of one chat, in the order in which they were written. */
export function siftChat(messages: ChatMessage[], seenIn: Map<string, number>): Decision[] {
  const said = new Set<string>()
  return messages.map(({ role, text, before }) => {
    const decision = decide(role, text, before)
    if (role === 'user' && decision.how !== 'skip') {
      // "Yes" can answer two different questions, so an answer is the same only together with its question.
      const line = decision.why === 'answer' ? decision.kept : text
      if (said.has(line)) return { how: 'skip', why: 'again', kept: '', keywords: [] }
      said.add(line)
    }
    return { ...decision, keywords: decision.how === 'short' ? rareWords(text, decision.kept, seenIn) : [] }
  })
}

/** A plain thread: every message stands below the one before it. */
export const asThread = <T extends ChatMessage>(messages: T[]): T[] => messages.map((m, i) => ({ ...m, before: messages[i - 1] ?? null }))

// ---- What this app stores of a decision --------------------------------------------------

/** The text columns of one row in the messages table. */
export interface StoredText {
  text: string
  /** Why the stored text is not the original, word for word; null when it is. */
  why: Why | null
  /** Size and fingerprint of the original, kept only when the stored text is another one. */
  fullBytes: number | null
  textHash: string | null
  searchWords: string
}

/** SQL condition: a part of the original message m is not stored as text. */
export const IS_SHORTENED = 'coalesce(m.full_bytes > octet_length(m.content_text), false)'

export const wholeText = (text: string): StoredText => ({ text, why: null, fullBytes: null, textHash: null, searchWords: '' })

/** Takes out what is only decoration: bold marks and the hidden signs of web sources. Half an emoji cannot be saved. */
export const clean = (text: string) =>
  text
    .replace(/\p{Cs}/gu, '\ufffd')
    .replace(/\ue200[^\ue201]*\ue201/g, '')
    .replace(/【[^】\n]*†[^】\n]*】/g, '')
    .replace(/\*\*/g, '')
    .trim()

/** "[Image]" stands for something that is not text (see partsToText). Two of them are not the same message sent twice. */
const NO_TEXT = /^(?:\[\w+\]|\s)*$/

/** Applies the rule to the messages of one chat. */
export function essentialTexts(messages: ChatMessage[], seenIn: Map<string, number>): StoredText[] {
  const cleaned = messages.map((m) => ({
    role: m.role,
    text: clean(m.text),
    before: m.before && { role: m.before.role, text: clean(m.before.text) },
  }))
  return siftChat(cleaned, seenIn).map(({ why, kept, keywords }, i) => {
    const { text } = messages[i]
    const searchWords = keywords.join(' ')
    if (kept === cleaned[i].text || NO_TEXT.test(text)) return wholeText(text)
    // Parts pay off only when they are smaller than the whole. An answer is longer, because its question comes with it.
    if (why !== 'answer' && kept.length + searchWords.length >= text.length) return wholeText(text)
    return { text: kept, why, fullBytes: Buffer.byteLength(text), textHash: textHash(text), searchWords }
  })
}
