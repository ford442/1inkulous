# Basis Universal transcoder

`basis_transcoder.js` and `basis_transcoder.wasm` are the WebAssembly
transcoder from [Basis Universal](https://github.com/BinomialLLC/basis_universal)
(Binomial LLC, **Apache License 2.0**, text in `LICENSE`), as shipped in the
`examples/jsm/libs/basis/` folder of [three.js](https://github.com/mrdoob/three.js)
r187 (MIT). They are third-party code, not original to this repository: the
only edit is the end of the `.js`: the CommonJS/AMD export lines are replaced by
`export default BASIS;` so it can be imported as a module.

They turn a `.ktx2` file holding Basis Universal data (UASTC or ETC1S) into
the block format the GPU supports: BC7, ASTC 4x4, ETC2, or plain RGBA8. The
game loads them lazily (`src/assets/basisLoader.ts`, never the entry chunk) the
first time a KTX2 texture needs transcoding; the bundle report counts them in
`lazy`.

Nothing here is read at build time; `npm run assets:textures` encodes with
KTX-Software's `toktx` instead (`scripts/optimize-models.mjs`).
