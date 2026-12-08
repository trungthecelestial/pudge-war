// three.js renderer for the arena. Reads the world, writes pixels, and keeps only cosmetic state (facing, walk cycle) that the simulation does not have.
// World (x, y) maps to three (x, z); three's y is height off the ground.

import * as THREE from 'three'
import * as C from './constants.ts'
import { TEAM_COLOR, inVision, visionCircles } from './hud.ts'
import {
  buildArena,
  buildHook,
  buildPudge,
  createFogUniforms,
} from './models.ts'
import { byId, isHidden } from './sim.ts'
import type { View } from './hud.ts'
import type { PudgeModel } from './models.ts'
import type { Pudge, World } from './sim.ts'

const FOV = 30
/** Camera tilt below the horizon. Steep enough that depth stays easy to aim. */
const PITCH = THREE.MathUtils.degToRad(56)
/** Share of the half-screen the arena may fill, leaving a sliver of scenery. */
const FILL = 0.97

/**
 * Height the hooks fly at, and the plane the pointer is cast onto.
 * Sharing it means pointing at a pudge's belly aims exactly at that pudge.
 */
const HOOK_Y = 46
const LINK_GAP = 19
const MAX_LINKS =
  C.PER_TEAM * 2 * Math.ceil(Math.hypot(C.WORLD_W, C.WORLD_H) / LINK_GAP)

const STEEL = new THREE.Color('#c9cdd4')
const GOLD = new THREE.Color('#ffd166')

function aimCamera(camera: THREE.PerspectiveCamera, dist: number, z: number) {
  camera.position.set(
    C.WORLD_W / 2,
    Math.sin(PITCH) * dist,
    z + Math.cos(PITCH) * dist,
  )
  camera.lookAt(C.WORLD_W / 2, 0, z)
  camera.updateMatrixWorld()
}

/** Pull back until the whole arena is on screen, whatever the aspect ratio. */
function frameArena(camera: THREE.PerspectiveCamera) {
  const p = new THREE.Vector3()
  // Measured at head height, so a nameplate at the far wall still fits.
  const far = () => p.set(0, 150, 0).project(camera).y
  const near = () => p.set(0, 0, C.WORLD_H).project(camera).y
  const nearX = () => Math.abs(p.set(0, 0, C.WORLD_H).project(camera).x)

  let lo = 500
  let hi = 30000
  for (let i = 0; i < 24; i++) {
    const dist = (lo + hi) / 2
    // Perspective pushes the near edge out further than the far one, so find the look-at depth that leaves equal room above and below.
    let a = 0
    let b = C.WORLD_H
    for (let j = 0; j < 16; j++) {
      const z = (a + b) / 2
      aimCamera(camera, dist, z)
      if (far() + near() > 0) b = z
      else a = z
    }
    if (far() <= FILL && nearX() <= FILL) hi = dist
    else lo = dist
  }
}

/** Returns a function building the world<->screen mapping for a canvas size. */
function createFit(camera: THREE.PerspectiveCamera) {
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -HOOK_Y)
  const ray = new THREE.Raycaster()
  const ndc = new THREE.Vector2()
  const p = new THREE.Vector3()
  return (w: number, h: number): View => {
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    frameArena(camera)
    return {
      w,
      h,
      toWorld: (sx, sy) => {
        ndc.set((sx / w) * 2 - 1, 1 - (sy / h) * 2)
        ray.setFromCamera(ndc, camera)
        // Never misses: even the top of the screen looks well below the horizon.
        ray.ray.intersectPlane(plane, p)
        return { x: p.x, y: p.z }
      },
      toScreen: (x, y, height = HOOK_Y) => {
        p.set(x, height, y).project(camera)
        return { x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h }
      },
    }
  }
}

type Actor = {
  model: PudgeModel
  x: number
  y: number
  facing: number
  stride: number
  /** 0 standing, 1 at full walking speed; eased so steps start and stop softly. */
  pace: number
}

export type GameScene = {
  fit: (w: number, h: number) => View
  /** faceAim is where the local player looks, or null to look where they walk. */
  render: (
    w: World,
    meId: number,
    faceAim: { x: number; y: number } | null,
    dt: number,
  ) => void
  dispose: () => void
}

/** Mounts its own canvas inside host and fills it. Throws without WebGL. */
export function createScene(host: HTMLElement): GameScene {
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  })
  renderer.shadowMap.enabled = true
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.15
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%'
  host.append(renderer.domElement)

  const scene = new THREE.Scene()
  scene.background = new THREE.Color('#05080c')
  const camera = new THREE.PerspectiveCamera(FOV, 1, 100, 40000)

  scene.add(new THREE.HemisphereLight('#cfe4ff', '#4a3a30', 1.5))
  const sun = new THREE.DirectionalLight('#ffe6c2', 2.6)
  sun.position.set(C.WORLD_W / 2 - 900, 1700, C.WORLD_H / 2 - 500)
  sun.target.position.set(C.WORLD_W / 2, 0, C.WORLD_H / 2)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.normalBias = 2
  Object.assign(sun.shadow.camera, {
    left: -1500,
    right: 1500,
    top: 1200,
    bottom: -1200,
    near: 100,
    far: 4500,
  })
  scene.add(sun, sun.target)

  const fog = createFogUniforms()
  scene.add(buildArena(fog))

  // One instanced mesh holds every chain on the map.
  const links = new THREE.InstancedMesh(
    new THREE.TorusGeometry(9, 2.8, 5, 10),
    new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.4 }),
    MAX_LINKS,
  )
  links.castShadow = true
  // Instances move every frame, so a cached bounding sphere would cull them.
  links.frustumCulled = false
  links.count = 0
  scene.add(links)

  const actors = new Map<number, Actor>()
  const hookHeads = new Map<number, THREE.Group>()
  const link = new THREE.Object3D()
  let time = 0

  const actorFor = (p: Pudge) => {
    let a = actors.get(p.id)
    if (!a) {
      const model = buildPudge(p.team)
      scene.add(model.root)
      const facing = p.team === 0 ? Math.PI / 2 : -Math.PI / 2
      a = { model, x: p.x, y: p.y, facing, stride: 0, pace: 0 }
      actors.set(p.id, a)
    }
    return a
  }

  const headFor = (owner: Pudge) => {
    let head = hookHeads.get(owner.id)
    if (!head) {
      head = buildHook(owner.team)
      head.scale.setScalar(1.25)
      scene.add(head)
      hookHeads.set(owner.id, head)
    }
    return head
  }

  const poseActor = (
    w: World,
    p: Pudge,
    meId: number,
    faceAim: { x: number; y: number } | null,
    dt: number,
  ) => {
    const a = actorFor(p)
    const { model } = a
    const isMe = p.id === meId
    const dx = p.x - a.x
    const dy = p.y - a.y
    a.x = p.x
    a.y = p.y

    const own = w.hooks.find((h) => h.ownerId === p.id)
    const holder = w.hooks.find((h) => h.grabbedId === p.id)
    const speed = dt > 0 ? Math.hypot(dx, dy) / dt : 0
    // Faster than anyone can walk means a drag or a respawn, not a stride.
    const walking = !holder && speed > 20 && speed < C.MOVE_SPEED * 2.5

    let want = a.facing
    if (own) want = Math.atan2(own.x - p.x, own.y - p.y)
    else if (holder) {
      const by = byId(w, holder.ownerId)
      want = Math.atan2(by.x - p.x, by.y - p.y)
    } else if (isMe && faceAim) {
      want = Math.atan2(faceAim.x - p.x, faceAim.y - p.y)
    } else if (walking) want = Math.atan2(dx, dy)
    const turn = Math.atan2(
      Math.sin(want - a.facing),
      Math.cos(want - a.facing),
    )
    a.facing += turn * (1 - Math.exp(-dt * 16))

    a.pace += ((walking ? 1 : 0) - a.pace) * (1 - Math.exp(-dt * 12))
    a.stride += dt * 11

    // A corpse is only on the board while it rides the chain home.
    const corpse = !p.alive && holder !== undefined
    const hidden = p.alive && isHidden(w, p)
    // Hiding and fog are drawn, not filtered: the server still ships every pudge, so a patched client could see through both.
    model.root.visible =
      (p.alive || corpse) &&
      (!hidden || isMe) &&
      inVision(fogCircles, p.x, p.y, C.PUDGE_RADIUS)
    if (!model.root.visible) return

    model.setOpacity(corpse ? 0.55 : hidden ? 0.3 : 1)
    model.root.position.set(p.x, 0, p.y)
    model.root.rotation.y = a.facing

    const swing = Math.sin(a.stride) * a.pace
    model.legs[0].rotation.x = swing * 0.75
    model.legs[1].rotation.x = -swing * 0.75
    // The throwing arm points down the chain for as long as the hook is out.
    model.arms[0].rotation.x = own ? -1.15 : -swing * 0.5
    model.arms[1].rotation.x = swing * 0.5
    model.heldHook.visible = !own
    const breath = Math.sin(time * 2.4 + p.id) * 0.012
    model.body.scale.set(1 - breath, 1 + breath, 1 - breath)
    model.body.position.set(0, Math.abs(swing) * 5, 0)
    model.body.rotation.set(0, 0, swing * 0.07)
    if (corpse) {
      model.body.rotation.x = -1.35
      // Feet first on the chain, shifted so the belly stays on the hook.
      model.body.position.set(0, 34, 50)
    } else if (holder) {
      model.body.rotation.x = 0.35
      model.body.rotation.z = Math.sin(time * 26) * 0.1
    }

    model.ring.visible = !corpse
    model.ring.material.color.set(
      p.hookedBy !== null ? '#ffd166' : isMe ? '#ffffff' : TEAM_COLOR[p.team],
    )
    model.ring.material.opacity = hidden ? 0.4 : isMe ? 1 : 0.65
  }

  const poseHooks = (w: World) => {
    for (const head of hookHeads.values()) head.visible = false
    let n = 0
    for (const h of w.hooks) {
      const owner = byId(w, h.ownerId)
      const dx = h.x - owner.x
      const dy = h.y - owner.y
      const len = Math.hypot(dx, dy)
      const yaw = Math.atan2(dx, dy)

      const head = headFor(owner)
      head.visible = inVision(fogCircles, h.x, h.y, 0)
      head.position.set(h.x, HOOK_Y, h.y)
      head.rotation.y = yaw

      // Links are laid back from the head so they travel with it. Each is culled on its own, so a chain vanishes exactly where vision ends.
      const tint = h.state === 'dragging' ? GOLD : STEEL
      for (let back = 12, i = 0; back < len; back += LINK_GAP, i++) {
        if (n >= MAX_LINKS) break
        const x = h.x - (dx / len) * back
        const y = h.y - (dy / len) * back
        if (!inVision(fogCircles, x, y, 0)) continue
        link.position.set(x, HOOK_Y, y)
        // Alternate links lie flat and stand up, like a real chain. Stretching along the chain makes them oval.
        link.rotation.set(0, yaw, 0)
        link.rotateZ(i % 2 === 0 ? 0 : Math.PI / 2)
        link.rotateY(Math.PI / 2)
        link.scale.set(1.45, 1, 1)
        link.updateMatrix()
        links.setMatrixAt(n, link.matrix)
        links.setColorAt(n, tint)
        n++
      }
    }
    links.count = n
    links.instanceMatrix.needsUpdate = true
    if (links.instanceColor) links.instanceColor.needsUpdate = true
  }

  let fogCircles: ReturnType<typeof visionCircles> = []
  const fit = createFit(camera)

  return {
    fit: (w, h) => {
      // Shading cost grows with pixel count and is invisible past 2x, so the 3D layer is capped while the HUD above it stays at native resolution.
      const dpr = window.devicePixelRatio || 1
      const k = Math.min(1, 2 / dpr)
      renderer.setSize(Math.round(w * k), Math.round(h * k), false)
      return fit(w, h)
    },
    render: (w, meId, faceAim, dt) => {
      time += dt
      const me = byId(w, meId)
      fogCircles = visionCircles(w, meId)
      fog.uVision.value.forEach((v, i) => {
        const c = fogCircles.at(i)
        // An unused slot gets a negative radius, which lights nothing.
        if (c) v.set(c.x, c.y, c.r)
        else v.set(0, 0, -1e4)
      })
      fog.uRing.value = me.alive ? 0.12 : 0
      fog.uTime.value = time

      for (const p of w.pudges) poseActor(w, p, meId, faceAim, dt)
      poseHooks(w)
      renderer.render(scene, camera)
    },
    dispose: () => {
      scene.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) o.dispose()
        if (!(o instanceof THREE.Mesh)) return
        const mesh = o as THREE.Mesh<THREE.BufferGeometry, THREE.Material>
        mesh.geometry.dispose()
        if (mesh.material instanceof THREE.MeshStandardMaterial) {
          mesh.material.map?.dispose()
        }
        mesh.material.dispose()
      })
      sun.dispose()
      renderer.dispose()
      // Browsers cap live WebGL contexts, so hand this one back right away instead of waiting for garbage collection.
      renderer.forceContextLoss()
      renderer.domElement.remove()
    },
  }
}
