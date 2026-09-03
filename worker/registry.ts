// Durable Objects cannot be listed, so live rooms announce themselves to this
// one. Entries expire on their own, which means a room whose object is evicted
// mid-heartbeat drops off the list instead of haunting it forever.

import type { RoomSummary } from '../server/room-core.ts'

/** Every room announces to the same registry object. */
export const REGISTRY_ID = 'rooms'
/** An entry survives this long without a heartbeat. */
export const ROOM_TTL_MS = 6000

type Entry = { summary: RoomSummary; expiresAt: number }

const readScore = (raw: unknown): [number, number] => {
  const pair = Array.isArray(raw) ? raw : []
  return [Number(pair[0]) || 0, Number(pair[1]) || 0]
}

export class RoomRegistry {
  private readonly entries = new Map<string, Entry>()

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/announce') {
      const body = (await request.json()) as Record<string, unknown>
      const code = String(body.code ?? '')
      if (body.gone) {
        this.entries.delete(code)
      } else {
        const ttl = Number(body.ttl) || ROOM_TTL_MS
        // Rebuilt field by field so bookkeeping like `ttl` never reaches the
        // public room list.
        this.entries.set(code, {
          summary: {
            code,
            players: Number(body.players) || 0,
            seats: Number(body.seats) || 0,
            score: readScore(body.score),
            killsToWin: Number(body.killsToWin) || 0,
            finished: body.finished === true,
          },
          expiresAt: Date.now() + ttl,
        })
      }
      return new Response(null, { status: 204 })
    }

    const now = Date.now()
    for (const [code, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(code)
    }
    const rooms = [...this.entries.values()]
      .map((e) => e.summary)
      .sort((a, b) => b.players - a.players || a.code.localeCompare(b.code))

    return Response.json(
      { rooms },
      { headers: { 'cache-control': 'no-store' } },
    )
  }
}
