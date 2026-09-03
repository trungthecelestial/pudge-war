// One room, and the session handling around it. Knows nothing about how bytes
// reach a player, so it backs every host: the Node `ws` server, the Nitro
// WebSocket route, and a Cloudflare Durable Object.

import * as C from '../src/game/constants.ts'
import { botInput } from '../src/game/bot.ts'
import {
  MAIN_ROOM,
  SNAPSHOT_EVERY,
  sanitizeInput,
  sanitizeName,
  sanitizePortrait,
} from '../src/game/protocol.ts'
import {
  claimSlot,
  createWorld,
  idleInput,
  releaseSlot,
  setBotCount,
  step,
} from '../src/game/sim.ts'
import type { ServerMessage } from '../src/game/protocol.ts'
import type { GameEvent, Input, Team, World } from '../src/game/sim.ts'

/** Whatever the transport gives us to talk to one player. */
export type Connection = { send: (data: string) => void }

/** What a lobby needs to show a room without joining it. */
export type RoomSummary = {
  code: string
  players: number
  seats: number
  score: [number, number]
  killsToWin: number
  finished: boolean
}

type Member = {
  conn: Connection
  pudgeId: number
  name: string
  input: Input
}

const newSeed = () => (Math.random() * 2 ** 31) >>> 0

/** Most sim time one tick() call will make up for, in seconds. */
const MAX_CATCHUP = 0.25

const send = (conn: Connection, msg: ServerMessage) =>
  conn.send(JSON.stringify(msg))

export class RoomCore {
  readonly code: string
  readonly killsToWin: number
  world: World
  readonly members = new Set<Member>()
  /** Events since the last snapshot, so nothing is lost between broadcasts. */
  private pending: Array<GameEvent> = []
  private ticks = 0
  /** Wall clock of the last tick() call, and the sim time still owed from it. */
  private lastAt: number | null = null
  private owed = 0

  constructor(code: string, killsToWin: number) {
    this.code = code
    this.killsToWin = killsToWin
    this.world = this.freshWorld()
  }

  get empty() {
    return this.members.size === 0
  }

  private freshWorld() {
    const world = createWorld({
      perTeam: C.PER_TEAM,
      killsToWin: this.killsToWin,
      seed: newSeed(),
    })
    // A room starts with no bots at all: empty seats are benched until B or N
    // asks for them. createWorld leaves every seat on the board, so bench them
    // here rather than waiting for the first join, which only touches one team.
    setBotCount(world, 0, world.botCount[0])
    setBotCount(world, 1, world.botCount[1])
    return world
  }

  /**
   * Advance the world to `now` in fixed C.TICK steps, and return the newest
   * snapshot to broadcast, or null.
   *
   * The host's timer decides when this runs, never how far the world moves: a
   * 1000/60ms interval fires every ~24ms on a Windows host (the system clock
   * granularity is 15.6ms), and treating each firing as a full 1/60s ran the
   * whole simulation at ~0.69x. Clients predict their own pudge at full speed,
   * so that drift dragged them back onto the server position every stride.
   */
  tick(now = Date.now()): string | null {
    this.lastAt ??= now
    // Cap the catch-up: a host that was suspended loses that time rather than
    // simulating minutes in one call.
    this.owed = Math.min(MAX_CATCHUP, this.owed + (now - this.lastAt) / 1000)
    this.lastAt = now

    let payload: string | null = null
    while (this.owed >= C.TICK) {
      this.owed -= C.TICK
      payload = this.stepOnce() ?? payload
    }
    return payload
  }

  /** One fixed step. Returns a payload on snapshot ticks, or null. */
  private stepOnce(): string | null {
    const inputs = new Map<number, Input>()
    for (const m of this.members) inputs.set(m.pudgeId, m.input)
    for (const p of this.world.pudges) {
      if (p.isBot && p.alive) inputs.set(p.id, botInput(this.world, p))
    }
    step(this.world, inputs, C.TICK)
    this.pending.push(...this.world.events)

    if (++this.ticks % SNAPSHOT_EVERY !== 0) return null
    // The whole world goes on the wire, bot memory and all. It is ~2KB of JSON
    // per snapshot; swap to a trimmed delta payload if player counts grow.
    const world = { ...this.world, events: this.pending }
    this.pending = []
    return JSON.stringify({ t: 'state', world } satisfies ServerMessage)
  }

  broadcast(payload: string) {
    for (const m of this.members) m.conn.send(payload)
  }

  /** The side with fewer humans, so one room stays roughly even. */
  private smallerTeam(): Team {
    let blue = 0
    for (const m of this.members) {
      if (this.world.pudges[m.pudgeId].team === 0) blue++
    }
    return blue * 2 <= this.members.size ? 0 : 1
  }

  join(conn: Connection, name: string, portrait: string): Member | null {
    // Seats are assigned, not chosen: one room only stays playable if the
    // teams stay even. A full room is the only refusal.
    const team = this.smallerTeam()
    const pudge =
      claimSlot(this.world, team, name, portrait) ??
      claimSlot(this.world, team === 0 ? 1 : 0, name, portrait)
    if (!pudge) {
      send(conn, { t: 'error', message: 'room is full' })
      return null
    }
    const member: Member = {
      conn,
      pudgeId: pudge.id,
      name,
      input: idleInput(),
    }
    this.members.add(member)
    send(conn, {
      t: 'joined',
      code: this.code,
      you: pudge.id,
      killsToWin: this.killsToWin,
    })
    return member
  }

  leave(member: Member) {
    this.members.delete(member)
    releaseSlot(this.world, member.pudgeId)
  }

  restart() {
    const bots = [this.world.botCount[0], this.world.botCount[1]] as const
    this.world = this.freshWorld()
    // Re-seat everyone; slot ids are stable so nobody has to reconnect.
    for (const m of this.members) {
      const p = this.world.pudges[m.pudgeId]
      p.isBot = false
      p.name = m.name
    }
    // The bot count is a room setting, so it survives the reset.
    setBotCount(this.world, 0, bots[0])
    setBotCount(this.world, 1, bots[1])
    this.pending = []
  }

  summary(): RoomSummary {
    return {
      code: this.code,
      players: this.members.size,
      seats: this.world.pudges.length,
      score: [this.world.score[0], this.world.score[1]],
      killsToWin: this.killsToWin,
      finished: this.world.winner !== null,
    }
  }
}

/** One connected player, from the moment they open a socket. */
export type Session = {
  /** Feed it each raw text frame. */
  receive: (data: string) => void
  close: () => void
}

/**
 * Resolve the room a join message asks for. The Node host looks it up in a map
 * and creates it on demand; a Durable Object already is the room and only has
 * to validate the code.
 */
export type ResolveRoom = (code: string, killsToWin: number) => RoomCore | null

export function openSession(conn: Connection, resolve: ResolveRoom): Session {
  let room: RoomCore | null = null
  let member: Member | null = null

  const join = (msg: Record<string, unknown>) => {
    const found = resolve(MAIN_ROOM, C.KILLS_TO_WIN)
    if (!found) {
      send(conn, { t: 'error', message: 'no room' })
      return
    }
    room = found
    member = room.join(
      conn,
      sanitizeName(msg.name),
      sanitizePortrait(msg.portrait),
    )
    if (!member) room = null
  }

  return {
    receive(data) {
      // Everything here is attacker-controlled, so the message is read as
      // unknown fields and rebuilt, never trusted as a ClientMessage.
      let raw: unknown
      try {
        raw = JSON.parse(data)
      } catch {
        return
      }
      if (typeof raw !== 'object' || raw === null) return
      const msg = raw as Record<string, unknown>

      if (msg.t === 'join') {
        if (!member) join(msg)
        return
      }
      if (!member || !room) return
      if (msg.t === 'input') {
        member.input = sanitizeInput(msg.input)
        return
      }
      if (msg.t === 'bots') {
        setBotCount(room.world, msg.team === 1 ? 1 : 0, Number(msg.count) || 0)
        return
      }
      if (msg.t === 'restart' && room.world.winner !== null) room.restart()
    },

    close() {
      if (room && member) room.leave(member)
      room = null
      member = null
    },
  }
}
