import { Fragment, useEffect, useRef, useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { lockOrientation } from '#/game/client.ts'
import { sanitizeName, sanitizePortrait } from '#/game/protocol.ts'
import { UPGRADES } from '#/game/sim.ts'

type PlaySearch = { name: string; portrait: string }

/**
 * Rooms are served by the app itself at /_ws, so the socket rides the same
 * origin and the same TLS. VITE_WS_URL points at the standalone dev server
 * (or a separate room host) when that is wanted instead.
 */
const wsUrl = () => {
  const override = import.meta.env.VITE_WS_URL
  if (override) return override
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
  return `${scheme}://${window.location.host}/_ws`
}

export const Route = createFileRoute('/play')({
  // Search params come from the URL, so nothing here is trusted.
  validateSearch: (search: Record<string, unknown>): PlaySearch => ({
    name: sanitizeName(search.name),
    portrait: sanitizePortrait(search.portrait),
  }),
  component: Play,
})

const KEYS = [
  ['WASD', 'move'],
  ['Click / Space', 'hook'],
  ['Right click', 'hide'],
  ['1 2 3', 'spend upgrades'],
  ['B / N', 'our / enemy bots'],
]

const MENU_ACTIONS = [
  { code: 'KeyB', label: 'Our bots +' },
  { code: 'KeyN', label: 'Enemy bots +' },
]

/** On-screen controls speak keyboard, so the game has one input source. */
const pressKey = (code: string) => {
  window.dispatchEvent(new KeyboardEvent('keydown', { code }))
  window.dispatchEvent(new KeyboardEvent('keyup', { code }))
}

function Play() {
  const { name, portrait } = Route.useSearch()
  const stageRef = useRef<HTMLDivElement>(null)
  const hudRef = useRef<HTMLCanvasElement>(null)
  const [status, setStatus] = useState('')
  const [points, setPoints] = useState(0)
  const [over, setOver] = useState(false)

  useEffect(() => {
    const stage = stageRef.current
    const hud = hudRef.current
    if (!stage || !hud) return
    // The lobby's own tap is what buys the fullscreen the lock needs, so this
    // is the retry for anyone who opened /play by URL - it just fails quietly
    // when there is no gesture left to spend.
    lockOrientation('landscape')
    let gone = false
    let unmount: (() => void) | undefined
    setStatus('loading…')
    setPoints(0)
    setOver(false)
    // Loaded on demand so the 3D engine never runs during server rendering and the lobby does not wait for it.
    import('#/game/net.ts')
      .then(({ mountNetGame }) => {
        if (gone) return
        unmount = mountNetGame(stage, hud, {
          url: wsUrl(),
          name,
          portrait,
          onStatus: setStatus,
          onPoints: setPoints,
          onOver: setOver,
        })
      })
      .catch((err: unknown) => {
        console.error(err)
        if (!gone) setStatus('could not start the 3D view - is WebGL enabled?')
      })
    return () => {
      gone = true
      unmount?.()
    }
  }, [name, portrait])

  return (
    <div className="play-landscape fixed inset-0 bg-[#05080c]">
      <div ref={stageRef} className="absolute inset-0" />
      <canvas
        ref={hudRef}
        className="absolute inset-0 h-full w-full cursor-crosshair touch-none select-none"
      />
      {/* Preventing mousedown keeps focus off the menu, so space still throws a hook after a click here. */}
      <details
        onMouseDown={(e) => e.preventDefault()}
        className="absolute top-2.5 left-3 text-sm text-slate-200 select-none"
      >
        <summary className="w-fit cursor-pointer list-none rounded-lg bg-[#05080c]/70 px-3 py-2.5 leading-5 hover:bg-[#05080c]/90 [&::-webkit-details-marker]:hidden">
          Menu
        </summary>
        <div className="mt-2 w-60 rounded-lg bg-[#05080c]/90 p-3">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs pointer-coarse:hidden">
            {KEYS.map(([key, does]) => (
              <Fragment key={key}>
                <dt className="text-slate-400">{key}</dt>
                <dd>{does}</dd>
              </Fragment>
            ))}
          </dl>
          <p className="hidden text-xs leading-5 pointer-coarse:block">
            Drag on the left to move, tap on the right to hook, double tap to
            hide.
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
            {MENU_ACTIONS.map(({ code, label }) => (
              <button
                key={code}
                type="button"
                onClick={() => pressKey(code)}
                className="rounded-md bg-white/10 px-2 py-2.5 hover:bg-white/20"
              >
                {label}
              </button>
            ))}
            <Link
              to="/"
              className="col-span-2 rounded-md bg-white/10 px-2 py-2.5 text-center hover:bg-white/20"
            >
              Leave
            </Link>
          </div>
        </div>
      </details>
      {/* Real buttons, not canvas hit-testing: a tap on a DOM element lands whatever the device pixel ratio does. */}
      {points > 0 && (
        <div className="absolute right-3 bottom-3 hidden flex-col gap-2 pointer-coarse:flex">
          {UPGRADES.map((label, i) => (
            <button
              key={label}
              type="button"
              onPointerDown={(e) => {
                e.preventDefault()
                pressKey(`Digit${i + 1}`)
              }}
              className="min-w-20 touch-none rounded-lg bg-[#05080c]/70 px-3 py-2.5 text-sm font-semibold text-amber-300 select-none active:bg-amber-300/25"
            >
              + {label}
            </button>
          ))}
        </div>
      )}
      {over && (
        <button
          type="button"
          onClick={() => pressKey('KeyR')}
          className="absolute top-1/2 left-1/2 mt-5 -translate-x-1/2 rounded-lg bg-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-900 hover:bg-white"
        >
          Play again <span className="pointer-coarse:hidden">(R)</span>
        </button>
      )}
      {status && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="rounded-md bg-black/70 px-4 py-2 text-sm text-slate-200">
            {status}
          </span>
        </div>
      )}
    </div>
  )
}
