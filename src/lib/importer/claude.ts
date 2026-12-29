import { ConversationFormatError, type RawConversation, type RawNode } from './normalize'

interface ClaudeFile {
  file_name?: string | null
  file_type?: string | null
  file_size?: number | null
  extracted_content?: string | null
}

interface ClaudeMessage {
  uuid: string
  sender: 'human' | 'assistant'
  created_at?: string
  updated_at?: string
  parent_message_uuid?: string | null
  text?: string | null
  content?: ({ type: string; text?: string | null } | null)[] | null
  attachments?: (ClaudeFile | null)[] | null
  files?: (ClaudeFile | null)[] | null
}

export interface ClaudeConversation {
  uuid: string
  name?: string | null
  created_at?: string
  updated_at?: string
  chat_messages: ClaudeMessage[]
}

export function isClaude(raw: RawConversation | ClaudeConversation): raw is ClaudeConversation {
  return Array.isArray(raw?.chat_messages)
}

function seconds(iso?: string): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  // Date.parse drops the last three digits of Claude's microsecond timestamps.
  const extra = iso.match(/\.\d{3}(\d{1,3})/)?.[1]
  return ms / 1000 + (extra ? Number(extra.padEnd(3, '0')) / 1_000_000 : 0)
}

function message(m: ClaudeMessage) {
  // One empty entry must not cost the whole chat.
  const files = [...(m.attachments ?? []), ...(m.files ?? [])].filter((f) => !!f)
  const parts: string[] = []
  for (const part of m.content ?? []) {
    if (part?.type === 'text' && part.text?.trim()) parts.push(part.text)
  }
  if (!parts.length && m.text?.trim()) parts.push(m.text)
  // A long paste can be the only text in a message.
  for (const a of m.attachments ?? []) if (a?.extracted_content?.trim()) parts.push(a.extracted_content)
  const filesOnly = files.length > 0 && !parts.length
  if (filesOnly) {
    for (const f of files) parts.push(`[${f.file_name || 'file'}]`)
  }
  const attachments = files.map((f) => ({ name: f.file_name, mime_type: f.file_type, size: f.file_size }))
  return {
    id: m.uuid,
    author: { role: m.sender === 'human' ? 'user' : m.sender },
    create_time: seconds(m.created_at) ?? seconds(m.updated_at),
    content: { content_type: filesOnly ? 'file' : 'text', parts },
    metadata: attachments.length ? { attachments } : undefined,
  }
}

/** Build the message tree for the normalizer without changing the original export. */
export function fromClaude(chat: ClaudeConversation): RawConversation {
  const tree = chat.chat_messages.some((m) => m.parent_message_uuid)
  const mapping: Record<string, RawNode> = Object.create(null)
  const nodes = chat.chat_messages.map((m) => {
    if (!m.uuid || typeof m.uuid !== 'string') throw new ConversationFormatError('Claude message has no uuid')
    if (mapping[m.uuid]) throw new ConversationFormatError(`Duplicate Claude message uuid ${m.uuid}`)
    const node = { id: m.uuid, parent: m.parent_message_uuid || null, children: [] as string[], message: message(m) }
    mapping[m.uuid] = node
    return node
  })

  // Keep siblings in a stable order across exports. Old exports have only the array order.
  if (tree) nodes.sort((a, b) => (a.message.create_time ?? 0) - (b.message.create_time ?? 0))
  for (const [i, node] of nodes.entries()) {
    const parent = tree ? node.parent : nodes[i - 1]?.id
    // Claude uses a placeholder UUID for roots.
    node.parent = parent && mapping[parent] ? parent : null
    if (node.parent) mapping[node.parent].children!.push(node.id)
  }
  const current = nodes.findLast((node) => !node.children.length)
  return {
    id: chat.uuid,
    title: chat.name,
    create_time: seconds(chat.created_at),
    update_time: seconds(chat.updated_at),
    current_node: current?.id ?? null,
    mapping,
  }
}
