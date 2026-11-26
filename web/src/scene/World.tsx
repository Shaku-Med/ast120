import { createPortal, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { Cockpit } from '../cockpit/Cockpit'
import { axes } from '../input'
import type { SimClient } from '../sim/client'
import { Earth, updateEarth } from './Earth'
import { MapOverlay } from './MapOverlay'
import { OtherPads, Pad } from './Pad'
import { Debris, Rocket } from './Rocket'
import { Explosion } from './Explosion'
import { Moon, SkyDome, Stars, SunLight } from './Sky'
import { Smoke } from './Smoke'
import { Others, OthersOnMap } from './Others'
import type { NetClient } from '../net/NetClient'
import { I as L, Phase } from '../sim/layout'
import { attachPointer, shakeFor, updateCamera, view } from './view'
import { updateRocketSound } from '../audio'

// Half float tops out near 65504. A light right against a surface can exceed it,
// and one Inf or NaN pixel would be smeared over the whole frame by the bloom.
const sanitize = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      bool bad = any(isnan(c.rgb)) || any(isinf(c.rgb));
      gl_FragColor = vec4(bad ? vec3(0.0) : min(c.rgb, vec3(64.0)), 1.0);
    }`,
}

const NEAR_SPLIT = 1e4 // m, spec 5.3: near frustum 0.1 m to 10 km, far frustum 10 km to 1e13 m

// World renders two frustums into one HDR buffer. The far pass (sky, planet, Moon,
// map overlay) draws first, depth is cleared, then the near pass (rocket, pad,
// cockpit, nearby ground) draws on top. Neither depth buffer has to span 1e14.
// Bloom runs on the linear HDR image, then AgX tone mapping and sRGB output.
export function World({ client }: { client: SimClient }) {
  const { gl, scene, size, viewport } = useThree()
  const farScene = useMemo(() => new THREE.Scene(), [])
  const nearCam = useMemo(() => new THREE.PerspectiveCamera(60, 1, 0.1, NEAR_SPLIT), [])
  const farCam = useMemo(() => new THREE.PerspectiveCamera(60, 1, NEAR_SPLIT, 1e13), [])
  const radius = client.t[L.bodyRadius]

  const { composer, bloom } = useMemo(() => {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 })
    const composer = new EffectComposer(gl, target)
    const far = new RenderPass(farScene, farCam)
    const near = new RenderPass(scene, nearCam)
    near.clear = false
    near.clearDepth = true
    const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.16, 0.18, 6)
    composer.addPass(far)
    composer.addPass(near)
    composer.addPass(new ShaderPass(sanitize))
    composer.addPass(bloom)
    composer.addPass(new OutputPass())
    return { composer, bloom }
  }, [gl, scene, farScene, farCam, nearCam])

  useEffect(() => {
    gl.toneMapping = THREE.NeutralToneMapping
    gl.toneMappingExposure = 0.7
    return () => composer.dispose()
  }, [gl, composer])

  useEffect(() => {
    for (const c of [nearCam, farCam]) {
      c.aspect = size.width / Math.max(1, size.height)
      c.updateProjectionMatrix()
    }
    composer.setPixelRatio(viewport.dpr)
    composer.setSize(size.width, size.height)
    bloom.resolution.set(size.width, size.height)
  }, [size, viewport.dpr, nearCam, farCam, composer, bloom])

  useEffect(() => attachPointer(gl.domElement, () => client.t[L.bodyRadius]), [gl, client])

  useFrame((_, delta) => {
    const t = client.t
    client.step(Math.min(delta, 0.1), axes())
    view.shake += (shakeFor(t, t[L.phase] === Phase.Flying) - view.shake) * 0.15
    updateCamera(t)
    updateEarth(t)
    updateRocketSound(t)

    // Tracking with a long lens puts the vessel tens of km away, so the near pass
    // follows it: its depth range brackets the target and the far pass starts at 10 m.
    let near = view.mode === 'cockpit' ? 0.02 : 0.1
    let far = NEAR_SPLIT
    let farNear = NEAR_SPLIT
    if (view.mode === 'track') {
      near = Math.max(0.5, view.target * 0.25)
      far = Math.max(NEAR_SPLIT, view.target * 4)
      farNear = 10
    }
    if (nearCam.near !== near || nearCam.far !== far || nearCam.fov !== view.fov) {
      nearCam.near = near
      nearCam.far = far
      nearCam.fov = view.fov
      nearCam.updateProjectionMatrix()
    }
    if (farCam.near !== farNear || farCam.fov !== view.fov) {
      farCam.near = farNear
      farCam.fov = view.fov
      farCam.updateProjectionMatrix()
    }
    view.nearLimit = far * 0.95
    nearCam.quaternion.copy(view.quat)
    farCam.quaternion.copy(view.quat)
  }, -2)

  useFrame((_, delta) => composer.render(delta), 1)

  return (
    <>
      <SunLight client={client} />
      <Earth radius={radius} />
      <Pad client={client} />
      <Rocket client={client} />
      <Debris client={client} />
      <Explosion client={client} />
      <Smoke client={client} />
      {client.online && <Others client={client as NetClient} />}
      {client.online && <OtherPads client={client as NetClient} />}
      <Cockpit client={client} />
      {createPortal(
        <>
          <SunLight client={client} space />
          <SkyDome client={client} />
          <Stars client={client} />
          <Earth radius={radius} />
          <Moon client={client} />
          <Smoke client={client} far />
          <MapOverlay client={client} />
          {client.online && <OthersOnMap client={client as NetClient} />}
        </>,
        farScene,
      )}
    </>
  )
}
