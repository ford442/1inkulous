/** Copies GPU buffers back, one after another, for the checks: never part of a frame. */
export async function readBuffers(device: GPUDevice, buffers: readonly GPUBuffer[]): Promise<ArrayBuffer[]> {
  const size = buffers.reduce((sum, buffer) => sum + buffer.size, 0)
  const staging = device.createBuffer({
    label: 'readback',
    size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  })
  const encoder = device.createCommandEncoder({ label: 'readback' })
  let at = 0
  for (const buffer of buffers) {
    encoder.copyBufferToBuffer(buffer, 0, staging, at, buffer.size)
    at += buffer.size
  }
  device.queue.submit([encoder.finish()])
  await staging.mapAsync(GPUMapMode.READ)
  const all = staging.getMappedRange()
  at = 0
  const out = buffers.map((buffer) => all.slice(at, (at += buffer.size)))
  staging.unmap()
  staging.destroy()
  return out
}
