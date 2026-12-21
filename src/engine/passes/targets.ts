import { DEPTH_FORMAT, SAMPLE_COUNT, SCENE_FORMAT } from '../materials'

/**
 * The scene is drawn into multisampled float colour and depth, resolved to a
 * single-sample float texture the composite reads. The multisampled targets are
 * not read after the pass, so neither is kept: `discard` saves writing them
 * back out.
 */
export type Targets = {
  readonly width: number
  readonly height: number
  readonly textures: GPUTexture[]
  readonly colorView: GPUTextureView
  readonly depthView: GPUTextureView
  readonly resolveView: GPUTextureView
  /** The offscreen frame `capture` reads, when there is one. */
  readonly output: GPUTexture | null
}

export function createTargets(
  device: GPUDevice,
  size: { width: number; height: number },
  outputFormat: GPUTextureFormat,
  offscreen: boolean,
): Targets {
  const { width, height } = size
  const color = device.createTexture({
    label: 'scene-msaa',
    size,
    format: SCENE_FORMAT,
    sampleCount: SAMPLE_COUNT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  })
  const depth = device.createTexture({
    label: 'depth-msaa',
    size,
    format: DEPTH_FORMAT,
    sampleCount: SAMPLE_COUNT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  })
  const resolve = device.createTexture({
    label: 'scene-resolved',
    size,
    format: SCENE_FORMAT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  })
  const output = offscreen
    ? device.createTexture({
        label: 'offscreen-output',
        size,
        format: outputFormat,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      })
    : null
  return {
    width,
    height,
    textures: [color, depth, resolve, ...(output ? [output] : [])],
    colorView: color.createView(),
    depthView: depth.createView(),
    resolveView: resolve.createView(),
    output,
  }
}

export function destroyTargets(targets: Targets): void {
  for (const texture of targets.textures) {
    texture.destroy()
  }
}
