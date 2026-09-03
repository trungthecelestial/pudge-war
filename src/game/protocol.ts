// Wire messages, shared by the browser and the room server.

import * as C from './constants.ts'
import { UPGRADES } from './sim.ts'
import type { Input, Team, World } from './sim.ts'

/** Everyone shares one room; the code only names the Durable Object. */
export const MAIN_ROOM = 'MAIN'
export const MAX_NAME = 16
/** Server tick rate, and how often it ships a snapshot. */
export const SERVER_HZ = 60
export const SNAPSHOT_EVERY = 2

export type ClientMessage =
  | { t: 'join'; name: string; portrait: string }
  | { t: 'input'; input: Input }
  | { t: 'restart' }
  /** Sets how many bots fill one team's empty seats, for the whole room. */
  | { t: 'bots'; team: Team; count: number }

export type ServerMessage =
  | { t: 'joined'; code: string; you: number; killsToWin: number }
  | { t: 'state'; world: World }
  | { t: 'error'; message: string }

/** Portraits arrive from the network, so an unknown one falls back. */
export const sanitizePortrait = (raw: unknown) =>
  typeof raw === 'string' && C.PORTRAITS.includes(raw) ? raw : C.PORTRAITS[0]

const clamp = (v: unknown, min: number, max: number) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0
}

/** Inputs arrive from the network, so every field is rebuilt from scratch. */
export function sanitizeInput(raw: unknown): Input {
  const r = (raw ?? {}) as Record<string, unknown>
  return {
    moveX: clamp(r.moveX, -1, 1),
    moveY: clamp(r.moveY, -1, 1),
    aimX: clamp(r.aimX, -1e6, 1e6),
    aimY: clamp(r.aimY, -1e6, 1e6),
    fire: r.fire === true,
    hide: r.hide === true,
    upgrade: Math.trunc(clamp(r.upgrade, -1, UPGRADES.length - 1)),
  }
}

export const sanitizeName = (raw: unknown) =>
  (typeof raw === 'string' ? raw : '')
    // Control characters would corrupt the canvas HUD and the kill feed.
    .replace(/[\p{C}]/gu, '')
    .trim()
    .slice(0, MAX_NAME) || 'Player'
