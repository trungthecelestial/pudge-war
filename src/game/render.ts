// Canvas 2D renderer. Reads the world, writes pixels, owns no game state.

import * as C from './constants.ts'
import { UPGRADES, byId, hookRange, isHidden } from './sim.ts'
import type { Hook, Pudge, World } from './sim.ts'

export type View = {
  scale: number
  ox: number
  oy: number
  w: number
  h: number
}
export type FeedLine = { text: string; color: string; until: number }

const TEAM_COLOR = ['#56a8ff', '#ff6b5a']
const TEAM_DARK = ['#12243a', '#3a1815']
/** Veil over everything outside vision. The arena stays faintly readable. */
const FOG = 'rgba(4,6,10,0.88)'

/** Letterbox the arena into the canvas and return the world->screen transform. */
export function fitView(cw: number, ch: number): View {
  const scale = Math.min(cw / C.WORLD_W, ch / C.WORLD_H)
  return {
    scale,
    ox: (cw - C.WORLD_W * scale) / 2,
    oy: (ch - C.WORLD_H * scale) / 2,
    w: cw,
    h: ch,
  }
}

export const toWorld = (v: View, sx: number, sy: number) => ({
  x: (sx - v.ox) / v.scale,
  y: (sy - v.oy) / v.scale,
})

/** Short edge of the view: every touch size is a fraction of this. */
export const touchUnit = (v: View) => Math.min(v.w, v.h)

/**
 * Who lights the map for you: yourself and every living teammate, each seeing
 * as far as their own hook reaches. You stay in the list while dead so the
 * respawn countdown does not sit on a black screen.
 */
export function visionCircles(w: World, meId: number) {
  const me = byId(w, meId)
  const seen = []
  for (const p of w.pudges) {
    if (p.team !== me.team) continue
    if (!p.alive && p.id !== meId) continue
    seen.push({ x: p.x, y: p.y, r: hookRange(p) })
  }
  return seen
}

export function draw(
  ctx: CanvasRenderingContext2D,
  w: World,
  meId: number,
  v: View,
  feed: Array<FeedLine>,
  aim: { x: number; y: number },
  touch = false,
) {
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.fillStyle = '#05080c'
  ctx.fillRect(0, 0, v.w, v.h)

  ctx.setTransform(v.scale, 0, 0, v.scale, v.ox, v.oy)

  const me = byId(w, meId)

  // Fog of war. The arena is drawn dim everywhere, then drawn again at full
  // brightness inside the vision circles - bodies and hooks only ever exist in
  // that second pass, so anything unseen is not on screen at all.
  //
  // Rendering, not filtering: the server still ships the whole world, so a
  // patched client can see through the fog. Cull server-side if that matters.
  drawArena(ctx)
  ctx.fillStyle = FOG
  ctx.fillRect(0, 0, C.WORLD_W, C.WORLD_H)

  ctx.save()
  ctx.beginPath()
  for (const c of visionCircles(w, meId)) {
    // Each circle is its own subpath: without the moveTo, arc() joins it to
    // the previous one with a straight line and the union goes wrong.
    ctx.moveTo(c.x + c.r, c.y)
    ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2)
  }
  ctx.clip()
  drawArena(ctx)
  if (me.alive) drawRangeRing(ctx, me)
  for (const h of w.hooks) drawHook(ctx, w, h)
  for (const p of w.pudges) drawPudge(ctx, w, p, p.id === meId)
  ctx.restore()

  ctx.setTransform(1, 0, 0, 1, 0, 0)
  drawHud(ctx, w, me, v, feed)
  if (touch) drawTouchHud(ctx, w, me, v)
  else if (me.alive) drawCursor(ctx, v, aim)
}

function drawArena(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = TEAM_DARK[0]
  ctx.fillRect(0, 0, C.RIVER_L, C.WORLD_H)
  ctx.fillStyle = TEAM_DARK[1]
  ctx.fillRect(C.RIVER_R, 0, C.WORLD_W - C.RIVER_R, C.WORLD_H)

  ctx.fillStyle = '#0a2f3d'
  ctx.fillRect(C.RIVER_L, 0, C.RIVER_R - C.RIVER_L, C.WORLD_H)
  ctx.strokeStyle = '#1d6b82'
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.moveTo(C.RIVER_L, 0)
  ctx.lineTo(C.RIVER_L, C.WORLD_H)
  ctx.moveTo(C.RIVER_R, 0)
  ctx.lineTo(C.RIVER_R, C.WORLD_H)
  ctx.stroke()

  ctx.strokeStyle = '#243040'
  ctx.lineWidth = 8
  ctx.strokeRect(0, 0, C.WORLD_W, C.WORLD_H)
}

function drawRangeRing(ctx: CanvasRenderingContext2D, me: Pudge) {
  ctx.beginPath()
  ctx.arc(me.x, me.y, hookRange(me), 0, Math.PI * 2)
  ctx.strokeStyle = 'rgba(120,180,255,0.10)'
  ctx.lineWidth = 3
  ctx.stroke()
}

function drawHook(ctx: CanvasRenderingContext2D, w: World, h: Hook) {
  const owner = byId(w, h.ownerId)
  ctx.strokeStyle = h.state === 'dragging' ? '#ffd166' : '#c9cdd4'
  ctx.lineWidth = 7
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(owner.x, owner.y)
  ctx.lineTo(h.x, h.y)
  ctx.stroke()

  // The head is a marker, not the grab circle: a maxed radius drawn to scale
  // is a ball the size of a pudge.
  ctx.beginPath()
  ctx.arc(
    h.x,
    h.y,
    Math.min(h.radius * 0.5, C.PUDGE_RADIUS * 0.45),
    0,
    Math.PI * 2,
  )
  ctx.fillStyle = TEAM_COLOR[owner.team]
  ctx.fill()
}

function drawPudge(
  ctx: CanvasRenderingContext2D,
  w: World,
  p: Pudge,
  isMe: boolean,
) {
  if (!p.alive) {
    // A corpse still on the chain keeps a faded body, so you can watch it ride
    // in instead of a lone respawn number drifting across the map.
    if (w.hooks.some((h) => h.grabbedId === p.id)) {
      ctx.globalAlpha = 0.45
      ctx.beginPath()
      ctx.arc(p.x, p.y, C.PUDGE_RADIUS, 0, Math.PI * 2)
      ctx.fillStyle = TEAM_COLOR[p.team]
      ctx.fill()
      ctx.globalAlpha = 1
    }
    // No clock on the body: the HUD already counts your respawn down.
    return
  }

  // Hiding is drawn, not filtered: the world still ships every pudge, so a
  // patched client could see through it. Filter server-side if that matters.
  if (isHidden(w, p)) {
    if (!isMe) return
    ctx.globalAlpha = 0.3
  }

  ctx.beginPath()
  ctx.arc(p.x, p.y, C.PUDGE_RADIUS, 0, Math.PI * 2)
  ctx.fillStyle = TEAM_COLOR[p.team]
  ctx.fill()
  if (isMe) {
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 5
    ctx.stroke()
  }
  if (p.hookedBy !== null) {
    ctx.beginPath()
    ctx.arc(p.x, p.y, C.PUDGE_RADIUS + 10, 0, Math.PI * 2)
    ctx.strokeStyle = '#ffd166'
    ctx.lineWidth = 5
    ctx.stroke()
  }

  ctx.textAlign = 'center'
  ctx.font = `${Math.round(C.PUDGE_RADIUS * 1.15)}px system-ui, sans-serif`
  ctx.fillText(p.portrait, p.x, p.y + C.PUDGE_RADIUS * 0.42)

  ctx.fillStyle = 'rgba(255,255,255,0.8)'
  ctx.font = '22px system-ui, sans-serif'
  ctx.fillText(`${p.name} · ${p.level}`, p.x, p.y - C.PUDGE_RADIUS - 16)
  ctx.globalAlpha = 1
}

function drawCursor(
  ctx: CanvasRenderingContext2D,
  v: View,
  aim: { x: number; y: number },
) {
  ctx.strokeStyle = 'rgba(255,255,255,0.5)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(aim.x * v.scale + v.ox, aim.y * v.scale + v.oy, 10, 0, Math.PI * 2)
  ctx.stroke()
}

function drawTouchHud(
  ctx: CanvasRenderingContext2D,
  w: World,
  me: Pudge,
  v: View,
) {
  // Sits with the touch instructions in the top left, under the two DOM lines,
  // rather than floating on its own in the middle of the arena.
  const unit = touchUnit(v)
  const hideLeft = Math.max(0, me.hideReadyAt - w.t)
  ctx.textAlign = 'left'
  ctx.fillStyle = hideLeft > 0 ? '#8b95a5' : '#6ee36e'
  ctx.font = `${Math.round(unit * 0.04)}px system-ui, sans-serif`
  ctx.fillText(
    hideLeft > 0 ? `hide ready in ${hideLeft.toFixed(1)}s` : 'hide ready',
    unit * 0.04,
    unit * 0.17,
  )
}

function drawHud(
  ctx: CanvasRenderingContext2D,
  w: World,
  me: Pudge,
  v: View,
  feed: Array<FeedLine>,
) {
  ctx.textAlign = 'center'
  ctx.font = 'bold 34px system-ui, sans-serif'
  ctx.fillStyle = TEAM_COLOR[0]
  ctx.fillText(`${w.score[0]}`, v.w / 2 - 52, 46)
  ctx.fillStyle = '#7c8798'
  ctx.fillText('—', v.w / 2, 46)
  ctx.fillStyle = TEAM_COLOR[1]
  ctx.fillText(`${w.score[1]}`, v.w / 2 + 52, 46)
  ctx.font = '14px system-ui, sans-serif'
  ctx.fillStyle = '#7c8798'
  ctx.fillText(`first to ${w.killsToWin}`, v.w / 2, 66)

  // Upgrade panel.
  ctx.textAlign = 'left'
  ctx.font = '16px system-ui, sans-serif'
  UPGRADES.forEach((u, i) => {
    const y = v.h - 132 + i * 22
    const maxed = me.up[u] >= C.MAX_RANK
    ctx.fillStyle = me.points > 0 && !maxed ? '#ffd166' : '#8b95a5'
    ctx.fillText(`[${i + 1}] ${u} ${me.up[u]}/${C.MAX_RANK}`, 18, y)
  })
  ctx.fillStyle = me.points > 0 ? '#ffd166' : '#8b95a5'
  ctx.fillText(`points: ${me.points}`, 18, v.h - 42)

  // Cooldown bar.
  const left = Math.max(0, me.cooldownUntil - w.t)
  const frac = 1 - left / C.HOOK_COOLDOWN
  const bw = 260
  const bx = v.w / 2 - bw / 2
  const by = v.h - 40
  ctx.fillStyle = 'rgba(255,255,255,0.12)'
  ctx.fillRect(bx, by, bw, 12)
  ctx.fillStyle = frac >= 1 ? '#6ee36e' : '#ffd166'
  ctx.fillRect(bx, by, bw * Math.min(1, frac), 12)
  ctx.textAlign = 'center'
  ctx.fillStyle = '#8b95a5'
  ctx.font = '13px system-ui, sans-serif'
  ctx.fillText(
    frac >= 1 ? 'HOOK READY — click / space' : `${left.toFixed(1)}s`,
    v.w / 2,
    by - 8,
  )

  const hideLeft = Math.max(0, me.hideReadyAt - w.t)
  ctx.fillStyle = hideLeft > 0 ? '#8b95a5' : '#6ee36e'
  ctx.fillText(
    hideLeft > 0 ? `hide ${hideLeft.toFixed(1)}s` : 'HIDE READY — right click',
    v.w / 2,
    by + 26,
  )

  // Back to the left panel's alignment and size: the cooldown bar above left
  // the context centered at 13px, which clipped these lines off the left edge.
  const mine = me.team
  ctx.textAlign = 'left'
  ctx.font = '16px system-ui, sans-serif'
  ctx.fillStyle = '#8b95a5'
  const ours = `[B] your bots ${w.botCount[mine]}`
  ctx.fillText(ours, 18, v.h - 20)
  ctx.fillText(
    `[N] enemy bots ${w.botCount[mine === 0 ? 1 : 0]}`,
    18 + ctx.measureText(ours).width + 20,
    v.h - 20,
  )

  // Kill feed.
  ctx.textAlign = 'right'
  ctx.font = '15px system-ui, sans-serif'
  feed.forEach((line, i) => {
    ctx.fillStyle = line.color
    ctx.fillText(line.text, v.w - 18, 30 + i * 22)
  })

  if (!me.alive) {
    ctx.textAlign = 'center'
    ctx.fillStyle = '#e6ebf2'
    ctx.font = 'bold 30px system-ui, sans-serif'
    ctx.fillText(
      `respawning in ${Math.max(0, Math.ceil(me.respawnAt - w.t))}`,
      v.w / 2,
      v.h / 2,
    )
  }

  if (w.winner !== null) {
    ctx.fillStyle = 'rgba(0,0,0,0.65)'
    ctx.fillRect(0, 0, v.w, v.h)
    ctx.textAlign = 'center'
    ctx.fillStyle = TEAM_COLOR[w.winner]
    ctx.font = 'bold 56px system-ui, sans-serif'
    ctx.fillText(
      w.winner === me.team ? 'VICTORY' : 'DEFEAT',
      v.w / 2,
      v.h / 2 - 10,
    )
    ctx.fillStyle = '#e6ebf2'
    ctx.font = '20px system-ui, sans-serif'
    ctx.fillText('press R to play again', v.w / 2, v.h / 2 + 32)
  }
}
