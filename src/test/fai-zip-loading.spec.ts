/**
 * E2E tests for the `.fai.zip` project loader — Playwright + Electron.
 *
 * Two fixtures cover the two execution classes of the viewer's lib loader:
 *  - PlatformOps.fai.zip: built-in `cad` ops only (no dynamic libraries);
 *  - GearLib.fai.zip:     imports `@faicad/faijs-gears` and calls
 *                         `spurGear(...)` — the library is loaded lazily at
 *                         execution time through `libs.versions` (+esm CDN
 *                         pins, see formatLoaders.ts). Every @faicad/*
 *                         package is allowed by default, no whitelist.
 *
 * Both must open in the real renderer, execute against the real wasm engine
 * (OCCT/manifold shipped locally in public/wasm/faijs/, no runtime CDN), and
 * produce visible meshes without any page/console error.
 */
import { test, expect, _electron, ElectronApplication, Page } from '@playwright/test'
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  getElectronLaunchArgs,
  getElectronPath,
  createUserDataDir,
  cleanupUserDataDir,
  createErrorGuard,
} from './utils'
import { isSoftwareGpu } from './gpu-utils'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FIXTURES_DIR = path.join(__dirname, 'fixtures')

const FAI_FIXTURES: { name: string; file: string }[] = [
  { name: 'PlatformOps.fai.zip (built-in cad ops)', file: 'PlatformOps.fai.zip' },
  { name: 'GearLib.fai.zip (dynamic @faicad/faijs-gears)', file: 'GearLib.fai.zip' },
]

/**
 * Wait for ModelGroup to finish loading (replaces fixed timeouts).
 * On timeout, surface the store's current loading phase + renderer errors so
 * a slow wasm download is distinguishable from a genuine load failure.
 */
async function waitForLoadDone(page: Page, timeout = 180_000) {
  try {
    await page.waitForFunction(
      () => window.__modelStore?.getState().__loadingPhase === 'done',
      { timeout },
    )
  } catch (e) {
    const diag = await page.evaluate(() => {
      const st = (window as any).__modelStore?.getState()
      const errors = (window as any).__errors?.slice() ?? []
      return {
        phase: st?.__loadingPhase ?? '(no store)',
        errorMsg: st?.__error?.message ?? st?.error?.message ?? null,
        fileList: st?.files?.map((f: any) => f.fileName).join(', ') ?? '(no files)',
        windowErrors: errors.map((x: any) => x.message),
      }
    })
    throw new Error(
      `waitForLoadDone timeout (phase=${diag.phase}, error=${diag.errorMsg}, files=${diag.fileList}, windowErrors=${diag.windowErrors.join(' | ')})\n${String(e)}`,
      { cause: e },
    )
  }
}

/** Count meshes currently in the R3F scene. */
function countSceneMeshes(page: Page): Promise<number> {
  return page.evaluate(() => {
    const dev = (window as any).__r3f_dev
    if (!dev?.scene) return 0
    let count = 0
    dev.scene.traverse((obj: any) => {
      if (obj?.isMesh) count++
    })
    return count
  })
}

test.describe('3D Viewer - FAI project (.fai.zip) E2E', () => {
  let electronApp: ElectronApplication
  let userDataDir: string
  let isSwGpu = false

  test.beforeAll(async () => {
    userDataDir = createUserDataDir()
    electronApp = await _electron.launch({
      executablePath: getElectronPath(),
      args: getElectronLaunchArgs(),
      env: { ...process.env, E2E: '1' },
      userDataDir,
    })
    const page = await electronApp.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.locator('canvas').first().waitFor({ state: 'attached', timeout: 20000 })
    isSwGpu = isSoftwareGpu()
  })

  test.afterAll(async () => {
    if (electronApp) {
      try { await electronApp.close() } catch { /* may hang on CI */ }
    }
    cleanupUserDataDir(userDataDir)
  })

  for (const fixture of FAI_FIXTURES) {
    test(`loads ${fixture.name}`, async () => {
      test.setTimeout(150_000)
      const window = await electronApp.firstWindow()
      test.skip(isSwGpu, 'FAI/wasm loading may be unstable on software GPU')
      const guard = createErrorGuard(window)

      await window.evaluate(() => {
        window.__modelStore?.getState().reset()
      })

      const fileBuffer = readFileSync(path.join(FIXTURES_DIR, fixture.file))
      await window.locator('input[type="file"]').setInputFiles({
        name: fixture.file,
        mimeType: 'application/octet-stream',
        buffer: fileBuffer,
      })

      // fai.zip execution initializes the locally bundled OCCT/manifold wasm
      // (21 MB kernel), so the load can take a while.
      await waitForLoadDone(window, 120_000)
      await guard.assertNoErrors()

      const meshCount = await countSceneMeshes(window)
      console.log(`[test] ${fixture.file}: scene mesh count = ${meshCount}`)
      expect(meshCount).toBeGreaterThan(0)
    })
  }
})
