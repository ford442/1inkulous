import type { PipelineFactory } from '../materials'
import waterShader from '../shaders/water.wgsl'
import type { RenderPass } from './pass'
import type { PlanetGeometry } from './planet'

/** The sea: the planet's mesh again, lifted to sea level and blended over the ground. */
export function createWaterPass(factory: PipelineFactory, geometry: PlanetGeometry): RenderPass {
  const material = factory.material({
    label: 'water',
    code: waterShader,
    vertexBuffers: geometry.layout,
    blend: 'premultiplied',
  })
  return {
    label: 'water',
    resize() {},
    encode(pass, stage) {
      if (stage === 'scene') {
        geometry.draw(pass, 'sea', material.pipeline)
      }
    },
    destroy() {},
  }
}
