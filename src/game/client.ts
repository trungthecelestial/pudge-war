// Browser plumbing shared by local and online play: canvas sizing and the
// keyboard/mouse input source. Neither knows who owns the simulation.

import * as C from './constants.ts'
import { touchUnit } from './hud.ts'
import { idleInput } from './sim.ts'
import type { FeedLine, View } from './hud.ts'
import type { Input } from './sim.ts'

export type Viewport = {
  view: () => View
  sync: () => void
  dispose: () => void
}

/** Keeps the canvas at native resolution; fit resizes whatever draws with it. */
export function attachViewport(
  canvas: HTMLCanvasElement,
  fit: (w: number, h: number) => View,
): Viewport {
  const measure = () => {
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr))
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr))
    return fit(canvas.width, canvas.height)
  }
  let current = measure()
  const resize = () => {
    current = measure()
  }

  // The canvas can be resized by layout alone, which fires no window event.
  const sync = () => {
    const dpr = window.devicePixelRatio || 1
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr))
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr))
    if (canvas.width !== w || canvas.height !== h) resize()
  }

  window.addEventListener('resize', resize)
  return {
    view: () => current,
    sync,
    dispose: () => window.removeEventListener('resize', resize),
  }
}

/**
 * Point a phone the way the screen wants to be held. Best effort by design:
 * Android only grants the lock while fullscreen, and iOS Safari has no lock
 * API at all, so every step can fail and the fallback is letting the device
 * decide. Call it from a user gesture the first time - the fullscreen request
 * the lock depends on is refused without one.
 */
export function lockOrientation(want: OrientationLockType) {
  if (!window.matchMedia('(pointer: coarse)').matches) return
  // One chain so a missing API throwing synchronously lands in the same catch
  // as a refused request.
  void Promise.resolve()
    .then(() =>
      document.fullscreenElement
        ? null
        : document.documentElement.requestFullscreen(),
    )
    .then(() => screen.orientation.lock(want))
    .catch(() => undefined)
}

/** Thumb-stick travel, as a fraction of view height, dead zone to full tilt. */
const STICK_DEAD = 0.02
const STICK_FULL = 0.16
/** Two taps closer than this in time and space hide instead of hooking twice. */
const DOUBLE_TAP_MS = 320
const DOUBLE_TAP_DIST = 0.15

export type InputSource = {
  aim: { x: number; y: number }
  /** Current move vector, side effect free - the predictor reads it per frame. */
  move: () => { x: number; y: number }
  /** True on touch-first devices, so the canvas draws thumb controls. */
  touch: boolean
  /** Current input; the queued upgrade key is consumed by this call. */
  read: () => Input
  /** True once per press of R. */
  takeRestart: () => boolean
  /** Which side's bot count the last B or N press asked to cycle. */
  takeBotCycle: () => 'own' | 'enemy' | null
  dispose: () => void
}

export function attachInput(
  canvas: HTMLCanvasElement,
  getView: () => View,
): InputSource {
  const keys = new Set<string>()
  const aim = { x: C.WORLD_W / 2, y: C.WORLD_H / 2 }
  let firing = false
  let hiding = false
  let queuedUpgrade = -1
  let restart = false
  let botCycle: 'own' | 'enemy' | null = null
  const touch =
    typeof window !== 'undefined' &&
    window.matchMedia('(pointer: coarse)').matches

  // Touch play: one thumb drags a virtual stick on the left, the other taps
  // the right to aim and hook. Both can be down at once, so pointers are
  // tracked by id.
  let stickId: number | null = null
  let aimId: number | null = null
  const stickFrom = { x: 0, y: 0 }
  const stick = { x: 0, y: 0 }
  let lastTapAt = 0
  const lastTap = { x: 0, y: 0 }

  const screenAt = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    const sx = e.clientX - r.left
    const sy = e.clientY - r.top
    // The play view is turned a quarter turn on an upright phone (see
    // .play-landscape in styles.css), which leaves the box on screen portrait
    // while the backing store stays landscape. That mismatch is the tell, so
    // there is no copy of the media query to keep in step here. Turn the point
    // back through the same quarter before it means anything in canvas space.
    const turned = r.width > r.height !== canvas.width > canvas.height
    if (turned) return { x: sy * dpr, y: (r.width - sx) * dpr }
    return { x: sx * dpr, y: sy * dpr }
  }

  const pointAt = (e: PointerEvent) => {
    const s = screenAt(e)
    const p = getView().toWorld(s.x, s.y)
    aim.x = p.x
    aim.y = p.y
  }

  const dragStick = (e: PointerEvent) => {
    const s = screenAt(e)
    const unit = touchUnit(getView())
    const dead = unit * STICK_DEAD
    const full = unit * STICK_FULL
    let dx = s.x - stickFrom.x
    let dy = s.y - stickFrom.y
    const d = Math.hypot(dx, dy)
    if (d <= dead) {
      stick.x = 0
      stick.y = 0
      return
    }
    const scale = Math.min(1, (d - dead) / (full - dead)) / d
    dx *= scale
    dy *= scale
    stick.x = dx
    stick.y = dy
  }

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerId === stickId) dragStick(e)
    else if (!touch || e.pointerId === aimId) pointAt(e)
  }
  const onPointerDown = (e: PointerEvent) => {
    if (!touch) {
      pointAt(e)
      if (e.button === 2) hiding = true
      else firing = true
      return
    }
    const view = getView()
    const s = screenAt(e)
    // Double tap anywhere hides. The second tap still aims, but the hook is on
    // cooldown from the first, so nothing is lost by letting it through.
    const now = performance.now()
    if (
      now - lastTapAt < DOUBLE_TAP_MS &&
      Math.hypot(s.x - lastTap.x, s.y - lastTap.y) <
        touchUnit(view) * DOUBLE_TAP_DIST
    ) {
      hiding = true
      lastTapAt = 0
    } else {
      lastTapAt = now
      lastTap.x = s.x
      lastTap.y = s.y
    }

    if (s.x < view.w / 2) {
      stickId = e.pointerId
      stickFrom.x = s.x
      stickFrom.y = s.y
      stick.x = 0
      stick.y = 0
      return
    }
    aimId = e.pointerId
    pointAt(e)
    firing = true
  }
  const onContextMenu = (e: Event) => e.preventDefault()
  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerId === stickId) {
      stickId = null
      stick.x = 0
      stick.y = 0
    }
    if (!touch || e.pointerId === aimId) {
      aimId = null
      firing = false
    }
  }
  const onKeyDown = (e: KeyboardEvent) => {
    keys.add(e.code)
    if (e.code >= 'Digit1' && e.code <= 'Digit3') {
      queuedUpgrade = Number(e.code.slice(5)) - 1
    }
    if (e.code === 'KeyR') restart = true
    if (e.code === 'KeyB') botCycle = 'own'
    if (e.code === 'KeyN') botCycle = 'enemy'
    if (e.code === 'Space') e.preventDefault()
  }
  const onKeyUp = (e: KeyboardEvent) => keys.delete(e.code)
  const onBlur = () => {
    keys.clear()
    firing = false
    stickId = null
    aimId = null
    stick.x = 0
    stick.y = 0
  }

  const held = (...codes: Array<string>) => codes.some((c) => keys.has(c))

  const moveVector = () => {
    let x =
      (held('KeyD', 'ArrowRight') ? 1 : 0) -
      (held('KeyA', 'ArrowLeft') ? 1 : 0) +
      stick.x
    let y =
      (held('KeyS', 'ArrowDown') ? 1 : 0) -
      (held('KeyW', 'ArrowUp') ? 1 : 0) +
      stick.y
    const m = Math.hypot(x, y)
    if (m > 1) {
      x /= m
      y /= m
    }
    return { x, y }
  }

  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('contextmenu', onContextMenu)

  return {
    aim,
    touch,
    move: moveVector,
    read: () => {
      const input = idleInput()
      const m = moveVector()
      input.moveX = m.x
      input.moveY = m.y
      input.aimX = aim.x
      input.aimY = aim.y
      input.fire = firing || keys.has('Space')
      input.hide = hiding
      hiding = false
      input.upgrade = queuedUpgrade
      queuedUpgrade = -1
      return input
    },
    takeRestart: () => {
      const was = restart
      restart = false
      return was
    },
    takeBotCycle: () => {
      const was = botCycle
      botCycle = null
      return was
    },
    dispose: () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('contextmenu', onContextMenu)
    },
  }
}

/** Turn kill events into kill-feed lines, newest first, capped and expiring. */
export function pushKills(
  feed: Array<FeedLine>,
  w: { t: number; pudges: Array<{ name: string }>; events: Array<unknown> },
): Array<FeedLine> {
  for (const ev of w.events as Array<{
    type: string
    killer: number
    victim: number
  }>) {
    if (ev.type !== 'kill') continue
    feed.unshift({
      text: `${w.pudges[ev.killer].name} hooked ${w.pudges[ev.victim].name}`,
      color: '#c9cdd4',
      until: w.t + 5,
    })
  }
  return feed.filter((l) => l.until > w.t).slice(0, 6)
}
