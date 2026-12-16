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
  const compile = async (label: string, code: string) => {
    const module = device.createShaderModule({ label, code })
    const info = await module.getCompilationInfo()
    const errors = info.messages.filter((message) => message.type === 'error')
    if (errors.length) {
      failures.push(`${label}: ${errors.map((message) => `${message.lineNum}:${message.linePos} ${message.message}`).join('\n')}`)
    } else {
      notes.push(`ok ${label} compiles`)
    }
  }
  for (const [path, code] of Object.entries(shaders)) {
    for (const enabled of f16 ? [false, true] : [false]) {
      await compile(`${path}${enabled ? ' with f16' : ''}`, specializeWgsl(code, { SHADER_F16: enabled }))
    }
    // The planet has a second variant, with the terrain textures.
    if (path.endsWith('/planet.wgsl')) {
      await compile(`${path} with TERRAIN_TEXTURES`, specializeWgsl(code, { TERRAIN_TEXTURES: true }))
    }
    // The follower is also a second pipeline: the vertex-animated one.
    if (path.endsWith('/follower.wgsl')) {
      await compile(`${path} with FOLLOWER_VAT`, specializeWgsl(code, { SHADER_F16: false, FOLLOWER_VAT: true }))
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
