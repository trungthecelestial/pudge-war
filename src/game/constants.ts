// All tunables live here. Numbers are world units; the arena is rendered
// letterboxed to fit whatever canvas size we get.

export const WORLD_W = 2400
export const WORLD_H = 1400

/** Half-width of the impassable river down the middle of the map. */
export const RIVER_HALF = 130
export const RIVER_L = WORLD_W / 2 - RIVER_HALF
export const RIVER_R = WORLD_W / 2 + RIVER_HALF

/** Distance from the map edge to a team's spawn column. */
export const SPAWN_X = 520

export const PUDGE_RADIUS = 46
export const MOVE_SPEED = 340

export const RESPAWN_SEC = 5

export const HOOK_COOLDOWN = 2.2
export const HOOK_RETRACT_MULT = 1.35

/** Right click to vanish: brief, and paid for with double the hook cooldown. */
export const HIDE_SEC = 1
export const HIDE_COOLDOWN = HOOK_COOLDOWN * 2

// Upgrade curves: 10 ranks each, matching the original's 1500->3250 range.
export const MAX_RANK = 10
export const HOOK_RANGE_BASE = 1500
export const HOOK_RANGE_STEP = 175
export const HOOK_SPEED_BASE = 1600
export const HOOK_SPEED_STEP = 120
export const HOOK_RADIUS_BASE = 55
export const HOOK_RADIUS_STEP = 8

/** Faces a player can pick in the lobby; the first one is the bot default. */
export const PORTRAITS = ['💀', '😈', '🐖', '🦈', '👹', '🐗', '🥩', '🦴']

/** Pudges per team. */
export const PER_TEAM = 3
export const KILLS_TO_WIN = 25
/** Kill goals offered in the lobby. */
export const KILL_GOALS: Array<number> = [25, 50, 75, 100]
export const TICK = 1 / 60
