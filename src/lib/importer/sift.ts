import { textHash } from '../hash'

/**
 * Decides what is worth storing of a chat, for people who chose to store only the essential text
 * (see storeMode in src/lib/settings.ts):
 *
 *   What the person says about themselves    all of it, up to 400 words
 *   A general question                       the first 25 words
 *   A reply                                  an outline, plus up to 25 rare words of the rest for the search
 *   Small talk, or a message sent twice      nothing
 *
 * The rule comes from threadrecall (https://github.com/Deepanjal-s/threadrecall), which has it in JavaScript and
 * Python. tests/fixtures/sift.json is a copy of its examples: all versions must answer them alike. On 359 questions of
 * LongMemEval the rule stores 35% of the text, and the answer is still in the memory for 93.6% of the questions.
 */

/** all = short enough to keep whole. The other reasons are explained to the reader by STORED_WHY in src/lib/format.ts. */
export type Why = 'all' | 'mine' | 'topic' | 'gist' | 'small' | 'again'

export interface Decision {
  how: 'full' | 'short' | 'skip'
  why: Why
  /** The part that is stored as text. */
  kept: string
  /** Rare words of the part that is left out. Only the search uses them. */
  keywords: string[]
}

export interface ChatMessage {
  role: string | null
  text: string
  /** The message of the person that this one answers, if there is one. */
  before?: string
}

const MAX_WORDS = { mine: 400, topic: 25 }
const MAX_KEYWORDS = 25

const WORD = /[\p{L}\p{N}\p{M}]+/gu
const FIRST_PERSON =
  /(?<![\p{L}\p{N}])(?:i|i['’]m|i['’]ve|i['’]d|i['’]ll|my|me|mine|we|we['’]re|we['’]ve|our|us|myself|mera|meri|mere|mujhe|mujhko|hum|hamara|hamari|hamare|humein|मैं|मेरा|मेरी|मेरे|मुझे|हम|हमारा|हमारी|हमारे)(?![\p{L}\p{N}\p{M}])/iu
/** Here "me" or "I" only makes a request. What is left after taking these out is about the person. */
const REQUEST =
  /\b(?:(?:can|could|would|will) (?:you|u)(?: please)? \w+ (?:me|us)|(?:please )?(?:help|give|tell|show|write|send|explain to|teach|provide|suggest|let|find|make|create|generate|recommend|get) (?:me|us)|i (?:want|need|would like|['’]d like) you to|i(?: would|['’]d) like (?:to know|to ask|some)|i want to know|(?:can|could|may|should|do|must|will|would) (?:i|we)|how (?:can|do|should|to|would|could) (?:i|we)|(?:what|which|where|when|why|if) (?:\w+ )?(?:i|we)|act as (?:my|a)|you are my|my (?:first|next) (?:request|question|prompt|sentence|command|suggestion request))\b/gi
const SMALL_TALK = new Set(
  (
    'ok okay k kk yes yeah yep yup no nope sure thanks thank you u thx ty great good nice cool perfect awesome wow hi hello hey ' +
    'continue go on ahead more next again done please pls plz so much very a lot that s it is the this got understood right correct ' +
    'exactly bye lol haha hmm welcome re'
  ).split(' '),
)
const COMMON = new Set(
  (
    'a an the of to in on at for and or but is are was were be it its that this with as by from do does did has have had what which ' +
    'who when where how why can could would will about there they he she not no so if any some you your i my me we'
  ).split(' '),
)
const LIST_ITEM = /^(?:[-*•]|\d+[.)])\s+(.*)/
const SUFFIXES = ['ingly', 'edly', 'ing', 'ed', 'es', 's', 'ly']

const words = (text: string) => text.toLowerCase().match(WORD) ?? []
const count = (text: string) => (text.match(WORD) ?? []).length
/** Letters, not UTF-16 units: some letters, such as those in formulas, take two. */
const letters = (word: string) => (/[\ud800-\udbff]/.test(word) ? [...word].length : word.length)

function stem(word: string): string {
  const suffix = SUFFIXES.find((s) => word.endsWith(s) && word.length - s.length >= 3)
  return suffix ? word.slice(0, -suffix.length) : word
}

/** The first words of a text, with the spaces between them as they were. */
function head(text: string, limit: number): string {
  const found = [...text.matchAll(/\S+/g)]
  if (found.length <= limit) return text
  const last = found[limit - 1]
  return text.slice(0, last.index + last[0].length)
}

/** A few words, and none of them says anything. */
function isSmallTalk(text: string): boolean {
  if (text.length > 90) return false
  const all = words(text)
  return all.length > 0 && all.every((w) => SMALL_TALK.has(w))
}

const isPersonal = (text: string) => FIRST_PERSON.test(text.replace(REQUEST, ' '))

function looksEnglish(text: string): boolean {
  const all = words(text)
  return !all.length || all.filter((w) => COMMON.has(w)).length / all.length >= 0.15
}

/** The first sentence of a reply, then the first words of every list item and heading. Code is left out. */
function outline(text: string, item = 6): string {
  const lines: string[] = []
  let first = true
  let code = false
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      code = !code
      continue
    }
    if (!line || code) continue
    const listed = line.match(LIST_ITEM)
    if (listed) lines.push(head(listed[1], item))
    else if (first) {
      lines.push(line.split(/(?<=[.!?])\s+/)[0])
      first = false
    } else if (line.endsWith(':') || line.startsWith('#')) lines.push(head(line, item))
  }
  return head(lines.join('\n'), Math.min(60, Math.max(15, Math.ceil(count(text) * 0.35))))
}

/** The decision for one message, without the search words. `before` is the message of the person that it answers. */
function decide(role: string | null, text: string, before = ''): Omit<Decision, 'keywords'> {
  if (isSmallTalk(text) || (role !== 'user' && before && isSmallTalk(before) && count(text) <= 25)) {
    return { how: 'skip', why: 'small', kept: '' }
  }
  if (role === 'user') {
    const mine = isPersonal(text) || !looksEnglish(text)
    const kept = head(text, mine ? MAX_WORDS.mine : MAX_WORDS.topic)
    const short = kept.length < text.length
    return { how: short ? 'short' : 'full', why: mine ? 'mine' : short ? 'topic' : 'all', kept }
  }
  const kept = outline(text) || head(text, 25)
  return kept.length >= text.length ? { how: 'full', why: 'all', kept: text } : { how: 'short', why: 'gist', kept }
}

/** Counts in how many messages each word occurs. Together all chats tell which words are rare. */
export function countWords(seenIn: Map<string, number>, text: string): void {
  for (const w of new Set(words(text))) seenIn.set(w, (seenIn.get(w) ?? 0) + 1)
}

/** Rare words of the part that is left out: they take little space and make it possible to find the message. */
function rareWords(text: string, kept: string, seenIn: Map<string, number>): string[] {
  const all = words(text)
  const stored = new Set(words(kept).map(stem))
  const often = (w: string) => seenIn.get(w) ?? 0
  return [...new Set(all)]
    .filter((w) => letters(w) > 2 && !stored.has(stem(w)))
    .sort((a, b) => often(a) - often(b) || letters(b) - letters(a) || (a < b ? -1 : 1))
    .slice(0, Math.min(MAX_KEYWORDS, Math.ceil((all.length - count(kept)) / 4)))
}

/** Decides for the messages of one chat, in the order in which they were written. */
export function siftChat(messages: ChatMessage[], seenIn: Map<string, number>): Decision[] {
  const said = new Set<string>()
  return messages.map(({ role, text, before }) => {
    if (role === 'user' && said.has(text)) return { how: 'skip', why: 'again', kept: '', keywords: [] }
    if (role === 'user') said.add(text)
    const decision = decide(role, text, before)
    return { ...decision, keywords: decision.how === 'short' ? rareWords(text, decision.kept, seenIn) : [] }
  })
}

/** A plain thread: every message answers the one above it. */
export const asThread = <T extends ChatMessage>(messages: T[]): (T & { before: string })[] =>
  messages.map((m, i) => ({ ...m, before: messages[i - 1]?.role === 'user' ? messages[i - 1].text : '' }))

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

/** Takes out what is only decoration: bold marks and the hidden signs of web sources. */
export const clean = (text: string) =>
  text
    .replace(/\ue200[^\ue201]*\ue201/g, '')
    .replace(/【[^】\n]*†[^】\n]*】/g, '')
    .replace(/\*\*/g, '')
    .trim()

/** "[Image]" stands for something that is not text (see partsToText). Two of them are not the same message sent twice. */
const NO_TEXT = /^(?:\[\w+\]|\s)*$/

/** Applies the rule to the messages of one chat. */
export function essentialTexts(messages: ChatMessage[], seenIn: Map<string, number>): StoredText[] {
  const cleaned = messages.map((m) => ({ role: m.role, text: clean(m.text), before: clean(m.before ?? '') }))
  return siftChat(cleaned, seenIn).map(({ why, kept, keywords }, i) => {
    const { text } = messages[i]
    const searchWords = keywords.join(' ')
    // Nothing is left out, or so little that the parts would need as much space as the whole.
    if (kept === cleaned[i].text || NO_TEXT.test(text) || (searchWords && kept.length + searchWords.length >= text.length)) return wholeText(text)
    return { text: kept, why, fullBytes: Buffer.byteLength(text), textHash: textHash(text), searchWords }
  })
}
