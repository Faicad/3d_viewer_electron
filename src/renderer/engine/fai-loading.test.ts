/**
 * End-to-end test for the `.fai.zip` loader path (`loadFormat(…, 'fai')`).
 *
 * Lives OUTSIDE `__tests__` so it is picked up by `vitest.config.ts` (node env,
 * not jsdom). In a node environment `faijs-viewer`'s engine validator accepts
 * the self-hosted wasm URLs and core auto-loads the real OCCT/manifold wasm
 * from node_modules — so this is a genuine `.fai.zip` → triangle-soup run, not a
 * mock. Requires the faijs runtime packages to be installed (see package.json
 * devDependencies).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { writeContainer } from '@faicad/faijs/io/fai-zip'
import { loadFormat, faijsWasmUrls } from '@/engine/formatLoaders'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const fixtureSource = readFileSync(
  path.resolve(__dirname, '../../test/fixtures/Box.fai.js'),
  'utf8',
)
const sketchFixtureSource = readFileSync(
  path.resolve(__dirname, '../../test/fixtures/SketchRect.fai.js'),
  'utf8',
)

/** Build a real `.fai.zip` container from a fai.js module source. */
function buildFaiZip(entryPath: string, source: string, modelId = 'model'): Uint8Array {
  const assembly = {
    models: [{ id: modelId, entry: entryPath }],
    active: modelId,
    modules: { [entryPath]: source },
    dataMembers: {},
    files: {},
    assets: {},
  } as const
  const { bytes } = writeContainer(assembly)
  return bytes
}

/** Build a real `.fai.zip` container from the Box.fai.js fixture. */
function buildBoxFaiZip(): Uint8Array {
  return buildFaiZip('model/Box.fai.js', fixtureSource, 'box-model')
}

describe('loadFormat fai (.fai.zip) end-to-end', () => {
  it(
    'executes a cad.box model into an indexed BufferGeometry mesh',
    async () => {
      const bytes = buildBoxFaiZip()
      expect(bytes.byteLength).toBeGreaterThan(0)

      // `.fai.zip` rounds the generic mesh pipeline: buffer → LoaderResult.
      const result = await loadFormat(bytes.buffer as ArrayBuffer, 'fai', 'parts/model.fai.zip')

      expect(result.meshes.length).toBeGreaterThan(0)
      for (const mesh of result.meshes) {
        const geo = mesh.geometry
        const pos = geo.getAttribute('position')
        const idx = geo.getIndex()
        expect(pos.count, 'positions exist').toBeGreaterThan(0)
        expect(idx, 'indexed geometry').toBeTruthy()
        expect(idx!.count, 'indices are a triangle soup').toBeGreaterThan(0)
        expect(idx!.count % 3).toBe(0)
        // Every index must reference a valid vertex (a tessellated box: e.g.
        // 24 verts / 36 indices for cad.box(20,33,20)).
        const array = idx!.array
        for (let i = 0; i < array.length; i++) {
          expect(array[i]).toBeGreaterThanOrEqual(0)
          expect(array[i]).toBeLessThan(pos.count)
        }
      }
      expect(result.sourceUnit).toBe('millimeter')
      // Each parsed part carries the fixture variable name.
      expect(result.meshes[0].name).toBe('part0')
    },
    120_000,
  )

  it(
    'executes a cad.sketch (planegcs-constrained) model instead of failing with E_SKETCHC_NO_SOLVER',
    async () => {
      // Regression for "FAI load failed: … sketch: E_SKETCHC_NO_SOLVER: no
      // sketch solver installed". Converted FreeCAD models emit cad.sketch;
      // the renderer must feed the planegcs solver (browser: self-hosted
      // planegcs.wasm url) or every such container fails to open.
      const bytes = buildFaiZip('model/SketchRect.fai.js', sketchFixtureSource, 'sketch-model')
      expect(bytes.byteLength).toBeGreaterThan(0)

      const result = await loadFormat(bytes.buffer as ArrayBuffer, 'fai', 'parts/SketchRect.fai.zip')

      expect(result.meshes.length, 'sketch must tessellate into meshes').toBeGreaterThan(0)
      for (const mesh of result.meshes) {
        const geo = mesh.geometry
        const pos = geo.getAttribute('position')
        const idx = geo.getIndex()
        expect(pos.count, 'sketch face has vertices').toBeGreaterThan(0)
        expect(idx, 'sketch face is indexed').toBeTruthy()
        expect(idx!.count % 3).toBe(0)
      }
    },
    120_000,
  )
})

describe('loadFormat fai (.fai.js) single script', () => {
  it(
    'executes a bare .fai.js source instead of parsing it as a ZIP',
    async () => {
      const bytes = new TextEncoder().encode(fixtureSource)
      const result = await loadFormat(
        bytes.buffer as ArrayBuffer,
        'fai',
        'parts/Box.fai.js',
      )

      expect(result.meshes.length).toBeGreaterThan(0)
      expect(result.sourceUnit).toBe('millimeter')
      for (const mesh of result.meshes) {
        const pos = mesh.geometry.getAttribute('position')
        const idx = mesh.geometry.getIndex()
        expect(pos.count).toBeGreaterThan(0)
        expect(idx).toBeTruthy()
        expect(idx!.count % 3).toBe(0)
      }
    },
    120_000,
  )
})

/**
 * Opt-in smoke test against a real `.fai.js` on disk, so a reported model can
 * always be re-verified after an engine/viewer change without copying the
 * user's file into this repo:
 *   FAI_MODEL_PATH=C:\path\to\part.fai.js pnpm vitest run src/renderer/engine/fai-loading.test.ts
 */
const externalModelPath = process.env.FAI_MODEL_PATH
const externalIt = externalModelPath ? it : it.skip
externalIt(
  'opens the external .fai.js at FAI_MODEL_PATH as a single script',
  async () => {
    const source = readFileSync(externalModelPath!, 'utf8')
    const bytes = new TextEncoder().encode(source)
    const result = await loadFormat(
      bytes.buffer as ArrayBuffer,
      'fai',
      path.basename(externalModelPath!),
    )
    expect(result.meshes.length).toBeGreaterThan(0)
    for (const mesh of result.meshes) {
      expect(mesh.geometry.getAttribute('position').count).toBeGreaterThan(0)
    }
  },
  180_000,
)

describe('faijsWasmUrls', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('advertises only occt + manifold + the sketch solver, never brepkit', () => {
    // The viewer's BREP chain runs on OCCT; @faicad/faijs-viewer never binds a
    // brepkit kernel. Pin this so neither a brepkit url nor a brepkit CDN asset
    // can creep back into the app.
    const urls = faijsWasmUrls()
    expect(Object.keys(urls)).toEqual(['occtUrl', 'manifoldUrl', 'planegcsUrl'])
    expect(urls).not.toHaveProperty('brepkitUrl')
    expect(JSON.stringify(urls)).not.toContain('brepkit')
  })

  it('resolves every engine wasm from local bundled assets, never a CDN', () => {
    // Regression for: `Aborted(both async and sync fetching of the wasm
    // failed)` when opening a .fai.js. jsDelivr is unreachable on many
    // networks, so a runtime CDN fetch can never be the only wasm source.
    const urls = faijsWasmUrls()
    for (const [key, url] of Object.entries(urls)) {
      expect(url, key).toMatch(/^\/wasm\/faijs\/[a-z-]+\.wasm$/)
      expect(url, key).not.toContain('cdn.jsdelivr.net')
      expect(url, key).not.toContain('https://')
      expect(url, key).not.toContain('brepkit')
    }
  })

  it('ships wasm binaries that are byte-identical to the installed engine packages', () => {
    // A CDN version pin can drift away from the JS glue Vite bundles (e.g. a
    // 5.6.0 wasm against 5.17.1 glue). Copying from node_modules keeps both
    // sides in lockstep; this test pins that contract for every install.
    const root = path.resolve(__dirname, '../../..')
    const pairs = [
      ['occtUrl', 'occt-wasm.wasm', 'node_modules/occt-wasm/dist/occt-wasm.wasm'],
      ['manifoldUrl', 'manifold.wasm', 'node_modules/manifold-3d/manifold.wasm'],
      ['planegcsUrl', 'planegcs.wasm', 'node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm'],
    ] as const
    const urls = faijsWasmUrls()

    for (const [key, fileName, source] of pairs) {
      const shipped = path.resolve(root, 'src/renderer/public/wasm/faijs', fileName)
      const installed = path.resolve(root, source)
      expect(urls[key], key).toBe(`/wasm/faijs/${fileName}`)
      expect(readFileSync(shipped).byteLength, `${fileName} is a real binary`).toBeGreaterThan(0)
      expect(readFileSync(shipped).equals(readFileSync(installed)), `${fileName} matches ${source}`).toBe(true)
    }
  })

  it('emits absolute urls in the app so Worker-loaded wasm resolves correctly', () => {
    // manifold/SDF run in a Web Worker; a root-relative path there resolves
    // against the worker's blob: URL, not the app origin. The base below is
    // the exact production document URL (electron/main/index.ts).
    vi.stubGlobal('window', { location: { href: 'faicad-viewer://local/out/renderer/index.html' } })
    const urls = faijsWasmUrls()
    expect(urls.occtUrl).toBe('faicad-viewer://local/wasm/faijs/occt-wasm.wasm')
    expect(urls.manifoldUrl).toBe('faicad-viewer://local/wasm/faijs/manifold.wasm')
    expect(urls.planegcsUrl).toBe('faicad-viewer://local/wasm/faijs/planegcs.wasm')
  })

  it('still honours an explicit host override', () => {
    vi.stubGlobal('window', {
      location: { href: 'faicad-viewer://local/out/renderer/index.html' },
      __FAIJS_WASM__: { occt: 'file:///tmp/override-occt.wasm' },
    })
    const urls = faijsWasmUrls()
    expect(urls.occtUrl).toBe('file:///tmp/override-occt.wasm')
    expect(urls.manifoldUrl).toBe('faicad-viewer://local/wasm/faijs/manifold.wasm')
  })
})