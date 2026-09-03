import { useEffect, useRef, useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { lockOrientation } from '#/game/client.ts'
import { mountNetGame } from '#/game/net.ts'
import { sanitizeName, sanitizePortrait } from '#/game/protocol.ts'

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

function Play() {
  const { name, portrait } = Route.useSearch()
  const ref = useRef<HTMLCanvasElement>(null)
  const [status, setStatus] = useState('')

  useEffect(() => {
    if (!ref.current) return
    // The lobby's own tap is what buys the fullscreen the lock needs, so this
    // is the retry for anyone who opened /play by URL - it just fails quietly
    // when there is no gesture left to spend.
    lockOrientation('landscape')
    return mountNetGame(ref.current, {
      url: wsUrl(),
      name,
      portrait,
      onStatus: setStatus,
    })
  }, [name, portrait])

  return (
    <div className="play-landscape fixed inset-0 bg-[#05080c]">
      <canvas ref={ref} className="h-full w-full touch-none select-none" />
      <div className="pointer-events-none absolute top-3 left-4 max-w-[55vw] text-xs text-slate-500">
        <span className="hidden sm:inline">
          WASD move · mouse aim · click or space to hook · right click to hide ·
          1-3 spend points · B/N bots per team
        </span>
        <span className="sm:hidden">
          drag left to move · tap right to hook · double tap to hide · buttons
          spend points and add bots
        </span>
      </div>
      {/* Real buttons, not canvas hit-testing: a tap on a DOM element lands
          whatever the device pixel ratio does. Keys 1-3 do the same on a
          keyboard, so the input source only needs the key event. */}
      <div className="absolute right-3 bottom-3 flex flex-col gap-2 sm:hidden">
        {[
          { code: 'KeyB', label: 'our bots' },
          { code: 'KeyN', label: 'their bots' },
        ].map(({ code, label }) => (
          <button
            key={code}
            type="button"
            onPointerDown={(e) => {
              e.preventDefault()
              window.dispatchEvent(new KeyboardEvent('keydown', { code }))
            }}
            className="min-w-28 touch-none rounded-md border border-slate-600 bg-black/60 px-4 py-3 text-sm font-semibold text-slate-300 select-none active:bg-white/15"
          >
            {label}
          </button>
        ))}
        {['range', 'speed', 'radius'].map((label, i) => (
          <button
            key={label}
            type="button"
            onPointerDown={(e) => {
              e.preventDefault()
              window.dispatchEvent(
                new KeyboardEvent('keydown', { code: `Digit${i + 1}` }),
              )
            }}
            className="min-w-28 touch-none rounded-md border border-amber-300/40 bg-black/60 px-4 py-3 text-sm font-semibold text-amber-300 select-none active:bg-amber-300/25"
          >
            {i + 1} {label}
          </button>
        ))}
      </div>
      {/* Top left: the canvas owns the top right (kill feed) and the bottom. */}
      <div className="absolute top-8 left-4 flex items-center gap-4 text-xs">
        <span className="text-slate-500">arena</span>
        <Link to="/" className="text-slate-500 hover:text-slate-300">
          leave
        </Link>
      </div>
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
