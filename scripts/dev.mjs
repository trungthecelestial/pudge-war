// Dev runner: Vite for the UI plus the standalone room server, so editing
// frontend code cannot restart live rooms. Vite proxies /_ws to it.
//
// Both children inherit stdio and die together: whichever exits first takes
// the other down, so Ctrl-C never leaves a room server holding a port.

import { spawn } from 'node:child_process'

const PORT = process.env.PORT ?? '3000'
const WS_PORT = process.env.WS_PORT ?? '3001'

const run = (args, env) =>
  spawn(process.execPath, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  })

const children = [
  run(['node_modules/vite/bin/vite.js', 'dev', '--port', PORT]),
  run(['--experimental-strip-types', 'server/index.ts'], { PORT: WS_PORT }),
]

let stopping = false
const stop = (code) => {
  if (stopping) return
  stopping = true
  for (const child of children) child.kill()
  process.exit(code)
}

for (const child of children) child.on('exit', (code) => stop(code ?? 0))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0))
