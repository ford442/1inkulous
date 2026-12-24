import type { PipelineFactory } from '../materials'
import atmosphereShader from '../shaders/atmosphere.wgsl'
import type { RenderPass } from './pass'
import type { PlanetGeometry } from './planet'

/** The air: a shell round the planet, drawn inside out and over everything. */
export function createAtmospherePass(factory: PipelineFactory, geometry: PlanetGeometry): RenderPass {
  // Inside out, and over everything: see atmosphere.wgsl.
  const material = factory.material({
    label: 'atmosphere',
    code: atmosphereShader,
    vertexBuffers: geometry.layout,
    blend: 'premultiplied',
    cullMode: 'front',
    depthCompare: 'always',
  })
  return {
    label: 'atmosphere',
    resize() {},
    encode(pass, stage) {
      if (stage === 'scene') {
        geometry.draw(pass, 'sphere', material.pipeline)
      }
    },
    destroy() {},
  }
}
