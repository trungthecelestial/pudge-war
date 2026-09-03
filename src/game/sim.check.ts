// Runnable self-check for the simulation: `npm run check:sim`.
// Deliberately assert-only - no test framework, no fixtures.

import assert from 'node:assert/strict'
import * as C from './constants.ts'
import { botInput } from './bot.ts'
import {
  claimSlot,
  createWorld,
  hookRange,
  idleInput,
  setBotCount,
  step,
} from './sim.ts'
import { visionCircles } from './render.ts'
import { MAIN_ROOM } from './protocol.ts'
import { RoomCore } from '../../server/room-core.ts'
import type { Input, MatchConfig, World } from './sim.ts'

const noInputs = new Map<number, Input>()

const match = (perTeam: number, seed = 1): MatchConfig => ({
  perTeam,
  killsToWin: C.KILLS_TO_WIN,
  seed,
})

/** Advance `seconds` of sim time with the given per-pudge inputs. */
function run(w: World, seconds: number, inputs = noInputs) {
  for (let i = 0; i < Math.round(seconds / C.TICK); i++) step(w, inputs, C.TICK)
}

function fire(x: number, y: number): Input {
  return { ...idleInput(), aimX: x, aimY: y, fire: true }
}

// --- the river is impassable on foot -------------------------------------
{
  const w = createWorld(match(1))
  const me = w.pudges[0]
  const walkRight = new Map([[0, { ...idleInput(), moveX: 1 }]])
  run(w, 20, walkRight)
  assert.ok(
    me.x <= C.RIVER_L - C.PUDGE_RADIUS + 1e-6,
    `walked into the river: x=${me.x}`,
  )
}

// --- pudges are solid, you cannot walk through a body --------------------
{
  const w = createWorld(match(2))
  const me = w.pudges[0]
  const mate = w.pudges[1]
  me.x = 400
  me.y = 700
  mate.x = 700
  mate.y = 700

  run(w, 2, new Map([[0, { ...idleInput(), moveX: 1 }]]))
  const gap = Math.hypot(me.x - mate.x, me.y - mate.y)
  assert.ok(
    gap >= C.PUDGE_RADIUS * 2 - 1e-6,
    `walked into another pudge: gap=${gap}`,
  )
}

// --- hooks stop at the walls, they never bounce ---------------------------
{
  const w = createWorld(match(1))
  const me = w.pudges[0]
  me.y = 200
  me.x = 200
  run(w, C.TICK, new Map([[0, fire(-1000, -1000)]]))
  const h = w.hooks[0]
  assert.equal(w.hooks.length, 1, 'hook was not cast')
  assert.ok(h.dx < 0 && h.dy < 0, 'hook should start travelling up and left')
  run(w, 0.35)
  assert.equal(h.state, 'retracting', 'hook did not stop at the wall')
  assert.ok(h.x >= 0 && h.y >= 0, `hook left the arena: ${h.x},${h.y}`)
  assert.ok(h.dy < 0, 'hook reflected off the wall')
}

// --- getting hooked kills your own hook and frees your victim -------------
{
  const w = createWorld(match(2))
  const me = w.pudges[0]
  const mate = w.pudges[1]
  const foe = w.pudges[2]
  // I drag my ally while an enemy hooks me from across the river.
  me.x = C.RIVER_L - C.PUDGE_RADIUS
  me.y = 200
  mate.x = C.RIVER_L - C.PUDGE_RADIUS
  mate.y = 1000
  foe.x = C.RIVER_R + C.PUDGE_RADIUS
  foe.y = 200

  run(w, C.TICK, new Map([[0, fire(mate.x, mate.y)]]))
  run(w, 0.5)
  assert.equal(mate.hookedBy, me.id, 'ally was not grabbed')

  run(w, C.TICK, new Map([[2, fire(me.x, me.y)]]))
  run(w, 0.2)
  assert.equal(me.alive, false, 'enemy hook never grabbed me')
  assert.equal(mate.hookedBy, null, 'my victim stayed hooked to a dead chain')
  assert.ok(
    w.hooks.every((h) => h.ownerId !== me.id),
    'my hook was left in the world after being disabled',
  )
}

// --- hiding makes you unhookable, then wears off -------------------------
{
  const w = createWorld(match(1))
  const me = w.pudges[0]
  const foe = w.pudges[1]
  me.x = C.RIVER_L - C.PUDGE_RADIUS
  me.y = C.WORLD_H / 2
  foe.x = C.RIVER_R + C.PUDGE_RADIUS
  foe.y = C.WORLD_H / 2

  run(w, C.TICK, new Map([[0, { ...idleInput(), hide: true }]]))
  assert.ok(me.hiddenUntil > w.t, 'hide never started')
  assert.ok(
    Math.abs(me.hideReadyAt - w.t - C.HIDE_COOLDOWN) < C.TICK,
    'hide cooldown is not twice the hook cooldown',
  )

  // Hiding roots you and locks the hook out for its duration.
  const at = { x: me.x, y: me.y }
  run(w, 0.5, new Map([[0, { ...idleInput(), moveY: 1, fire: true }]]))
  assert.deepEqual({ x: me.x, y: me.y }, at, 'moved while hidden')
  assert.equal(w.hooks.length, 0, 'cast a hook while hidden')

  // A hook straight through a hidden pudge must miss.
  run(w, C.TICK, new Map([[1, fire(me.x, me.y)]]))
  run(w, 0.5)
  assert.equal(me.alive, true, 'a hidden pudge got hooked')
  assert.equal(me.hookedBy, null, 'a hidden pudge got grabbed')

  // Hide lasts a second, and cannot be re-cast until the cooldown is up.
  run(w, 0.6, new Map([[0, { ...idleInput(), hide: true }]]))
  assert.ok(w.t >= me.hiddenUntil, 'hide outlasted its duration')
  run(w, 1) // let the missed hook come home before firing the next one
  foe.cooldownUntil = 0
  run(w, C.TICK, new Map([[1, fire(me.x, me.y)]]))
  run(w, 0.5)
  assert.equal(me.alive, false, 'a visible pudge survived the hook')
}

// --- casting roots you until the hook comes home ---------------------------
{
  const w = createWorld(match(1))
  const me = w.pudges[0]
  me.y = 200
  const at = { x: me.x, y: me.y }
  const fireAndRun = new Map([[0, { ...fire(me.x, C.WORLD_H), moveY: -1 }]])

  run(w, 0.3, fireAndRun)
  assert.equal(w.hooks.length, 1, 'hook was not cast')
  assert.deepEqual({ x: me.x, y: me.y }, at, 'moved while the hook was out')
  assert.equal(me.vy, 0, 'rooted pudge reports a velocity')

  // Hook home, root gone.
  run(w, 3, new Map([[0, { ...idleInput(), moveY: -1 }]]))
  assert.equal(w.hooks.length, 0, 'hook never came home')
  assert.ok(me.y < at.y, 'still rooted after the hook returned')
}

// --- a hooked enemy dies on contact, rides the chain home, then respawns --
{
  const w = createWorld(match(1))
  const me = w.pudges[0]
  const foe = w.pudges[1]
  const spawn = { x: foe.x, y: foe.y }
  // Hook from deep on my own side, so the drag home is long enough to watch.
  me.x = 400
  me.y = C.WORLD_H / 2
  foe.x = C.RIVER_R + C.PUDGE_RADIUS
  foe.y = C.WORLD_H / 2

  run(w, C.TICK, new Map([[0, fire(foe.x, foe.y)]]))
  run(w, 0.6)
  assert.equal(foe.alive, false, 'hooked enemy survived the grab')
  assert.equal(me.kills, 1, 'kill not credited')
  assert.equal(me.points, 1, 'no ability point granted')
  assert.equal(w.score[0], 1, 'team score not incremented')

  // The corpse keeps riding the chain, and its owner stays rooted meanwhile.
  const chain = w.hooks.find((h) => h.ownerId === me.id)
  assert.ok(chain, 'hook vanished with the kill')
  assert.equal(chain.grabbedId, foe.id, 'corpse was dropped on the spot')
  const at = { x: me.x, y: me.y }
  run(w, 0.1, new Map([[0, { ...idleInput(), moveX: -1 }]]))
  assert.deepEqual({ x: me.x, y: me.y }, at, 'moved while the hook was out')
  assert.deepEqual(
    { x: foe.x, y: foe.y },
    { x: chain.x, y: chain.y },
    'corpse stopped following the hook',
  )

  run(w, 1)
  assert.equal(w.hooks.length, 0, 'hook never came home')
  assert.equal(w.score[0], 1, 'the same kill scored twice')

  run(w, C.RESPAWN_SEC + 0.2)
  assert.equal(foe.alive, true, 'never respawned')
  assert.deepEqual(
    { x: foe.x, y: foe.y },
    spawn,
    'respawned away from the spawn point',
  )
}

// --- allies are dragged, not killed --------------------------------------
{
  const w = createWorld(match(2))
  const me = w.pudges[0]
  const mate = w.pudges[1]
  me.x = C.RIVER_L - C.PUDGE_RADIUS
  me.y = 200
  mate.x = C.RIVER_L - C.PUDGE_RADIUS
  mate.y = 1000

  run(w, C.TICK, new Map([[0, fire(mate.x, mate.y)]]))
  run(w, 0.5)
  assert.equal(mate.alive, true, 'hooking an ally must not kill them')
  assert.equal(mate.hookedBy, me.id, 'ally was not grabbed')
  assert.equal(w.score[0], 0, 'hooking an ally scored a point')

  run(w, 1)
  assert.equal(mate.hookedBy, null, 'ally never released')
  assert.equal(w.hooks.length, 0, 'hook never retracted')
}

// --- a dragger dying mid-drag drops the corpse where it is ---------------
{
  const w = createWorld(match(1))
  const me = w.pudges[0]
  const foe = w.pudges[1]
  me.x = C.RIVER_L - C.PUDGE_RADIUS
  me.y = C.WORLD_H / 2
  foe.x = C.RIVER_R + C.PUDGE_RADIUS
  foe.y = C.WORLD_H / 2

  run(w, C.TICK, new Map([[0, fire(foe.x, foe.y)]]))
  run(w, 0.2)
  assert.equal(foe.alive, false, 'hooked enemy survived the grab')

  const at = { x: foe.x, y: foe.y }
  me.alive = false
  me.respawnAt = w.t + C.RESPAWN_SEC
  run(w, 0.2)
  assert.equal(w.hooks.length, 0, 'a dead pudge left its hook behind')
  assert.ok(
    Math.hypot(foe.x - at.x, foe.y - at.y) < C.PUDGE_RADIUS * 2,
    'dropped corpse teleported',
  )
}

// --- a dragger dying mid-drag must free its victim ------------------------
{
  const w = createWorld(match(2))
  const me = w.pudges[0]
  const mate = w.pudges[1]
  const foe = w.pudges[2]
  // Long vertical drag, with the enemy parked right across the river from me
  // so their hook lands well before the drag finishes.
  me.x = C.RIVER_L - C.PUDGE_RADIUS
  me.y = 100
  mate.x = C.RIVER_L - C.PUDGE_RADIUS
  mate.y = 1300
  foe.x = C.RIVER_R + C.PUDGE_RADIUS
  foe.y = 100

  run(w, C.TICK, new Map([[0, fire(mate.x, mate.y)]]))
  run(w, 0.67)
  assert.equal(mate.hookedBy, me.id, 'ally was not grabbed')

  // Fly across the river, then reel me all the way in - that is what kills.
  run(w, C.TICK, new Map([[2, fire(me.x, me.y)]]))
  run(w, 0.5)
  assert.equal(me.alive, false, 'the dragger did not die')
  assert.equal(mate.hookedBy, null, 'victim left attached to a dead dragger')

  // And they can move again.
  const before = mate.y
  run(w, 0.5, new Map([[1, { ...idleInput(), moveY: 1 }]]))
  assert.ok(mate.y > before, 'freed victim still cannot move')
}

// --- a second hook cannot grab a body already on a chain -----------------
{
  const w = createWorld(match(3))
  const first = w.pudges[0]
  const target = w.pudges[1]
  const second = w.pudges[2]
  // Two allies fire at the same body from opposite sides; the nearer chain
  // wins and the other must fly straight past.
  target.x = 700
  target.y = 700
  first.x = 700
  first.y = 400
  second.x = 700
  second.y = 1020

  run(
    w,
    C.TICK,
    new Map([
      [0, fire(target.x, target.y)],
      [2, fire(target.x, target.y)],
    ]),
  )
  run(w, 0.15)
  assert.equal(target.hookedBy, first.id, 'nearer hook did not grab first')
  const late = w.hooks.find((h) => h.ownerId === second.id)
  assert.ok(late, 'the second hook vanished')
  assert.equal(late.grabbedId, null, 'a body was grabbed by two hooks at once')
}

// --- bots can be benched and brought back --------------------------------
{
  const w = createWorld(match(2))
  // Worlds start with no bots seated, so ask for a full house first.
  setBotCount(w, 0, 2)
  setBotCount(w, 1, 2)
  const me = claimSlot(w, 0, 'me')
  assert.ok(me, 'no seat to claim')
  const bot = w.pudges[2]
  me.x = C.RIVER_L - C.PUDGE_RADIUS
  me.y = C.WORLD_H / 2
  bot.x = C.RIVER_R + C.PUDGE_RADIUS
  bot.y = C.WORLD_H / 2

  setBotCount(w, 1, 0)
  assert.equal(bot.alive, false, 'a benched bot is still on the board')
  assert.equal(me.alive, true, 'benching took a human off the board')
  assert.equal(w.pudges[1].alive, true, 'benching hit the other team')

  // A hook through a benched seat must find nothing.
  run(w, C.TICK, new Map([[me.id, fire(bot.x, bot.y)]]))
  run(w, 0.4)
  assert.equal(w.score[0], 0, 'scored on a benched bot')
  assert.equal(bot.hookedBy, null, 'a benched bot got grabbed')

  setBotCount(w, 1, 1)
  assert.equal(bot.alive, true, 'the first bot never came back')
  assert.equal(w.pudges[3].alive, false, 'a second bot came back uninvited')
  run(w, 3)
  assert.ok(w.t < 1e9, 'sanity: the clock never reaches the bench marker')
}

// --- upgrades cost points and cap out ------------------------------------
{
  const w = createWorld(match(1))
  const me = w.pudges[0]
  me.points = 3
  step(w, new Map([[0, { ...idleInput(), upgrade: 0 }]]), C.TICK)
  assert.equal(me.up.range, 1, 'upgrade not applied')
  assert.equal(me.points, 2, 'upgrade did not cost a point')

  me.points = 1
  me.up.speed = C.MAX_RANK
  step(w, new Map([[0, { ...idleInput(), upgrade: 1 }]]), C.TICK)
  assert.equal(me.up.speed, C.MAX_RANK, 'upgrade exceeded max rank')
  assert.equal(me.points, 1, 'point spent on a maxed upgrade')
}

// --- a bot-vs-bot match actually finishes ---------------------------------
// Guards pacing: if hooks stop connecting the game stalemates at 0-0 and
// nobody notices until they watch a match.
{
  const w = createWorld(match(3, 7))
  const limit = 8 * 60
  for (let i = 0; i < Math.round(limit / C.TICK) && w.winner === null; i++) {
    const inputs = new Map<number, Input>()
    for (const p of w.pudges) inputs.set(p.id, botInput(w, p))
    step(w, inputs, C.TICK)
  }
  assert.notEqual(
    w.winner,
    null,
    `no winner after ${limit}s of bot play, score ${w.score.join('-')}`,
  )
  console.log(
    `  bot match ended ${w.score.join('-')} at ${w.t.toFixed(0)}s of sim time`,
  )
}

// --- the room clock tracks real time, not the host timer's cadence -------
// A drifting clock is invisible in single player and brutal online: the client
// predicts at full speed, so a slow server world drags it back every stride.
{
  const room = new RoomCore(MAIN_ROOM, C.KILLS_TO_WIN)
  const member = room.join({ send: () => {} }, 'me', C.PORTRAITS[0])
  assert.ok(member, 'no seat in a fresh room')
  member.input = { ...idleInput(), moveY: 1 }
  const startY = room.world.pudges[member.pudgeId].y

  // A 1000/60ms interval fires every ~24ms on a Windows host, so the tick
  // count alone cannot carry the clock. The first call only sets the epoch.
  let now = 0
  room.tick(now)
  for (let i = 0; i < 42; i++) {
    now += 24
    room.tick(now)
  }

  const real = now / 1000
  assert.ok(
    Math.abs(room.world.t - real) <= C.TICK,
    `sim clock drifted: ${room.world.t.toFixed(3)}s of world in ${real.toFixed(3)}s real`,
  )
  const moved = room.world.pudges[member.pudgeId].y - startY
  assert.ok(
    Math.abs(moved - C.MOVE_SPEED * real) <= C.MOVE_SPEED * C.TICK,
    `walked ${moved.toFixed(1)} units in ${real.toFixed(3)}s, expected ${(C.MOVE_SPEED * real).toFixed(1)}`,
  )
}

// --- fog of war only opens up for your own side --------------------------
{
  const w = createWorld(match(2))
  setBotCount(w, 0, 2)
  setBotCount(w, 1, 2)
  const me = w.pudges[0]
  const mate = w.pudges[1]
  const enemy = w.pudges[2]

  const seen = visionCircles(w, me.id)
  assert.equal(seen.length, 2, 'vision is not exactly my side')
  assert.ok(
    seen.every((c) => c.r === hookRange(me)),
    'a vision circle is not one hook range wide',
  )
  assert.ok(
    !seen.some((c) => c.x === enemy.x && c.y === enemy.y),
    'an enemy lights the map for me',
  )

  // A dead teammate stops lighting the map; a dead me still sees my own patch,
  // so the respawn countdown never sits on a black screen.
  mate.alive = false
  assert.equal(visionCircles(w, me.id).length, 1, 'a corpse still gives vision')
  me.alive = false
  assert.equal(visionCircles(w, me.id).length, 1, 'dead means blind')

  // Ranging up widens what you see.
  me.alive = true
  me.up.range = C.MAX_RANK
  assert.ok(
    visionCircles(w, me.id)[0].r > hookRange(mate),
    'range upgrades did not widen vision',
  )
}

console.log('sim self-check passed')
