// Standalone room server for development: `npm run server`.
//
// Production serves rooms from the app itself (server/routes/_ws.ts). This
// entry exists so the frontend can hot-reload without restarting live rooms.

import { WebSocketServer } from 'ws'
import { connect } from './rooms.ts'
import type { WebSocket } from 'ws'

const PORT = Number(process.env.PORT ?? 3001)
const MAX_PAYLOAD = 4096

const wss = new WebSocketServer({ port: PORT, maxPayload: MAX_PAYLOAD })

wss.on('connection', (socket: WebSocket) => {
  const session = connect({
    send: (data) => {
      if (socket.readyState === socket.OPEN) socket.send(data)
    },
  })
  socket.on('message', (data) => session.receive(String(data)))
  socket.on('close', () => session.close())
})

console.log(`pudge-war room server listening on ws://localhost:${PORT}/`)
