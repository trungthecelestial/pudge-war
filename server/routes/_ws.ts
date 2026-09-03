// Rooms served by the app itself, at /_ws on the same origin as the site.
// Needs `features: { websocket: true }` on the nitro plugin.

import { defineWebSocketHandler } from 'nitro'
import { connect } from '../rooms.ts'
import type { Session } from '../rooms.ts'

const sessions = new Map<string, Session>()

export default defineWebSocketHandler({
  open(peer) {
    sessions.set(peer.id, connect({ send: (data) => peer.send(data) }))
  },
  message(peer, message) {
    sessions.get(peer.id)?.receive(message.text())
  },
  close(peer) {
    sessions.get(peer.id)?.close()
    sessions.delete(peer.id)
  },
  error(peer) {
    sessions.get(peer.id)?.close()
    sessions.delete(peer.id)
  },
})
