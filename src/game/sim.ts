// Headless, deterministic game simulation. No DOM, no canvas, no timers -
// step() is a pure-ish function of (world, inputs, dt) so the same code can run
// on an authoritative server later.

import * as C from './constants.ts'

export type Team = 0 | 1

export const UPGRADES = ['range', 'speed', 'radius'] as const
export type Upgrade = (typeof UPGRADES)[number]

export type HookState = 'flying' | 'retracting' | 'dragging'

export type Hook = {
  ownerId: number
  x: number
  y: number
  dx: number
  dy: number
  speed: number
  radius: number
  range: number
  traveled: number
  state: HookState
  grabbedId: number | null
  done: boolean
}

export type BotMemory = {
  dirX: number
  dirY: number
  until: number
  nextFireAt: number
}

export type Pudge = {
  id: number
  slot: number
  team: Team
  name: string
  isBot: boolean
  portrait: string
  x: number
  y: number
  vx: number
  vy: number
  alive: boolean
  respawnAt: number
  cooldownUntil: number
  level: number
  points: number
  up: Record<Upgrade, number>
  kills: number
  deaths: number
  /** id of the pudge whose hook is currently dragging us, or null. */
  hookedBy: number | null
  /** Hidden - and unhookable - while the clock is below this. */
  hiddenUntil: number
  hideReadyAt: number
  bot: BotMemory
}

export type GameEvent =
  | { type: 'fire'; x: number; y: number; team: Team }
  | { type: 'kill'; killer: number; victim: number }

export type Input = {
  moveX: number
  moveY: number
  aimX: number
  aimY: number
  fire: boolean
  hide: boolean
  /** index into UPGRADES, or -1. Consumed on the tick it is seen. */
  upgrade: number
}

export type MatchConfig = {
  perTeam: number
  killsToWin: number
  seed: number
}

export type World = {
  t: number
  /** How many empty seats each team fills with bots; the rest are benched. */
  botCount: [number, number]
  seed: number
  killsToWin: number
  pudges: Array<Pudge>
  hooks: Array<Hook>
  score: [number, number]
  winner: Team | null
  events: Array<GameEvent>
}

export const idleInput = (): Input => ({
  moveX: 0,
  moveY: 0,
  aimX: 0,
  aimY: 0,
  fire: false,
  hide: false,
  upgrade: -1,
})

export const isHidden = (w: World, p: Pudge) => w.t < p.hiddenUntil

export function rand(w: World) {
  w.seed = (Math.imul(w.seed, 1664525) + 1013904223) >>> 0
  return w.seed / 4294967296
}

export const byId = (w: World, id: number) => w.pudges[id]

export const hookRange = (p: Pudge) =>
  C.HOOK_RANGE_BASE + C.HOOK_RANGE_STEP * p.up.range
export const hookSpeed = (p: Pudge) =>
  C.HOOK_SPEED_BASE + C.HOOK_SPEED_STEP * p.up.speed
export const hookRadius = (p: Pudge) =>
  C.HOOK_RADIUS_BASE + C.HOOK_RADIUS_STEP * p.up.radius

export function spawnPoint(team: Team, slot: number, perTeam: number) {
  const spread = 190
  return {
    x: team === 0 ? C.SPAWN_X : C.WORLD_W - C.SPAWN_X,
    y: C.WORLD_H / 2 + (slot - (perTeam - 1) / 2) * spread,
  }
}

const botName = (id: number) => `Bot ${id + 1}`

/**
 * Every slot starts as a bot; humans take one over with claimSlot. Local play
 * and the server both work that way, so seating is one code path.
 */
export function claimSlot(
  w: World,
  team: Team,
  name: string,
  portrait = C.PORTRAITS[0],
): Pudge | null {
  const free = w.pudges.find((p) => p.team === team && p.isBot)
  if (!free) return null
  free.isBot = false
  free.name = name
  free.portrait = portrait
  // The seat may have been benched, so a human taking it over always comes
  // back alive at their spawn.
  respawn(w, free)
  applyBots(w, team)
  return free
}

export function releaseSlot(w: World, id: number) {
  const p = w.pudges[id]
  p.isBot = true
  p.name = botName(id)
  p.portrait = C.PORTRAITS[0]
  applyBots(w, p.team)
}

/**
 * A benched pudge is off the board: not drawn, not hookable, never respawning.
 * Far-future respawn rather than Infinity, which JSON turns into null.
 */
const BENCHED_UNTIL = 1e9

function bench(w: World, p: Pudge) {
  p.alive = false
  p.respawnAt = BENCHED_UNTIL
  p.hookedBy = null
  for (const h of w.hooks) {
    if (h.ownerId === p.id) releaseHook(w, h)
    if (h.grabbedId === p.id) h.grabbedId = null
  }
}

const isBenched = (p: Pudge) => !p.alive && p.respawnAt >= BENCHED_UNTIL

/** Seat or bench this team's bots to match its count, in slot order. */
function applyBots(w: World, team: Team) {
  let seated = 0
  for (const p of w.pudges) {
    if (p.team !== team || !p.isBot) continue
    if (seated < w.botCount[team]) {
      seated++
      // Only a benched bot is revived - one that just died keeps its timer.
      if (isBenched(p)) respawn(w, p)
    } else {
      bench(w, p)
    }
  }
}

/** How many bots fill this team's empty seats. Takes effect mid-match. */
export function setBotCount(w: World, team: Team, count: number) {
  const perTeam = w.pudges.length / 2
  w.botCount[team] = Math.max(0, Math.min(perTeam, Math.trunc(count)))
  applyBots(w, team)
}

export function createWorld(cfg: MatchConfig): World {
  const w: World = {
    t: 0,
    botCount: [0, 0],
    seed: cfg.seed >>> 0,
    killsToWin: cfg.killsToWin,
    pudges: [],
    hooks: [],
    score: [0, 0],
    winner: null,
    events: [],
  }
  for (const team of [0, 1] as Array<Team>) {
    for (let slot = 0; slot < cfg.perTeam; slot++) {
      const id = w.pudges.length
      const at = spawnPoint(team, slot, cfg.perTeam)
      w.pudges.push({
        id,
        slot,
        team,
        name: botName(id),
        isBot: true,
        portrait: C.PORTRAITS[0],
        x: at.x,
        y: at.y,
        vx: 0,
        vy: 0,
        alive: true,
        respawnAt: 0,
        cooldownUntil: 0,
        level: 1,
        points: 0,
        up: { range: 0, speed: 0, radius: 0 },
        kills: 0,
        deaths: 0,
        hookedBy: null,
        hiddenUntil: 0,
        hideReadyAt: 0,
        bot: { dirX: 0, dirY: 1, until: 0, nextFireAt: 0 },
      })
    }
  }
  return w
}

/** Push a circle of radius r out of the walls and the river. */
export function resolveBody(p: { x: number; y: number }, r: number) {
  p.x = Math.min(C.WORLD_W - r, Math.max(r, p.x))
  p.y = Math.min(C.WORLD_H - r, Math.max(r, p.y))
  if (p.x > C.RIVER_L - r && p.x < C.RIVER_R + r) {
    p.x = p.x < C.WORLD_W / 2 ? C.RIVER_L - r : C.RIVER_R + r
  }
}

/**
 * Pudges are solid to each other: step out of anyone you would overlap.
 * Single pass, so a body wedged between two others can end up a little inside
 * one of them - fine at these speeds; iterate if bodies ever pile up.
 */
function separate(w: World, p: Pudge) {
  const min = C.PUDGE_RADIUS * 2
  for (const o of w.pudges) {
    if (o.id === p.id || !o.alive) continue
    const dx = p.x - o.x
    const dy = p.y - o.y
    const d = Math.hypot(dx, dy)
    if (d >= min) continue
    if (d < 1e-6) {
      p.x += min
      continue
    }
    p.x = o.x + (dx / d) * min
    p.y = o.y + (dy / d) * min
  }
  resolveBody(p, C.PUDGE_RADIUS)
}

function respawn(w: World, p: Pudge) {
  const at = spawnPoint(p.team, p.slot, w.pudges.length / 2)
  p.x = at.x
  p.y = at.y
  p.vx = 0
  p.vy = 0
  p.alive = true
  p.hookedBy = null
  p.hiddenUntil = 0
  p.cooldownUntil = w.t + 0.5
}

function releaseHook(w: World, h: Hook) {
  if (h.grabbedId !== null) {
    const g = byId(w, h.grabbedId)
    if (g.hookedBy === h.ownerId) g.hookedBy = null
    if (g.alive) resolveBody(g, C.PUDGE_RADIUS)
    h.grabbedId = null
  }
  h.done = true
}

function kill(w: World, victim: Pudge, killer: Pudge) {
  victim.alive = false
  victim.deaths++
  victim.respawnAt = w.t + C.RESPAWN_SEC
  victim.hookedBy = null
  for (const h of w.hooks) {
    // Release, not just discard: a hook owned by the dying pudge may be
    // dragging someone, and dropping it silently would leave that target
    // stranded with hookedBy set - frozen in place, still able to fire.
    if (h.ownerId === victim.id) releaseHook(w, h)
    // The hook holding the victim keeps its grip: the corpse rides the chain
    // all the way home. It just cannot be killed a second time on the way.
  }
  if (killer.id !== victim.id) {
    killer.kills++
    killer.level++
    killer.points++
    w.score[killer.team]++
    if (w.score[killer.team] >= w.killsToWin) w.winner = killer.team
  }
  w.events.push({ type: 'kill', killer: killer.id, victim: victim.id })
}

function castHook(w: World, p: Pudge, aimX: number, aimY: number) {
  let dx = aimX - p.x
  let dy = aimY - p.y
  const d = Math.hypot(dx, dy)
  if (d < 1e-6) return
  dx /= d
  dy /= d
  p.cooldownUntil = w.t + C.HOOK_COOLDOWN
  w.hooks.push({
    ownerId: p.id,
    x: p.x + dx * C.PUDGE_RADIUS,
    y: p.y + dy * C.PUDGE_RADIUS,
    dx,
    dy,
    speed: hookSpeed(p),
    radius: hookRadius(p),
    range: hookRange(p),
    traveled: 0,
    state: 'flying',
    grabbedId: null,
    done: false,
  })
  w.events.push({ type: 'fire', x: p.x, y: p.y, team: p.team })
}

/** Walls stop the hook dead - nothing bounces. */
function clampHook(h: Hook) {
  const x = Math.min(C.WORLD_W, Math.max(0, h.x))
  const y = Math.min(C.WORLD_H, Math.max(0, h.y))
  if (x !== h.x || y !== h.y) {
    h.x = x
    h.y = y
    h.state = 'retracting'
  }
}

/** Returns true if the hook connected with something and stopped flying. */
function tryGrab(w: World, h: Hook) {
  const owner = byId(w, h.ownerId)
  for (const p of w.pudges) {
    if (!p.alive || p.id === h.ownerId || isHidden(w, p)) continue
    const reach = h.radius + C.PUDGE_RADIUS
    if (Math.hypot(p.x - h.x, p.y - h.y) > reach) continue

    // Already on someone else's chain - one hook per body.
    if (p.hookedBy !== null) continue

    h.state = 'dragging'
    h.grabbedId = p.id
    p.hookedBy = owner.id
    // Getting hooked kills your own hook - and frees whoever it was dragging,
    // otherwise they stay stranded with hookedBy set on a dead chain.
    for (const o of w.hooks) {
      if (!o.done && o.ownerId === p.id) releaseHook(w, o)
    }
    // A hooked enemy dies on contact. The corpse still rides the chain home,
    // and its owner stays rooted until the hook gets back.
    if (p.team !== owner.team) kill(w, p, owner)
    return true
  }
  return false
}

function updateHook(w: World, h: Hook, dt: number) {
  const owner = byId(w, h.ownerId)
  if (!owner.alive) {
    releaseHook(w, h)
    return
  }

  if (h.state === 'flying') {
    const move = h.speed * dt
    h.x += h.dx * move
    h.y += h.dy * move
    h.traveled += move
    clampHook(h)
    const connected = tryGrab(w, h)
    if (!connected && h.traveled >= h.range) {
      h.state = 'retracting'
    }
    return
  }

  const dx = owner.x - h.x
  const dy = owner.y - h.y
  const d = Math.hypot(dx, dy)
  const move = h.speed * C.HOOK_RETRACT_MULT * dt
  if (d <= move + C.PUDGE_RADIUS) {
    releaseHook(w, h)
    return
  }
  h.x += (dx / d) * move
  h.y += (dy / d) * move
  if (h.state === 'dragging' && h.grabbedId !== null) {
    const g = byId(w, h.grabbedId)
    g.x = h.x
    g.y = h.y
    g.vx = 0
    g.vy = 0
  }
}

function updatePudge(w: World, p: Pudge, input: Input, dt: number) {
  if (!p.alive) {
    if (w.t >= p.respawnAt) respawn(w, p)
    return
  }

  if (input.upgrade >= 0 && input.upgrade < UPGRADES.length && p.points > 0) {
    const key = UPGRADES[input.upgrade]
    if (p.up[key] < C.MAX_RANK) {
      p.up[key]++
      p.points--
    }
  }

  // Hiding costs you the second it lasts: you cannot walk or cast while under
  // it, so it buys a dodge, not a free reposition.
  if (input.hide && w.t >= p.hideReadyAt) {
    p.hiddenUntil = w.t + C.HIDE_SEC
    p.hideReadyAt = w.t + C.HIDE_COOLDOWN
  }
  const hidden = isHidden(w, p)

  // Fire before moving, so the cast roots you on the very tick you press it.
  let hasHook = w.hooks.some((h) => !h.done && h.ownerId === p.id)
  if (input.fire && !hasHook && !hidden && w.t >= p.cooldownUntil) {
    castHook(w, p, input.aimX, input.aimY)
    hasHook = true
  }

  // Casting roots you: no walking while your own hook is out, no walking while
  // someone else's hook has hold of you, and no walking while hidden.
  if (p.hookedBy === null && !hasHook && !hidden) {
    let mx = input.moveX
    let my = input.moveY
    const m = Math.hypot(mx, my)
    if (m > 1) {
      mx /= m
      my /= m
    }
    const px = p.x
    const py = p.y
    p.x += mx * C.MOVE_SPEED * dt
    p.y += my * C.MOVE_SPEED * dt
    resolveBody(p, C.PUDGE_RADIUS)
    separate(w, p)
    p.vx = (p.x - px) / dt
    p.vy = (p.y - py) / dt
  } else {
    p.vx = 0
    p.vy = 0
  }
}

export function step(w: World, inputs: Map<number, Input>, dt: number) {
  w.events.length = 0
  if (w.winner !== null) return
  w.t += dt

  for (const p of w.pudges) {
    updatePudge(w, p, inputs.get(p.id) ?? idleInput(), dt)
  }
  for (const h of w.hooks) {
    if (!h.done) updateHook(w, h, dt)
  }
  if (w.hooks.some((h) => h.done)) {
    w.hooks = w.hooks.filter((h) => !h.done)
  }
}
