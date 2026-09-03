// One Durable Object per room code. Cloudflare guarantees a single instance
// per id worldwide, which is exactly the ownership rule the simulation needs -
// no cross-instance sync, because there is never a second instance.

import { SERVER_HZ } from '../src/game/protocol.ts'
import { RoomCore, openSession } from '../server/room-core.ts'
import type { Session } from '../server/room-core.ts'
import type { Env } from './env.ts'

export class Room {
  private room: RoomCore | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly sessions = new Map<WebSocket, Session>()

  // The runtime always constructs a Durable Object as (state, env), so the
  // first parameter has to stay even though nothing here is persisted: the
  // world is rebuilt per match and players reconnect rather than resume.
  constructor(_state: DurableObjectState, _env: Env) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (request.headers.get('upgrade') !== 'websocket') {
      return new Response('expected websocket', { status: 426 })
    }

    const code = (url.searchParams.get('code') ?? '').toUpperCase()
    const kills = Number(url.searchParams.get('kills'))
    this.room ??= new RoomCore(code, kills)
    this.start()

    const pair = new WebSocketPair()
    const [client, server] = [pair[0], pair[1]]
    server.accept()

    const session = openSession(
      { send: (data) => this.trySend(server, data) },
      // The Durable Object id is derived from the code, so this object is
      // already the right room; the code only has to match.
      (asked) => (asked === this.room?.code ? this.room : null),
    )
    this.sessions.set(server, session)

    server.addEventListener('message', (event) => {
      if (typeof event.data === 'string') session.receive(event.data)
    })
    const drop = () => this.drop(server)
    server.addEventListener('close', drop)
    server.addEventListener('error', drop)

    return new Response(null, { status: 101, webSocket: client })
  }

  private trySend(socket: WebSocket, data: string) {
    try {
      socket.send(data)
    } catch {
      this.drop(socket)
    }
  }

  private drop(socket: WebSocket) {
    this.sessions.get(socket)?.close()
    this.sessions.delete(socket)
    try {
      socket.close()
    } catch {
      // Already gone; nothing to close.
    }
    if (this.room?.empty) this.stop()
  }

  private start() {
    if (this.timer) return
    this.timer = setInterval(() => {
      const payload = this.room?.tick()
      if (payload) this.room?.broadcast(payload)
    }, 1000 / SERVER_HZ)
  }

  private stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.room = null
  }
}
