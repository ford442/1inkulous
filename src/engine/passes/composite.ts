import type { PipelineFactory } from '../materials'
import compositeShader from '../shaders/composite.wgsl'
import type { RenderPass } from './pass'

/** The post pass: the resolved linear scene, tone-mapped to the screen. */
export function createCompositePass(
  device: GPUDevice,
  factory: PipelineFactory,
  outputFormat: GPUTextureFormat,
): RenderPass {
  const module = factory.module('composite', compositeShader)
  const layout = device.createBindGroupLayout({
    label: 'composite',
    entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }],
  })
  const pipeline = device.createRenderPipeline({
    label: 'composite',
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: 'vs_main' },
    fragment: { module, entryPoint: 'fs_main', targets: [{ format: outputFormat }] },
    primitive: { topology: 'triangle-list' },
  })
  let group: GPUBindGroup | null = null
  return {
    label: 'composite',
    resize(targets) {
      group = device.createBindGroup({
        layout,
        entries: [{ binding: 0, resource: targets.resolveView }],
      })
    },
    encode(pass, stage) {
      if (stage === 'post' && group) {
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.draw(3)
      }
    },
    destroy() {
      group = null
    },
  }
}
