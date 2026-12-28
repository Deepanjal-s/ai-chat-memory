/*
 * Watches the open ChatGPT page. A few seconds after the page stops changing (and no reply is still being
 * generated), it takes a snapshot of the conversation and hands it to the background worker, which delivers it
 * to the Conversation Memory app. Identical snapshots are not sent twice.
 */
;(function () {
  const E = globalThis.AIMExtract
  if (!E) return
  let timer = null
  let lastHash = null
  let lastUrl = location.href
  let emptyTries = 0

  async function digest(s) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
  }

  // After the extension is reloaded or updated, this old copy in an open tab loses its link to the extension.
  // Stop quietly instead of throwing "Extension context invalidated"; reloading the tab starts the new copy.
  let observer = null
  let navTimer = null
  function alive() {
    try {
      if (chrome.runtime && chrome.runtime.id) return true
    } catch (e) {}
    clearTimeout(timer)
    clearInterval(navTimer)
    if (observer) observer.disconnect()
    return false
  }

  function send(msg) {
    if (!alive()) return
    try {
      chrome.runtime.sendMessage(msg).catch(() => {})
    } catch (e) {
      alive()
    }
  }

  function schedule(delay) {
    if (!alive()) return
    clearTimeout(timer)
    timer = setTimeout(capture, delay || 2500)
  }

  async function capture(force) {
    if (!alive()) return
    let snap
    try {
      snap = E.extractConversation(document, location)
    } catch (e) {
      send({ type: 'extract_error', error: String(e && e.message) })
      return
    }
    if (!snap) return
    if (snap.messages.length === 0) {
      // A conversation page with no readable messages: retry while it loads, then report it instead of failing silently.
      if (++emptyTries === 4) {
        send({ type: 'extract_error', error: 'no messages found on this page (ChatGPT layout may have changed)' })
      }
      if (emptyTries < 4) schedule(3000)
      return
    }
    emptyTries = 0
    if (snap.streaming) return schedule(3000) // wait until the reply is complete
    const payload = {
      conversationId: snap.conversationId,
      title: snap.title,
      url: snap.url,
      capturedAt: new Date().toISOString(),
      extensionVersion: (() => { try { return chrome.runtime.getManifest().version } catch (e) { return 'unknown' } })(),
      messages: snap.messages,
    }
    const h = await digest(JSON.stringify([payload.conversationId, payload.title, payload.messages]))
    if (h === lastHash && !force) return
    lastHash = h
    if (!alive()) return
    send({ type: 'capture', payload })
  }

  observer = new MutationObserver(() => schedule())
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  // ChatGPT is a single-page app: detect navigation between conversations.
  navTimer = setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href
      lastHash = null
      emptyTries = 0
      schedule(2000)
    }
  }, 1000)
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'capture_now') capture(true)
  })
  schedule(3000)
})()
