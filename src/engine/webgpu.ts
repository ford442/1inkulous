export type WebGpuContext = {
  device: GPUDevice
  context: GPUCanvasContext
  format: GPUTextureFormat
  /** The optional features this device was created with. */
  features: GpuFeatures
  /** Settles once, when the device is lost. Never rejects. */
  lost: Promise<DeviceLoss>
}

/**
 * The optional features the renderer can use, each with what it is for. None
 * is required: every one has a path that works without it, so asking for one
 * the adapter lacks would only shut out machines that run the game fine.
 *
 * - `timestamp-query`: GPU time per pass, for the perf line in the HUD.
 * - `shader-f16`: particles stored at half precision (32 bytes, not 48).
 * - `texture-compression-bc` / `-astc` / `-etc2`: which GPU block format the
 *   terrain's KTX2 textures are transcoded to (BC7, ASTC 4x4, ETC2). The three
 *   families cover desktop, Apple and most phones; with none of them the
 *   transcoder writes plain RGBA8, four times the memory but the same picture.
 * - `indirect-first-instance`: a draw the GPU fills in can say where in the list
 *   of visible instances it starts, so the list is bound once for all of them.
 *   Without it the list is bound again, at an offset, before each draw.
 */
export const OPTIONAL_FEATURES = [
  'timestamp-query',
  'shader-f16',
  'texture-compression-bc',
  'texture-compression-astc',
  'texture-compression-etc2',
  'indirect-first-instance',
] as const
export type OptionalFeature = (typeof OPTIONAL_FEATURES)[number]

export type GpuFeatures = {
  readonly timestampQuery: boolean
  readonly shaderF16: boolean
  readonly textureCompressionBc: boolean
  readonly textureCompressionAstc: boolean
  readonly textureCompressionEtc2: boolean
  readonly indirectFirstInstance: boolean
}

export type FeaturePlan = {
  /** What to pass to requestDevice: only features the adapter has. */
  requiredFeatures: OptionalFeature[]
  enabled: GpuFeatures
}

/**
 * Decides which optional features to request. Pure, so it can be checked
 * without a GPU: the adapter's features come in as plain names.
 *
 * `withheld` turns features off even where the adapter has them — `?features=`
 * in the URL uses it to try the paths a lesser adapter would take.
 */
export function planFeatures(
  supported: Iterable<string>,
  withheld: Iterable<string> = [],
): FeaturePlan {
  const have = new Set(supported)
  const off = new Set(withheld)
  const requiredFeatures = OPTIONAL_FEATURES.filter((name) => have.has(name) && !off.has(name))
  const on = (name: OptionalFeature) => requiredFeatures.includes(name)
  return {
    requiredFeatures,
    enabled: {
      timestampQuery: on('timestamp-query'),
      shaderF16: on('shader-f16'),
      textureCompressionBc: on('texture-compression-bc'),
      textureCompressionAstc: on('texture-compression-astc'),
      textureCompressionEtc2: on('texture-compression-etc2'),
      indirectFirstInstance: on('indirect-first-instance'),
    },
  }
}

/**
 * `?features=` in the URL: `none` withholds every optional feature, and a list
 * like `-timestamp-query,-shader-f16` withholds those. Anything else, or no
 * parameter, withholds nothing.
 */
export function withheldFeatures(param: string | null): OptionalFeature[] {
  if (!param) {
    return []
  }
  if (param.trim() === 'none') {
    return [...OPTIONAL_FEATURES]
  }
  return param
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('-'))
    .map((part) => part.slice(1))
    .filter((name): name is OptionalFeature => (OPTIONAL_FEATURES as readonly string[]).includes(name))
}

export type WebGpuOptions = {
  /** Optional features to leave off even where the adapter has them. */
  withhold?: readonly string[]
  /** Which GPU to ask for. Defaults to `high-performance`. */
  powerPreference?: GPUPowerPreference
}

export type DeviceLoss = {
  reason: GPUDeviceLostReason
  message: string
}

/**
 * Raised when this browser or machine cannot give the game a GPU. Its message
 * is a whole sentence written for the player, safe to put on screen as is.
 */
export class WebGpuUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WebGpuUnavailableError'
  }
}

/**
 * What a frame needs from the device, in the units of the limits that govern
 * it. The renderer works these out from the sizes of the buffers it makes.
 */
export type FrameNeeds = {
  /** The largest single buffer: the biggest instance buffer or the planet mesh. */
  maxBufferSize: number
  /** The largest uniform block: the frame's, or the particle step's. */
  maxUniformBufferBindingSize: number
  /** The largest buffer a shader reads or writes whole: the planet's index lists, or the instances. */
  maxStorageBufferBindingSize: number
  /** The most storage buffers one shader has bound. */
  maxStorageBuffersPerShaderStage: number
}

/**
 * What WebGPU guarantees every device whatever is asked for. A need at or below
 * this is already met, so it is not requested: asking for a limit buys nothing
 * until the frame outgrows its default, and can only narrow which adapters work.
 */
const GUARANTEED: Readonly<Record<keyof FrameNeeds, number>> = {
  maxBufferSize: 256 * 1024 * 1024,
  maxUniformBufferBindingSize: 64 * 1024,
  maxStorageBufferBindingSize: 128 * 1024 * 1024,
  maxStorageBuffersPerShaderStage: 8,
}

export type LimitPlan = {
  /** Only the limits the frame needs beyond the guaranteed defaults. */
  requiredLimits: Record<string, number>
  /** One sentence fragment per need the adapter cannot meet. */
  shortfalls: string[]
}

const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`
/** A limit's value as people say it: most are sizes, one is a count. */
const amount = (key: keyof FrameNeeds, value: number) =>
  key === 'maxStorageBuffersPerShaderStage' ? String(value) : megabytes(value)

/**
 * Decides which limits to request. Pure, so it can be checked without a GPU:
 * the adapter's limits come in as a plain record.
 */
export function planRequiredLimits(
  needs: FrameNeeds,
  supported: Readonly<Record<string, number>>,
): LimitPlan {
  const requiredLimits: Record<string, number> = {}
  const shortfalls: string[] = []
  for (const key of Object.keys(GUARANTEED) as (keyof FrameNeeds)[]) {
    const need = needs[key]
    if (need <= GUARANTEED[key]) {
      continue
    }
    const have = supported[key]
    if (have === undefined || !(have >= need)) {
      shortfalls.push(`${key}: the game needs ${amount(key, need)} but this GPU allows ${amount(key, have ?? 0)}`)
      continue
    }
    requiredLimits[key] = need
  }
  return { requiredLimits, shortfalls }
}

/** Why there is no `navigator.gpu`: an insecure page is a different fix from an old browser. */
export function unsupportedMessage(secureContext: boolean): string {
  return secureContext
    ? 'This browser does not support WebGPU, which the game needs to draw the planet. ' +
        'Use a current desktop Chrome, Edge or Safari, or turn WebGPU on in the browser’s settings.'
    : 'WebGPU is only available on secure pages, and this one was loaded over plain http. ' +
        'Open the game from an https:// address (or from localhost) and reload.'
}

const NO_ADAPTER_MESSAGE =
  'This browser supports WebGPU but could not find a graphics adapter to use. The GPU may be ' +
  'blocklisted, its driver too old, or the browser may be running without GPU access. ' +
  'Update the graphics driver or the browser and reload.'

/** The sentence put on screen when the device is lost. */
export function deviceLossMessage(loss: DeviceLoss): string {
  const detail = loss.message ? ` (${loss.reason}: ${loss.message})` : ` (${loss.reason})`
  return (
    'The graphics device was lost, so the game stopped drawing. The GPU driver may have reset, ' +
    'the GPU may have been removed or run out of memory, or the browser reclaimed it. ' +
    `This match cannot be resumed; reload to start a new one.${detail}`
  )
}

/**
 * An `uncapturederror` listener that reports each distinct message once.
 *
 * A bad pipeline or buffer fails the same way every frame; reported naively
 * that is sixty console entries a second and the one line that mattered buried.
 * After `limit` different messages it says so once and goes quiet.
 */
export function createGpuErrorReporter(
  report: (message: string) => void,
  limit = 8,
): (event: { error: { message: string }; preventDefault: () => void }) => void {
  const seen = new Set<string>()
  let silenced = false
  return (event) => {
    // The browser would otherwise add its own console warning per event, which
    // is the very flood this exists to avoid.
    event.preventDefault()
    const message = event.error.message
    if (seen.has(message) || silenced) {
      return
    }
    if (seen.size >= limit) {
      silenced = true
      report(`further distinct GPU errors are being suppressed after the first ${limit}`)
      return
    }
    seen.add(message)
    report(message)
  }
}

/** Every limit on an adapter or device as a plain record, for logging and planning. */
function limitsRecord(limits: GPUSupportedLimits): Record<string, number> {
  const record: Record<string, number> = {}
  // Limits are accessors on the prototype, so for-in is what finds them.
  for (const key in limits) {
    const value = (limits as unknown as Record<string, unknown>)[key]
    if (typeof value === 'number') {
      record[key] = value
    }
  }
  return record
}

/**
 * The adapter for the preferred power level if there is one, otherwise whatever
 * the browser offers. By default that is `high-performance`, which on a machine
 * with both an integrated and a discrete GPU means the discrete one;
 * `low-power` (`?power=low`) asks for the integrated one, to spare a laptop's
 * battery. Either is a hint the browser may ignore.
 */
export async function requestAdapter(
  gpu: GPU,
  powerPreference: GPUPowerPreference = 'high-performance',
): Promise<GPUAdapter> {
  try {
    const adapter =
      (await gpu.requestAdapter({ powerPreference })) ??
      (await gpu.requestAdapter())
    if (adapter) {
      return adapter
    }
  } catch (cause) {
    throw new WebGpuUnavailableError(NO_ADAPTER_MESSAGE, { cause })
  }
  throw new WebGpuUnavailableError(NO_ADAPTER_MESSAGE)
}

export async function initWebGpu(
  canvas: HTMLCanvasElement,
  needs: FrameNeeds,
  options: WebGpuOptions = {},
): Promise<WebGpuContext> {
  if (!navigator.gpu) {
    throw new WebGpuUnavailableError(unsupportedMessage(window.isSecureContext !== false))
  }

  const adapter = await requestAdapter(navigator.gpu, options.powerPreference)

  const supported = limitsRecord(adapter.limits)
  // What the machine offers, once, where a bug report can find it.
  console.info('[webgpu] adapter', {
    vendor: adapter.info?.vendor,
    architecture: adapter.info?.architecture,
    description: adapter.info?.description,
    features: [...adapter.features],
  })
  console.info('[webgpu] adapter limits', supported)

  const plan = planRequiredLimits(needs, supported)
  if (plan.shortfalls.length > 0) {
    throw new WebGpuUnavailableError(
      `This GPU cannot run the game: ${plan.shortfalls.join('; ')}.`,
    )
  }
  console.info(
    '[webgpu] requiredLimits',
    Object.keys(plan.requiredLimits).length > 0
      ? plan.requiredLimits
      : 'none beyond the defaults',
    `(frame needs ${megabytes(needs.maxBufferSize)} in one buffer, ` +
      `${needs.maxUniformBufferBindingSize} bytes of uniforms, ` +
      `${needs.maxStorageBuffersPerShaderStage} storage buffers of up to ${megabytes(needs.maxStorageBufferBindingSize)})`,
  )

  const featurePlan = planFeatures(adapter.features, options.withhold)
  console.info(
    '[webgpu] requiredFeatures',
    featurePlan.requiredFeatures.length > 0 ? featurePlan.requiredFeatures : 'none',
    options.withhold && options.withhold.length > 0 ? `(withheld: ${options.withhold.join(', ')})` : '',
  )

  let device: GPUDevice
  try {
    device = await adapter.requestDevice({
      requiredLimits: plan.requiredLimits,
      requiredFeatures: featurePlan.requiredFeatures,
    })
  } catch (cause) {
    throw new WebGpuUnavailableError(
      'The GPU would not create a device for the game. Reload the page; if it keeps happening, ' +
        'update the graphics driver or the browser.',
      { cause },
    )
  }

  const lost = device.lost.then((info): DeviceLoss => {
    const loss = { reason: info.reason, message: info.message }
    console.error('[webgpu] device lost', loss)
    return loss
  })

  device.addEventListener(
    'uncapturederror',
    createGpuErrorReporter((message) => console.error(`[webgpu] ${message}`)),
  )

  const context = canvas.getContext('webgpu') as GPUCanvasContext | null
  if (!context) {
    throw new WebGpuUnavailableError(
      'The browser would not give the game a WebGPU drawing surface. Reload the page, or try ' +
        'another browser.',
    )
  }

  const format = navigator.gpu.getPreferredCanvasFormat()
  context.configure({
    device,
    format,
    // The canvas is the whole frame: the page behind it never shows through,
    // and nothing it composites needs an alpha channel.
    alphaMode: 'opaque',
    // composite fs_main writes display-referred values into the non-sRGB
    // canvas format. Do not apply a second sRGB encoding after its exposure.
    colorSpace: 'srgb',
    // `toneMapping` stays unset on purpose. The frame is drawn linear and the
    // composite pass applies the one exposure curve (1 - exp(-1.35 * color));
    // anything the canvas added on top would be a second curve over the first.
  })

  return { device, context, format, features: featurePlan.enabled, lost }
}
