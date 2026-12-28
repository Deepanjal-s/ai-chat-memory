/*
 * Reads the conversation currently displayed on chatgpt.com from the page itself (the DOM).
 * It does not call ChatGPT's internal APIs, and does not read cookies, storage or credentials.
 * Kept free of extension APIs so it can be tested against a simulated page.
 */
;(function () {
  const BLOCK = new Set(['P', 'DIV', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'TABLE', 'TR', 'SECTION', 'ARTICLE', 'HR'])
  const ROLES = new Set(['user', 'assistant', 'tool', 'system'])
  const SAID = /^\s*(you|chatgpt|the assistant|assistant)\s+said:?\s*$/i

  function conversationIdFromPath(pathname) {
    const m = String(pathname || '').match(/\/c\/([A-Za-z0-9-]{8,100})(?:[/?#]|$)/)
    return m ? m[1] : null
  }

  /** Text of an element with sensible line breaks; code blocks become fenced blocks; buttons are ignored. */
  function textOf(root) {
    let out = ''
    const walk = (node) => {
      if (node.nodeType === 3) {
        out += node.nodeValue
        return
      }
      if (node.nodeType !== 1) return
      const el = node
      const tag = el.tagName
      if (tag === 'BUTTON' || tag === 'SVG' || tag === 'svg' || el.getAttribute('aria-hidden') === 'true' || tag === 'STYLE' || tag === 'SCRIPT') return
      if (tag === 'PRE') {
        const code = el.querySelector('code') || el
        const lang = ((code.className || '').match(/language-([\w+#-]+)/) || [])[1] || ''
        out += '\n```' + lang + '\n' + code.textContent.replace(/\n$/, '') + '\n```\n'
        return
      }
      if (tag === 'BR') {
        out += '\n'
        return
      }
      const block = BLOCK.has(tag)
      if (block) out += '\n'
      if (tag === 'LI') out += '- '
      if (tag === 'TD' || tag === 'TH') out += ' | '
      for (const child of el.childNodes) walk(child)
      if (block) out += '\n'
    }
    walk(root)
    return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  }

  /** "2/3" switcher shown next to an edited or regenerated message. */
  function variantOf(turn) {
    if (!turn) return null
    for (const el of turn.querySelectorAll('div, span')) {
      if (el.children.length > 0) continue
      const m = (el.textContent || '').match(/^\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*$/)
      if (m && Number(m[2]) > 1 && Number(m[1]) <= Number(m[2])) return { index: Number(m[1]), count: Number(m[2]) }
    }
    return null
  }

  function cleanTitle(t) {
    const s = String(t || '').replace(/\s*[|\-–]\s*ChatGPT\s*$/i, '').trim()
    return s && s.toLowerCase() !== 'chatgpt' ? s : null
  }

  /** Maps a role attribute value from either page layout to user / assistant / tool / system. */
  function normRole(v, el) {
    const r = String(v || '').toLowerCase()
    if (ROLES.has(r)) return r
    if (/user|human/.test(r)) return 'user'
    if (/assistant|agent|model|bot|ai/.test(r)) return 'assistant'
    if (/tool/.test(r)) return 'tool'
    if (/system/.test(r)) return 'system'
    if (el && (el.hasAttribute('data-user-message-bubble') || el.querySelector('[data-user-message-bubble]'))) return 'user'
    return null
  }

  /** Copy of the element without UI chrome (buttons, labels marked to be skipped by ChatGPT's own find). */
  function contentClone(el) {
    const c = el.cloneNode(true)
    for (const x of c.querySelectorAll('[data-thread-find-skip], [role="toolbar"], [contenteditable] [data-placeholder]')) x.remove()
    // Hidden accessibility labels such as "You said:" / "ChatGPT said:".
    for (const x of c.querySelectorAll('h1, h2, h3, h4, h5, h6, span, div')) {
      if (x.children.length === 0 && SAID.test(x.textContent || '')) x.remove()
    }
    return c
  }

  function messageIdOf(el) {
    const own = el.getAttribute('data-message-id') || el.getAttribute('data-chatgpt-selection-message-id') || el.getAttribute('data-dil-message-id')
    if (own) return own
    const list = el.getAttribute('data-chatgpt-search-message-ids')
    if (list) {
      const first = list.split(/[\s,]+/).find((x) => /^[A-Za-z0-9-]{8,}$/.test(x))
      if (first) return first
    }
    const inner = el.querySelector('[data-message-id], [data-chatgpt-selection-message-id], [data-dil-message-id]')
    if (inner) return inner.getAttribute('data-message-id') || inner.getAttribute('data-chatgpt-selection-message-id') || inner.getAttribute('data-dil-message-id')
    return null
  }

  /**
   * The role marker may sit on a small label next to the message rather than around it. Climb to the largest
   * ancestor that still contains this one marker only: that is the whole message.
   */
  function containerOf(el, attr, doc) {
    let c = el
    while (c.parentElement && c.parentElement !== doc.body && c.parentElement.tagName !== 'MAIN') {
      if (c.parentElement.querySelectorAll('[' + attr + ']').length > 1) break
      c = c.parentElement
    }
    return c
  }

  function extractConversation(doc, loc) {
    const conversationId = conversationIdFromPath(loc.pathname)
    if (!conversationId) return null
    const messages = []
    // Layout up to late 2026 used data-message-author-role; the current one uses data-conversation-role.
    const legacy = doc.querySelectorAll('[data-message-author-role]').length > 0
    const attr = legacy ? 'data-message-author-role' : 'data-conversation-role'
    for (const el of doc.querySelectorAll('[' + attr + ']')) {
      // Skip elements nested inside another message element (avoid double counting).
      if (el.parentElement && el.parentElement.closest('[' + attr + ']')) continue
      const role = normRole(el.getAttribute(attr), el)
      if (!role) continue
      let text
      if (legacy) {
        const content = el.querySelector('.markdown') || el.querySelector('.whitespace-pre-wrap') || el
        // A picture without words keeps its place, with the same mark as in an export: the next reply belongs to it.
        text = textOf(content) || (role === 'user' && el.querySelector('img') ? '[Image]' : '')
      } else {
        const box = containerOf(el, attr, doc)
        const content = (role === 'user' && box.querySelector('[data-user-message-bubble]')) || box
        text = textOf(contentClone(content)).replace(/^\s*(you|chatgpt)\s+said:\s*/i, '').trim()
        if (!text) {
          // Label and message are siblings: take what follows the label up to the next role marker.
          const parts = []
          for (let n = box.nextElementSibling; n; n = n.nextElementSibling) {
            if (n.hasAttribute(attr) || n.querySelector('[' + attr + ']')) break
            parts.push(textOf(contentClone(n)))
          }
          text = parts.join('\n\n').trim()
        }
        if (!text && role === 'user' && box.querySelector('img')) text = '[Image]'
        if (!text) continue
        messages.push({ id: messageIdOf(el) || messageIdOf(box), role, text, model: el.getAttribute('data-message-model-slug') || null, variant: variantOf(box.closest('[data-turn-key]') || box) })
        continue
      }
      if (!text) continue
      const turn = el.closest('[data-testid^="conversation-turn"]') || el.closest('[data-turn-key]') || el.closest('article') || el.parentElement
      messages.push({
        id: messageIdOf(el),
        role,
        text,
        model: el.getAttribute('data-message-model-slug') || null,
        variant: variantOf(turn),
      })
    }
    const navLink = doc.querySelector('nav a[href$="/c/' + conversationId + '"]')
    const title = (navLink && navLink.textContent && navLink.textContent.trim()) || cleanTitle(doc.title)
    const streaming = !!doc.querySelector('[data-testid="stop-button"], button[aria-label="Stop generating"], button[aria-label="Stop streaming"]')
    return { conversationId, title: title || null, url: loc.href, messages, streaming }
  }

  globalThis.AIMExtract = { extractConversation, normRole, conversationIdFromPath, textOf, variantOf }
})()
