import { useEffect, useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import * as C from '#/game/constants.ts'
import { MAX_NAME } from '#/game/protocol.ts'

const NAME_KEY = 'pudge-war:name'
const PORTRAIT_KEY = 'pudge-war:portrait'

export const Route = createFileRoute('/')({ component: Lobby })

function Lobby() {
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [portrait, setPortrait] = useState(C.PORTRAITS[0])

  // localStorage is client-only, so read it after hydration.
  useEffect(() => {
    try {
      setName(localStorage.getItem(NAME_KEY) ?? '')
      const saved = localStorage.getItem(PORTRAIT_KEY)
      if (saved && C.PORTRAITS.includes(saved)) setPortrait(saved)
    } catch {
      // Private mode or blocked storage: fall back to the defaults.
    }
  }, [])

  const go = () => {
    const clean = name.trim().slice(0, MAX_NAME) || 'Player'
    try {
      localStorage.setItem(NAME_KEY, clean)
      localStorage.setItem(PORTRAIT_KEY, portrait)
    } catch {
      // Not being able to remember these is not worth blocking on.
    }
    void navigate({
      to: '/play',
      search: { name: clean, portrait },
    })
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#05080c] px-6 py-12 text-slate-200">
      <div className="w-full max-w-md">
        <h1 className="text-3xl font-bold tracking-tight">Pudge War</h1>
        <p className="mt-1 text-sm text-slate-500">
          Two spells. One river. One hook, one kill.
        </p>

        <div className="mt-8 space-y-7 rounded-xl border border-slate-800 bg-[#0b1119] p-6">
          <label className="block">
            <span className="text-xs tracking-wide text-slate-400 uppercase">
              Name
            </span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={MAX_NAME}
              placeholder="Player"
              className="mt-2 w-full rounded-md border border-slate-700 bg-[#05080c] px-3 py-2 text-sm outline-none focus:border-slate-500"
            />
          </label>

          <div>
            <span className="text-xs tracking-wide text-slate-400 uppercase">
              Portrait
            </span>
            <div className="mt-2 grid grid-cols-4 gap-2">
              {C.PORTRAITS.map((face) => (
                <button
                  key={face}
                  type="button"
                  onClick={() => setPortrait(face)}
                  className={`rounded-md border py-2 text-2xl ${
                    portrait === face
                      ? 'border-slate-300 bg-white/10'
                      : 'border-slate-700 hover:border-slate-500'
                  }`}
                >
                  {face}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={go}
            className="w-full rounded-md bg-slate-200 py-2.5 text-sm font-semibold text-slate-900 hover:bg-white"
          >
            Enter the arena
          </button>
        </div>

        <p className="mt-4 text-xs text-slate-600">
          One arena, {C.PER_TEAM}v{C.PER_TEAM}. Teams are picked for you to keep
          the sides even. Empty seats stay empty until someone adds bots with B
          or N.
        </p>
      </div>
    </div>
  )
}
