import { describe, it, expect } from 'vitest'
import { extname } from 'path'
import { extractFilePath } from './extractFilePath'
import { ALL_EXTENSIONS } from '../../src/renderer/config/file-formats'

const exe = 'C:\\app\\3d-viewer.exe'

/**
 * Regression for double-click / command-line file association. `extractFilePath`
 * decides whether an argv entry is a model file, so a compound extension that
 * is not matched means the viewer silently opens an empty window.
 */
describe('extractFilePath (CLI / double-click file association)', () => {
  it('recognizes a bare .fai.js single-script model', () => {
    const p = 'C:\\models\\Box.fai.js'
    expect(extractFilePath([exe, p])).toBe(p)
  })

  it('recognizes a .fai.zip project container', () => {
    const p = 'C:\\models\\assembly.fai.zip'
    expect(extractFilePath([exe, p])).toBe(p)
  })

  it('pins the root cause: extname() only sees the last suffix of a compound name', () => {
    // If this ever stops being '.js', the endsWith() branch below is no longer
    // needed and the test should be revisited — not silently deleted.
    expect(extname('C:\\models\\Box.fai.js')).toBe('.js')
    expect(extname('C:\\models\\assembly.fai.zip')).toBe('.zip')
    // '.js' / '.zip' alone are deliberately NOT registered as model formats,
    // so the old extname-only path could not have matched them.
    expect(ALL_EXTENSIONS).toContain('.fai.js')
    expect(ALL_EXTENSIONS).toContain('.fai.zip')
    expect(ALL_EXTENSIONS).not.toContain('.js')
  })

  it('recognizes single-suffix formats and is case-insensitive', () => {
    const stl = 'C:\\models\\bracket.STL'
    expect(extractFilePath([exe, stl])).toBe(stl)
    const fai = 'C:\\models\\MODEL.FAI.JS'
    expect(extractFilePath([exe, fai])).toBe(fai)
  })

  it('skips flags, keeps scanning later argv entries', () => {
    const p = 'C:\\models\\gear.fai.js'
    expect(extractFilePath([exe, '--no-sandbox', '--enable-logging', p])).toBe(p)
  })

  it('returns null when no argv entry is a supported file', () => {
    expect(extractFilePath([exe, '--no-sandbox'])).toBeNull()
    expect(extractFilePath([exe, 'C:\\models\\notes.txt'])).toBeNull()
    expect(extractFilePath([exe])).toBeNull()
  })

  it('never treats argv[0] (the exe itself) as a file', () => {
    expect(extractFilePath([exe])).toBeNull()
    // A path that happens to look like a model must still be skipped at index 0.
    expect(extractFilePath(['C:\\models\\Box.fai.js'])).toBeNull()
  })
})
