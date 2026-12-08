// Procedural three.js models: the butcher, his hook, and the arena.
// Everything is built from primitives, so there are no assets to load.
// World (x, y) maps to three (x, z); three's y is height off the ground.

import * as THREE from 'three'
import * as C from './constants.ts'
import { TEAM_COLOR } from './hud.ts'
import type { Team } from './sim.ts'

const WATER_Y = -26
const GROUND_DEPTH = 90
/** How far the scenery continues past the playable edge. */
const OUTSKIRTS = 2600

/** Shared by every terrain material, so one write per frame updates them all. */
export type FogUniforms = {
  /** (x, z, radius) per teammate. Index 0 is always the local player. */
  uVision: { value: Array<THREE.Vector3> }
  uRing: { value: number }
  uTime: { value: number }
}

export const createFogUniforms = (): FogUniforms => ({
  uVision: {
    value: Array.from({ length: C.PER_TEAM }, () => new THREE.Vector3()),
  },
  uRing: { value: 0 },
  uTime: { value: 0 },
})

/** Small seeded generator, so the scenery looks the same on every client. */
function scatter(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

/**
 * Teach a lit material about fog of war: terrain outside every vision circle goes nearly black, and the edge of your own circle gets a faint ring showing hook range.
 * Done in the shader so the boundary follows banks, walls and trees.
 */
function foggy(
  material: THREE.MeshStandardMaterial,
  fog: FogUniforms,
  water = false,
) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, fog)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGround;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 groundPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          groundPos = instanceMatrix * groundPos;
        #endif
        vGround = (modelMatrix * groundPos).xz;`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vGround;
        uniform vec3 uVision[${C.PER_TEAM}];
        uniform float uRing;
        uniform float uTime;`,
      )
      .replace(
        '#include <opaque_fragment>',
        `${water ? RIPPLES : ''}
        float seen = 0.0;
        for (int i = 0; i < ${C.PER_TEAM}; i++) {
          float d = distance(vGround, uVision[i].xy);
          seen = max(seen, 1.0 - smoothstep(uVision[i].z - 8.0, uVision[i].z + 8.0, d));
        }
        outgoingLight *= mix(0.07, 1.0, seen);
        float edge = abs(distance(vGround, uVision[0].xy) - uVision[0].z);
        outgoingLight += vec3(0.2, 0.42, 0.8) * uRing * (1.0 - smoothstep(2.0, 6.0, edge));
        #include <opaque_fragment>`,
      )
  }
  // Both variants share one onBeforeCompile source, so without a key of its own the water would be handed the ground's compiled program.
  material.customProgramCacheKey = () => (water ? 'fog-water' : 'fog')
  return material
}

const RIPPLES = `
  float flow = vGround.y * 0.02 - uTime * 1.3;
  float wave = sin(flow + sin(vGround.x * 0.035 + uTime * 0.6) * 2.0)
    + 0.6 * sin(flow * 1.9 + vGround.x * 0.05);
  outgoingLight += vec3(0.10, 0.30, 0.36) * smoothstep(0.95, 1.5, wave);
`

/** Mottled grayscale, tinted by the material color it is multiplied with. */
function groundTexture() {
  const size = 512
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const texture = new THREE.CanvasTexture(canvas)
  const ctx = canvas.getContext('2d')
  if (!ctx) return texture
  const next = scatter(11)
  ctx.fillStyle = '#c4c4c4'
  ctx.fillRect(0, 0, size, size)
  for (let i = 0; i < 2600; i++) {
    const big = i < 260
    const r = big ? 14 + next() * 34 : 1 + next() * 3.5
    const tone = Math.round(130 + next() * 125)
    ctx.fillStyle = `rgba(${tone},${tone},${tone},${big ? 0.12 : 0.4})`
    const x = next() * size
    const y = next() * size
    // Repeat each blot across the borders so the tile has no visible seam.
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        ctx.beginPath()
        ctx.arc(x + ox, y + oy, r, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  return texture
}

export function buildArena(fog: FogUniforms) {
  const arena = new THREE.Group()
  const next = scatter(7)
  const lit = (
    color: string,
    extra: THREE.MeshStandardMaterialParameters = {},
  ) =>
    foggy(
      new THREE.MeshStandardMaterial({ color, roughness: 0.95, ...extra }),
      fog,
    )

  // The two banks: an outer slab running off screen and a lighter playfield.
  const texture = groundTexture()
  for (const team of [0, 1] as Array<Team>) {
    const side = team === 0 ? -1 : 1
    const edge = team === 0 ? C.RIVER_L : C.RIVER_R
    const slab = (width: number, depth: number, color: string, top: number) => {
      const map = texture.clone()
      map.repeat.set(width / 620, depth / 620)
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(width, GROUND_DEPTH, depth),
        lit(color, { map }),
      )
      mesh.position.set(
        edge + (side * width) / 2,
        top - GROUND_DEPTH / 2,
        C.WORLD_H / 2,
      )
      mesh.receiveShadow = true
      arena.add(mesh)
    }
    slab(C.RIVER_L, C.WORLD_H, team === 0 ? '#4d7480' : '#8f5c48', 0)
    slab(
      C.RIVER_L + OUTSKIRTS,
      C.WORLD_H + OUTSKIRTS * 2,
      team === 0 ? '#2b4546' : '#503528',
      -6,
    )
  }

  const river = new THREE.Mesh(
    new THREE.PlaneGeometry(C.RIVER_HALF * 2, C.WORLD_H + OUTSKIRTS * 2),
    foggy(
      new THREE.MeshStandardMaterial({
        color: '#14637d',
        roughness: 0.35,
        metalness: 0.1,
      }),
      fog,
      true,
    ),
  )
  river.rotation.x = -Math.PI / 2
  river.position.set(C.WORLD_W / 2, WATER_Y, C.WORLD_H / 2)
  river.receiveShadow = true
  arena.add(river)

  type Placement = {
    x: number
    y: number
    z: number
    s: [number, number, number]
    turn?: number
  }
  const place = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    at: Array<Placement>,
  ) => {
    const mesh = new THREE.InstancedMesh(geometry, material, at.length)
    const dummy = new THREE.Object3D()
    at.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z)
      dummy.rotation.set(0, p.turn ?? 0, 0)
      dummy.scale.set(...p.s)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
    })
    mesh.castShadow = true
    mesh.receiveShadow = true
    arena.add(mesh)
  }

  // Boulders line both banks. They sit on the water side: bodies stop at the bank, so nothing here may poke into the space a pudge can stand in.
  const rocks: Array<Placement> = []
  for (let z = -900; z < C.WORLD_H + 500; z += 46) {
    for (const side of [-1, 1]) {
      const size = 14 + next() * 14
      rocks.push({
        x: C.WORLD_W / 2 + side * (C.RIVER_HALF - size * 0.7),
        y: WATER_Y + 5,
        z: z + next() * 30,
        s: [size, size * 0.85, size * 1.2],
        turn: next() * Math.PI,
      })
    }
  }
  place(
    new THREE.IcosahedronGeometry(1, 0),
    lit('#6f7a80', { flatShading: true }),
    rocks,
  )

  // Palisade just outside the playfield, open where the river runs through.
  // The near side is kept low so it never hides anyone's feet.
  const stakes: Array<Placement> = []
  const stake = (x: number, z: number, height: number) => {
    if (x > C.RIVER_L && x < C.RIVER_R) return
    const h = height * (0.85 + next() * 0.3)
    stakes.push({ x, y: h / 2 - 6, z, s: [13, h, 13], turn: next() * Math.PI })
  }
  for (let x = -16; x <= C.WORLD_W + 16; x += 27) {
    stake(x, -16, 62)
    stake(x, C.WORLD_H + 16, 20)
  }
  for (let z = 10; z < C.WORLD_H; z += 27) {
    stake(-16, z, 46)
    stake(C.WORLD_W + 16, z, 46)
  }
  place(
    new THREE.CylinderGeometry(0.72, 1, 1, 6),
    lit('#76543a', { flatShading: true }),
    stakes,
  )

  // Pines behind the far wall and down the flanks, never between the camera and the playfield.
  const trunks: Array<Placement> = []
  const crowns: Array<Placement> = []
  for (let i = 0; i < 420; i++) {
    const x = -1500 + next() * (C.WORLD_W + 3000)
    const z = -1500 + next() * (C.WORLD_H + 1500)
    const behind = z < -90
    const flank = x < -130 || x > C.WORLD_W + 130
    if (!behind && !flank) continue
    if (Math.abs(x - C.WORLD_W / 2) < C.RIVER_HALF + 70) continue
    const h = 110 + next() * 110
    trunks.push({ x, y: h * 0.1, z, s: [h * 0.06, h * 0.3, h * 0.06] })
    for (const [lift, width] of [
      [0.42, 0.34],
      [0.7, 0.25],
      [0.95, 0.15],
    ]) {
      crowns.push({
        x,
        y: h * lift,
        z,
        s: [h * width, h * 0.42, h * width],
        turn: next() * Math.PI,
      })
    }
  }
  place(new THREE.CylinderGeometry(1, 1, 1, 6), lit('#4a3526'), trunks)
  place(
    new THREE.ConeGeometry(1, 1, 7),
    lit('#2f5d45', { flatShading: true }),
    crowns,
  )
  return arena
}

/** Barbed hook, point leading along +z, with its eye at the origin. */
export function buildHook(team: Team) {
  const steel = new THREE.MeshStandardMaterial({
    color: '#d5dae2',
    roughness: 0.3,
    metalness: 0.55,
  })
  const band = new THREE.MeshStandardMaterial({
    color: TEAM_COLOR[team],
    emissive: TEAM_COLOR[team],
    emissiveIntensity: 0.6,
  })
  const hook = new THREE.Group()
  const add = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
  ) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    hook.add(mesh)
    return mesh
  }
  add(new THREE.CylinderGeometry(4, 4, 30, 8), steel, 0, 0, 4).rotation.x =
    Math.PI / 2
  add(new THREE.CylinderGeometry(7, 7, 9, 10), band, 0, 0, -6).rotation.x =
    Math.PI / 2
  // Laid flat, because the camera looks down: upright it would read as a bar.
  const bend = new THREE.TorusGeometry(15, 4.2, 8, 18, Math.PI)
  add(bend, steel, 15, 0, 19).rotation.x = Math.PI / 2
  const tip = add(new THREE.ConeGeometry(7, 18, 8), steel, 30, 0, 11)
  tip.rotation.x = -Math.PI / 2
  return hook
}

export type PudgeModel = {
  root: THREE.Group
  /** Everything that leans, bobs and lies down; the foot ring stays flat. */
  body: THREE.Group
  legs: [THREE.Object3D, THREE.Object3D]
  arms: [THREE.Object3D, THREE.Object3D]
  /** The hook in hand, put away while the real one is in flight. */
  heldHook: THREE.Object3D
  ring: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
  setOpacity: (opacity: number) => void
}

/** The butcher, facing +z and sized so his belly fills the collision circle. */
export function buildPudge(team: Team): PudgeModel {
  const mat = (color: string, roughness = 0.75) =>
    new THREE.MeshStandardMaterial({ color, roughness })
  const skin = mat('#d8a58c')
  const cloth = mat(TEAM_COLOR[team])
  const apron = mat('#e9dfcc')
  const dark = mat('#2a2326')
  const steel = mat('#cfd5dd', 0.35)
  const eye = mat('#fff3b0')

  const root = new THREE.Group()
  const body = new THREE.Group()
  root.add(body)

  const add = (
    parent: THREE.Object3D,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    sx = 1,
    sy = 1,
    sz = 1,
  ) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(x, y, z)
    mesh.scale.set(sx, sy, sz)
    mesh.castShadow = true
    mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }
  const ball = (r: number) => new THREE.SphereGeometry(r, 20, 14)

  // Torso: a team-colored shirt, the apron over a belly that does not fit it.
  add(body, ball(40), cloth, 0, 54, -2, 1.06, 0.95, 0.95)
  add(body, ball(34), apron, 0, 47, 13, 0.98, 0.95, 0.95)
  add(body, ball(27), cloth, 0, 79, -4, 1.3, 0.65, 0.95)

  const head = new THREE.Group()
  head.position.set(0, 100, 5)
  body.add(head)
  add(head, ball(20), skin, 0, 0, 0, 1.05, 0.95, 1)
  add(head, ball(15), skin, 0, -9, 6, 1.2, 0.7, 1)
  add(head, ball(4), eye, -8, 4, 17)
  add(head, ball(4), eye, 8, 4, 17)
  add(head, ball(1.9), dark, -8, 4, 20.5)
  add(head, ball(1.9), dark, 8, 4, 20.5)
  add(head, new THREE.BoxGeometry(17, 2.6, 3), dark, 0, -8, 20)
  for (const i of [0, 1, 2, 3]) {
    const spike = add(
      head,
      new THREE.ConeGeometry(5, 15, 6),
      dark,
      0,
      21 - i * i * 1.3,
      9 - i * 8,
    )
    spike.rotation.x = -0.25 * i
  }

  const limb = (x: number, y: number) => {
    const pivot = new THREE.Group()
    pivot.position.set(x, y, 0)
    body.add(pivot)
    return pivot
  }
  const leg = (x: number) => {
    const pivot = limb(x, 28)
    add(pivot, new THREE.CylinderGeometry(13, 11, 24, 10), dark, 0, -12, 0)
    add(pivot, ball(12), dark, 0, -22, 6, 1, 0.5, 1.4)
    return pivot
  }
  const arm = (x: number) => {
    const pivot = limb(x, 78)
    const sleeve = new THREE.CapsuleGeometry(11, 18, 4, 10)
    add(pivot, sleeve, skin, Math.sign(x) * 5, -16, 5).rotation.x = -0.35
    add(pivot, ball(10), skin, Math.sign(x) * 6, -32, 13)
    return pivot
  }
  const legs: PudgeModel['legs'] = [leg(-17), leg(17)]
  const arms: PudgeModel['arms'] = [arm(-38), arm(38)]

  // Cleaver in the left hand, hook in the right.
  add(
    arms[1],
    new THREE.CylinderGeometry(3, 3, 20, 6),
    dark,
    6,
    -32,
    22,
  ).rotation.x = Math.PI / 2
  add(arms[1], new THREE.BoxGeometry(3, 18, 28), steel, 6, -30, 44)
  const heldHook = buildHook(team)
  heldHook.position.set(-6, -32, 24)
  heldHook.scale.setScalar(0.8)
  arms[0].add(heldHook)

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(C.PUDGE_RADIUS, C.PUDGE_RADIUS + 7, 40),
    new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }),
  )
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 2
  root.add(ring)

  const materials = new Set<THREE.Material>()
  body.traverse((o) => {
    if (o instanceof THREE.Mesh) materials.add(o.material as THREE.Material)
  })
  let current = 1
  return {
    root,
    body,
    legs,
    arms,
    heldHook,
    ring,
    setOpacity: (opacity) => {
      if (opacity === current) return
      current = opacity
      for (const m of materials) {
        m.opacity = opacity
        m.transparent = opacity < 1
        // Opaque programs hard-code alpha to 1, so the switch needs a rebuild.
        m.needsUpdate = true
      }
    },
  }
}
