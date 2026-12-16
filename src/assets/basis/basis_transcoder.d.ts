/**
 * The Basis Universal transcoder's JavaScript wrapper, the parts this project
 * calls. See README.md here for where the file comes from; its own API is
 * documented at https://github.com/BinomialLLC/basis_universal.
 */
export type BasisKtx2File = {
  isValid(): boolean
  isUASTC(): boolean
  isETC1S(): boolean
  isHDR(): boolean
  getWidth(): number
  getHeight(): number
  getLevels(): number
  getLayers(): number
  getFaces(): number
  getHasAlpha(): boolean
  getImageLevelInfo(level: number, layer: number, face: number): { origWidth: number; origHeight: number; width: number; height: number }
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number
  startTranscoding(): boolean
  transcodeImage(
    destination: Uint8Array,
    level: number,
    layer: number,
    face: number,
    format: number,
    decodeFlags: number,
    channel0: number,
    channel1: number,
  ): boolean
  close(): void
  delete(): void
}

export type BasisModule = {
  initializeBasis(): void
  KTX2File: new (data: Uint8Array) => BasisKtx2File
}

declare const BASIS: (options?: { wasmBinary?: ArrayBuffer | Uint8Array }) => Promise<BasisModule>
export default BASIS
