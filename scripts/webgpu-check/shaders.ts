import { specializeWgsl } from '../../src/engine/wgsl'

const shaders = import.meta.glob<string>('../../src/engine/shaders/*.wgsl', {
  eager: true,
  import: 'default',
})

async function run() {
  const adapter = await navigator.gpu.requestAdapter()
  if (!adapter) throw new Error('No WebGPU adapter for shader compilation')
  const f16 = adapter.features.has('shader-f16')
  const device = await adapter.requestDevice({ requiredFeatures: f16 ? ['shader-f16'] : [] })
  const failures: string[] = []
  const notes: string[] = []
  for (const [path, code] of Object.entries(shaders)) {
    // The planet has a second variant, with the terrain textures.
    const variants: Record<string, boolean>[] = path.endsWith('/planet.wgsl') ? [{}, { TERRAIN_TEXTURES: true }] : [{}]
    for (const extra of variants) {
      for (const enabled of f16 ? [false, true] : [false]) {
        const module = device.createShaderModule({
          label: path,
          code: specializeWgsl(code, { SHADER_F16: enabled, ...extra }),
        })
        const info = await module.getCompilationInfo()
        const errors = info.messages.filter((message) => message.type === 'error')
        const label = `${path}${extra.TERRAIN_TEXTURES ? ' with terrain textures' : ''}${enabled ? ' with f16' : ''}`
        if (errors.length) {
          failures.push(`${label}: ${errors.map((message) => `${message.lineNum}:${message.linePos} ${message.message}`).join('\n')}`)
        } else {
          notes.push(`ok ${label} compiles`)
        }
      }
    }
  }
  device.destroy()
  return { ok: failures.length === 0, failures, notes }
}

const target = window as unknown as { __check?: { ok: boolean; failures: string[]; notes?: string[] } }
run().then((result) => {
  target.__check = result
}).catch((error: unknown) => {
  target.__check = { ok: false, failures: [String(error)] }
})
