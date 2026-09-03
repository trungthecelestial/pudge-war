// Node host for rooms: many rooms in one process, each on its own tick timer.
// Used by the standalone dev server and the Nitro WebSocket route.
//
// Every room here lives in this process's memory, so exactly one instance may
// serve a given room code. The Cloudflare host (worker/) removes that limit by
// giving each room its own Durable Object.

import { SERVER_HZ } from '../src/game/protocol.ts'
import { RoomCore, openSession } from './room-core.ts'
import type { Connection, RoomSummary, Session } from './room-core.ts'

type Hosted = { room: RoomCore; timer: ReturnType<typeof setInterval> }

// The WebSocket route and the SSR/API handlers are bundled into separate
// server chunks, so each gets its own copy of this module. Anchoring the store
// on globalThis keeps them pointed at one set of rooms; without it /api/rooms
// reports an empty list while games are running.
const store = globalThis as typeof globalThis & {
  __pudgeWarRooms?: Map<string, Hosted>
}
const rooms = (store.__pudgeWarRooms ??= new Map<string, Hosted>())

function host(code: string, killsToWin: number): RoomCore {
  const existing = rooms.get(code)
  if (existing) return existing.room

  const room = new RoomCore(code, killsToWin)
  const timer = setInterval(() => {
    const payload = room.tick()
    if (payload) room.broadcast(payload)
  }, 1000 / SERVER_HZ)
  rooms.set(code, { room, timer })
  console.log(`room ${code} created (first to ${killsToWin})`)
  return room
}

function reap(code: string) {
  const hosted = rooms.get(code)
  if (!hosted || !hosted.room.empty) return
  clearInterval(hosted.timer)
  rooms.delete(code)
  console.log(`room ${code} closed`)
}

export function listRooms(): Array<RoomSummary> {
  return [...rooms.values()]
    .map((h) => h.room.summary())
    .sort((a, b) => b.players - a.players || a.code.localeCompare(b.code))
}

export function connect(conn: Connection): Session {
  let joined: string | null = null
  const session = openSession(conn, (code, kills) => {
    const room = host(code, kills)
    joined = code
    return room
  })
  return {
    receive: session.receive,
    close() {
      session.close()
      if (joined) reap(joined)
    },
  }
}

export type { Connection, RoomSummary, Session }
