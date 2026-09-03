import { defineConfig } from 'vite'
import { devtools } from '@tanstack/devtools-vite'

import { tanstackStart } from '@tanstack/react-start/plugin/vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

// `vite build --mode cloudflare` targets Workers. There the worker entry
// (worker/index.ts) owns /_ws and routes it to a per-room Durable Object, so
// Nitro's own WebSocket layer stays off: its cloudflare_durable preset would
// funnel every socket into one global object instead.
//
// `vite dev` keeps it off too, for a different reason: rooms live in the
// standalone server (`server/index.ts`, started alongside by scripts/dev.mjs)
// so a frontend reload cannot kill a game in progress. /_ws is proxied there.
// Only the Node build serves rooms in-process, via server/routes/_ws.ts.
const config = defineConfig(({ command, mode }) => {
  const cloudflare = mode === 'cloudflare'
  const dev = command === 'serve'
  const wsPort = Number(process.env.WS_PORT ?? 3001)
  return {
    resolve: { tsconfigPaths: true },
    server: dev
      ? {
          proxy: {
            '/_ws': { target: `ws://localhost:${wsPort}`, ws: true },
          },
        }
      : undefined,
    plugins: [
      devtools(),
      nitro({
        // serverDir turns on scanning of server/routes; websocket enables the
        // crossws runtime the Node room route needs.
        serverDir: 'server',
        features: { websocket: !cloudflare && !dev },
        preset: cloudflare ? 'cloudflare_module' : undefined,
        rollupConfig: { external: [/^@sentry\//] },
      }),
      tailwindcss(),
      tanstackStart(),
      viteReact(),
    ],
  }
})

export default config
