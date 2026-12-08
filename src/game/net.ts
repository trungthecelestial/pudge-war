// Online play: the server owns the simulation. We send inputs, render
// interpolated snapshots, and never advance the world ourselves.

import * as C from './constants.ts'
import { attachInput, attachViewport, pushKills } from './client.ts'
import { drawHud } from './hud.ts'
import { createScene } from './scene.ts'
import { resolveBody } from './sim.ts'
import type { FeedLine } from './hud.ts'
import type { Hook, Pudge, Team, World } from './sim.ts'
import { MAIN_ROOM } from './protocol.ts'
import type { ClientMessage, ServerMessage } from './protocol.ts'

/**
 * Render this far behind the newest snapshot so there is always a pair to
 * interpolate between. One snapshot interval (1000 / SERVER_HZ * SNAPSHOT_EVERY
 * = 33.3ms) plus slack. Larger than about two intervals and the blend factor
 * clamps to 0 every frame, which stops interpolating and renders a whole
 * snapshot late.
 */
const INTERP_DELAY = 50
const INPUT_HZ = 30
/** Reconnect backoff: doubles per attempt from this, capped, plus jitter. */
const RETRY_BASE = 500
const RETRY_MAX = 8000
const RETRY_JITTER = 250
/**
 * Prediction error past this is a teleport, not drift: respawn, a drag, a
 * reconnect onto another slot. Snap instead of gliding across the map.
 */
const SNAP = C.PUDGE_RADIUS * 4
/** How hard a standing pudge is pulled back onto the server's position. */
const SETTLE = 0.2

export type NetOptions = {
  url: string
  name: string
  portrait: string
  onStatus: (status: string) => void
  /** Unspent upgrade points, reported only when the number changes. */
  onPoints: (points: number) => void
  /** The match was won, or a new one began. */
  onOver: (over: boolean) => void
}

type Stamped = { at: number; world: World }

/** The 3D scene mounts inside stage; canvas lies on top for HUD and input. */
export function mountNetGame(
  stage: HTMLElement,
  canvas: HTMLCanvasElement,
  opts: NetOptions,
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas 2d context unavailable')

  const scene = createScene(stage)
  const viewport = attachViewport(canvas, scene.fit)
  const input = attachInput(canvas, viewport.view)

  let prev: Stamped | null = null
  let next: Stamped | null = null
  let me = 0
  let feed: Array<FeedLine> = []
  let raf = 0
  let disposed = false
  let points = 0
  let over = false
  // Your own pudge is simulated locally: waiting a round trip to see your own
  // step is what "laggy" feels like. Everyone else stays interpolated.
  let pred: { x: number; y: number } | null = null
  let lastFrameAt = performance.now()

  let socket: WebSocket | null = null
  let attempt = 0
  /** Set when the server refused us; retrying would just be refused again. */
  let refused = false
  let retryTimer = 0

  // The code rides in the query string as well as the join message: a
  // Cloudflare deploy has to pick the room's Durable Object at upgrade time,
  // before the client can say anything. Hosts that do not need it ignore it.
  const url = new URL(opts.url)
  url.searchParams.set('code', MAIN_ROOM)

  const send = (m: ClientMessage) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(m))
  }

  const connect = () => {
    opts.onStatus(attempt === 0 ? 'connecting…' : 'reconnecting…')
    const ws = new WebSocket(url)
    socket = ws

    ws.addEventListener('open', () => {
      attempt = 0
      // The slot is re-claimed from scratch, so the server may seat us on a
      // different pudge than last time; `joined` carries the new id.
      send({ t: 'join', name: opts.name, portrait: opts.portrait })
    })

    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(String(e.data)) as ServerMessage
      if (msg.t === 'joined') {
        me = msg.you
        opts.onStatus('')
        return
      }
      if (msg.t === 'error') {
        refused = true
        opts.onStatus(msg.message)
        return
      }
      prev = next
      next = { at: performance.now(), world: msg.world }
      feed = pushKills(feed, msg.world)
      const now = msg.world.pudges[me].points
      if (now !== points) {
        points = now
        opts.onPoints(now)
      }
      if ((msg.world.winner !== null) !== over) {
        over = !over
        opts.onOver(over)
      }
    })

    // `error` is always followed by `close`, so reconnecting is handled in one
    // place and a failed first connect takes the same path as a dropped one.
    ws.addEventListener('close', () => {
      if (socket === ws) socket = null
      retry()
    })
  }

  const retry = () => {
    if (disposed || refused) return
    // Never interpolate across the gap: the first snapshot after a reconnect
    // is rendered as-is, and the stale one keeps drawing until it arrives.
    prev = null
    const delay =
      Math.min(RETRY_MAX, RETRY_BASE * 2 ** attempt) +
      Math.random() * RETRY_JITTER
    attempt++
    opts.onStatus('reconnecting…')
    retryTimer = window.setTimeout(connect, delay)
  }

  connect()

  const inputTimer = window.setInterval(() => {
    send({ t: 'input', input: input.read() })
  }, 1000 / INPUT_HZ)

  /**
   * Walk the local copy with the same rules the server uses, and correct it
   * only while standing still - the server's position is a round trip old, so
   * pulling toward it mid-stride would drag you backwards every frame.
   */
  const predict = (world: World, dt: number) => {
    const server = world.pudges[me] as Pudge | undefined
    if (!server) return world
    const rooted =
      !server.alive ||
      server.hookedBy !== null ||
      world.t < server.hiddenUntil ||
      world.hooks.some((h) => h.ownerId === me)
    const off = pred ? Math.hypot(pred.x - server.x, pred.y - server.y) : 0
    if (!pred || rooted || off > SNAP) {
      pred = { x: server.x, y: server.y }
      return world
    }

    const m = input.move()
    pred.x += m.x * C.MOVE_SPEED * dt
    pred.y += m.y * C.MOVE_SPEED * dt
    resolveBody(pred, C.PUDGE_RADIUS)
    if (m.x === 0 && m.y === 0) {
      pred.x = lerp(pred.x, server.x, SETTLE)
      pred.y = lerp(pred.y, server.y, SETTLE)
    }

    // Copy the array: `world` can be a stored snapshot, not a fresh blend.
    const pudges = world.pudges.slice()
    pudges[me] = { ...server, x: pred.x, y: pred.y }
    return { ...world, pudges }
  }

  const frame = (now: number) => {
    raf = requestAnimationFrame(frame)
    viewport.sync()

    if (input.takeRestart() && next?.world.winner !== null) {
      send({ t: 'restart' })
    }
    const cycle = input.takeBotCycle()
    if (cycle && next) {
      // Cycles 0..PER_TEAM and wraps, so one key covers add and clear.
      const mine = next.world.pudges[me].team
      const team = cycle === 'own' ? mine : ((1 - mine) as Team)
      const count = (next.world.botCount[team] + 1) % (C.PER_TEAM + 1)
      send({ t: 'bots', team, count })
    }

    const blended = interpolated(prev, next)
    if (!blended) return
    const dt = Math.min(0.1, (now - lastFrameAt) / 1000)
    lastFrameAt = now
    const world = predict(blended, dt)
    feed = feed.filter((l) => l.until > world.t)
    // A touch aim is wherever the last tap landed, so there the body follows the stick instead.
    scene.render(world, me, input.touch ? null : input.aim, dt)
    drawHud(ctx, world, me, viewport.view(), feed, input.aim, input.touch)
  }
  raf = requestAnimationFrame(frame)

  return () => {
    disposed = true
    cancelAnimationFrame(raf)
    clearInterval(inputTimer)
    clearTimeout(retryTimer)
    socket?.close()
    input.dispose()
    viewport.dispose()
    scene.dispose()
  }
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * k

/**
 * Blend the two newest snapshots at a fixed delay behind real time. Only
 * positions are blended; everything else is taken from the newer snapshot, so
 * scores and states never show a half-applied value.
 */
function interpolated(
  prev: Stamped | null,
  next: Stamped | null,
): World | null {
  if (!next) return null
  if (!prev) return next.world

  const target = performance.now() - INTERP_DELAY
  const span = next.at - prev.at
  const k = span <= 0 ? 1 : Math.min(1, Math.max(0, (target - prev.at) / span))

  const before = new Map(prev.world.pudges.map((p) => [p.id, p]))
  const pudges = next.world.pudges.map((p): Pudge => {
    const a = before.get(p.id)
    // A pudge that just teleported (respawn, drag release) has no sensible
    // midpoint, so only blend while it stayed put on the same side.
    if (!a || Math.hypot(p.x - a.x, p.y - a.y) > 400) return p
    return { ...p, x: lerp(a.x, p.x, k), y: lerp(a.y, p.y, k) }
  })

  const hooksBefore = new Map(prev.world.hooks.map((h) => [h.ownerId, h]))
  const hooks = next.world.hooks.map((h): Hook => {
    const a = hooksBefore.get(h.ownerId)
    if (!a || a.state !== h.state) return h
    return { ...h, x: lerp(a.x, h.x, k), y: lerp(a.y, h.y, k) }
  })

  // The clock comes from the newer snapshot, unblended, because every
  // non-positional field below does too. A lagged `t` read against a fresh
  // `hiddenUntil` or `cooldownUntil` draws those timers running late - a pudge
  // stays faded on screen for a frame or two after the server has already made
  // it hookable again.
  return { ...next.world, pudges, hooks }
}
