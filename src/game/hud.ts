// Canvas 2D overlay above the 3D scene: nameplates, score, cooldowns, kill feed.
// Also home to what both layers share, and free of three.js so it runs headless.

import * as C from './constants.ts'
import { UPGRADES, byId, hookRange, isHidden } from './sim.ts'
import type { Pudge, World } from './sim.ts'

export type View = {
  w: number
  h: number
  /** Canvas pixel to the arena point under it. */
  toWorld: (sx: number, sy: number) => { x: number; y: number }
  /** Arena point to canvas pixel, at hook height unless told otherwise. */
  toScreen: (x: number, y: number, height?: number) => { x: number; y: number }
}
export type FeedLine = { text: string; color: string; until: number }

export const TEAM_COLOR = ['#56a8ff', '#ff6b5a']
/** How far off the ground a pudge's name floats, clear of his head. */
const NAMEPLATE_Y = 145
const ABILITY_W = 104
const ABILITY_H = 30

/** Short edge of the view: every touch size is a fraction of this. */
export const touchUnit = (v: View) => Math.min(v.w, v.h)

/**
 * Who lights the map for you: yourself and every living teammate, each seeing
 * as far as their own hook reaches. You stay in the list while dead so the
 * respawn countdown does not sit on a black screen.
 */
export function visionCircles(w: World, meId: number) {
  const me = byId(w, meId)
  const seen: Array<{ x: number; y: number; r: number }> = []
  for (const p of w.pudges) {
    if (p.team !== me.team) continue
    if (!p.alive && p.id !== meId) continue
    const circle = { x: p.x, y: p.y, r: hookRange(p) }
    // Your own comes first: the scene draws its range ring from that slot.
    if (p.id === meId) seen.unshift(circle)
    else seen.push(circle)
  }
  return seen
}

/** True if a circle of radius r at (x, y) touches any of the lit circles. */
export const inVision = (
  circles: ReturnType<typeof visionCircles>,
  x: number,
  y: number,
  r: number,
) => circles.some((c) => Math.hypot(x - c.x, y - c.y) < c.r + r)

export function drawHud(
  ctx: CanvasRenderingContext2D,
  w: World,
  meId: number,
  v: View,
  feed: Array<FeedLine>,
  aim: { x: number; y: number },
  touch = false,
) {
  const me = byId(w, meId)
  ctx.clearRect(0, 0, v.w, v.h)
  // The text floats over a lit scene now, so it carries its own contrast.
  ctx.shadowColor = 'rgba(0,0,0,0.9)'
  ctx.shadowBlur = 5

  const seen = visionCircles(w, meId)
  for (const p of w.pudges) {
    if (!p.alive || !inVision(seen, p.x, p.y, 0)) continue
    if (isHidden(w, p) && p.id !== meId) continue
    drawNameplate(ctx, w, p, v)
  }
  drawPanels(ctx, w, me, v, feed, touch)
  if (!touch && me.alive) drawCursor(ctx, v, aim)
}

function drawNameplate(
  ctx: CanvasRenderingContext2D,
  w: World,
  p: Pudge,
  v: View,
) {
  const at = v.toScreen(p.x, p.y, NAMEPLATE_Y)
  // Shrinks with distance like the body under it, down to a readable floor.
  const perUnit = (v.toScreen(p.x + 100, p.y, NAMEPLATE_Y).x - at.x) / 100
  const size = Math.max(11, 24 * perUnit)
  ctx.globalAlpha = isHidden(w, p) ? 0.4 : 1
  ctx.textAlign = 'center'
  ctx.fillStyle = '#ffffff'
  ctx.font = `600 ${size.toFixed(1)}px system-ui, sans-serif`
  ctx.fillText(`${p.name} · ${p.level}`, at.x, at.y)
  ctx.font = `${(size * 1.7).toFixed(1)}px system-ui, sans-serif`
  ctx.fillText(p.portrait, at.x, at.y - size * 1.2)
  ctx.globalAlpha = 1
}

function drawCursor(
  ctx: CanvasRenderingContext2D,
  v: View,
  aim: { x: number; y: number },
) {
  const at = v.toScreen(aim.x, aim.y)
  ctx.strokeStyle = 'rgba(255,255,255,0.85)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(at.x, at.y, 10, 0, Math.PI * 2)
  ctx.stroke()
}

/** A labelled pill that fills up as its cooldown runs out. */
function drawAbility(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  left: number,
  total: number,
) {
  const ready = left <= 0
  const done = Math.min(1, Math.max(0, 1 - left / total))
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(x, y, ABILITY_W, ABILITY_H, 8)
  ctx.clip()
  ctx.fillStyle = 'rgba(5,8,12,0.7)'
  ctx.fillRect(x, y, ABILITY_W, ABILITY_H)
  ctx.fillStyle = ready ? 'rgba(74,190,96,0.75)' : 'rgba(255,255,255,0.2)'
  ctx.fillRect(x, y, ABILITY_W * done, ABILITY_H)
  ctx.restore()
  ctx.textAlign = 'center'
  ctx.font = '600 14px system-ui, sans-serif'
  ctx.fillStyle = ready ? '#ffffff' : '#b4bdca'
  ctx.fillText(
    ready ? label : `${label} ${left.toFixed(1)}`,
    x + ABILITY_W / 2,
    y + 20,
  )
}

function drawPanels(
  ctx: CanvasRenderingContext2D,
  w: World,
  me: Pudge,
  v: View,
  feed: Array<FeedLine>,
  touch: boolean,
) {
  // Laid out in CSS pixels, so the text is the same size on a dense phone screen as on a desktop monitor.
  const k = ctx.canvas.width / (ctx.canvas.clientWidth || ctx.canvas.width)
  const width = v.w / k
  const height = v.h / k
  const mid = width / 2
  ctx.save()
  ctx.scale(k, k)

  ctx.fillStyle = 'rgba(5,8,12,0.7)'
  ctx.beginPath()
  ctx.roundRect(mid - 72, 10, 144, 40, 10)
  ctx.fill()
  ctx.textAlign = 'center'
  ctx.font = 'bold 24px system-ui, sans-serif'
  ctx.fillStyle = TEAM_COLOR[0]
  ctx.fillText(`${w.score[0]}`, mid - 46, 39)
  ctx.fillStyle = TEAM_COLOR[1]
  ctx.fillText(`${w.score[1]}`, mid + 46, 39)
  ctx.font = '12px system-ui, sans-serif'
  ctx.fillStyle = '#b4bdca'
  ctx.fillText(`to ${w.killsToWin}`, mid, 35)

  // Bots live in the menu, so an empty far bank has to say how to fill it.
  const foes = w.pudges.filter((p) => p.team !== me.team)
  if (w.botCount[1 - me.team] === 0 && foes.every((p) => p.isBot)) {
    ctx.font = '14px system-ui, sans-serif'
    ctx.fillStyle = '#e6ebf2'
    ctx.fillText(
      touch
        ? 'No enemies - add bots from the menu'
        : 'No enemies - press N to add bots',
      mid,
      72,
    )
  }

  const y = height - ABILITY_H - 14
  drawAbility(
    ctx,
    mid - ABILITY_W - 4,
    y,
    'Hook',
    me.cooldownUntil - w.t,
    C.HOOK_COOLDOWN,
  )
  drawAbility(ctx, mid + 4, y, 'Hide', me.hideReadyAt - w.t, C.HIDE_COOLDOWN)

  // Ranks only matter while there is a point to spend. Touch spends them with the buttons in play.tsx instead.
  if (me.points > 0 && !touch) {
    ctx.textAlign = 'left'
    ctx.font = '600 14px system-ui, sans-serif'
    ctx.fillStyle = '#ffd166'
    ctx.fillText(
      `${me.points} upgrade${me.points === 1 ? '' : 's'} to spend`,
      18,
      height - 86,
    )
    ctx.font = '14px system-ui, sans-serif'
    UPGRADES.forEach((u, i) => {
      ctx.fillStyle = me.up[u] >= C.MAX_RANK ? '#8b95a5' : '#ffffff'
      ctx.fillText(
        `${i + 1}  ${u} ${me.up[u]}/${C.MAX_RANK}`,
        18,
        height - 64 + i * 21,
      )
    })
  }

  ctx.textAlign = 'right'
  ctx.font = '13px system-ui, sans-serif'
  feed.slice(0, 4).forEach((line, i) => {
    ctx.fillStyle = line.color
    ctx.fillText(line.text, width - 16, 28 + i * 20)
  })

  ctx.textAlign = 'center'
  if (!me.alive && w.winner === null) {
    ctx.fillStyle = '#e6ebf2'
    ctx.font = 'bold 26px system-ui, sans-serif'
    ctx.fillText(
      `respawning in ${Math.max(0, Math.ceil(me.respawnAt - w.t))}`,
      mid,
      height / 2,
    )
  }

  if (w.winner !== null) {
    ctx.fillStyle = 'rgba(0,0,0,0.65)'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = TEAM_COLOR[w.winner]
    ctx.font = 'bold 56px system-ui, sans-serif'
    ctx.fillText(
      w.winner === me.team ? 'VICTORY' : 'DEFEAT',
      mid,
      height / 2 - 10,
    )
  }
  ctx.restore()
}
