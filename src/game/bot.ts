// Bot input. Produces the same Input shape a human produces, so the sim never
// knows the difference.

import * as C from './constants.ts'
import { UPGRADES, hookRange, hookSpeed, idleInput, rand } from './sim.ts'
import type { Input, Pudge, World } from './sim.ts'

/** Aim error in radians at rank 0, shrinking as the bot levels its hook. */
const AIM_ERROR = 0.13
/** Bots hold their strafe direction this long, in seconds. */
const STRAFE_MIN = 0.45
const STRAFE_MAX = 1.3
/** How far from the river a bot likes to sit. */
const STANDOFF = 420

export function botInput(w: World, p: Pudge): Input {
  const input = idleInput()
  if (!p.alive) return input

  // Spend points round-robin so bots scale with their kills.
  if (p.points > 0) input.upgrade = (p.kills + p.deaths) % UPGRADES.length

  const target = pickTarget(w, p)

  if (w.t >= p.bot.until) {
    p.bot.until = w.t + STRAFE_MIN + rand(w) * (STRAFE_MAX - STRAFE_MIN)
    p.bot.dirY = rand(w) < 0.5 ? -1 : 1
    p.bot.dirX = rand(w) * 0.6 - 0.3
  }

  // Drift back toward the preferred standoff distance from the river.
  const wantX = p.team === 0 ? C.RIVER_L - STANDOFF : C.RIVER_R + STANDOFF
  const pull = Math.max(-1, Math.min(1, (wantX - p.x) / 300))
  input.moveX = Math.max(-1, Math.min(1, p.bot.dirX + pull))
  input.moveY = p.bot.dirY

  if (!target) return input

  const speed = hookSpeed(p)
  const aim = lead(p, target, speed)

  // Rotate the shot by a random error that shrinks as the hook gets faster.
  const err = AIM_ERROR * (1 - 0.5 * (p.up.speed / C.MAX_RANK))
  const a = Math.atan2(aim.y - p.y, aim.x - p.x) + (rand(w) - 0.5) * 2 * err
  const dist = Math.hypot(aim.x - p.x, aim.y - p.y)
  input.aimX = p.x + Math.cos(a) * dist
  input.aimY = p.y + Math.sin(a) * dist

  const inRange = dist < hookRange(p) * 0.92
  if (inRange && w.t >= p.bot.nextFireAt && w.t >= p.cooldownUntil) {
    input.fire = true
    // Small reaction delay so a whole bot team does not fire on the same tick.
    p.bot.nextFireAt = w.t + C.HOOK_COOLDOWN + rand(w) * 0.6
  }
  return input
}

function pickTarget(w: World, p: Pudge): Pudge | null {
  let best: Pudge | null = null
  let bestScore = Infinity
  for (const e of w.pudges) {
    if (!e.alive || e.team === p.team) continue
    let score = Math.hypot(e.x - p.x, e.y - p.y)
    // Someone already hooked cannot be grabbed again - shoot at them last.
    if (e.hookedBy !== null) score *= 4
    if (score < bestScore) {
      bestScore = score
      best = e
    }
  }
  return best
}

function lead(p: Pudge, t: Pudge, speed: number) {
  let x = t.x
  let y = t.y
  for (let i = 0; i < 3; i++) {
    const flight = Math.hypot(x - p.x, y - p.y) / speed
    x = t.x + t.vx * flight
    y = t.y + t.vy * flight
  }
  return { x, y }
}
