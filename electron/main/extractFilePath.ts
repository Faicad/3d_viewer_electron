import { extname } from 'path'
import { ALL_EXTENSIONS } from '../../src/renderer/config/file-formats'

/**
 * On Windows, a double-clicked file path arrives as a process argv entry
 * (argv[0] is electron/exe, argv[1:] may contain file paths).
 *
 * Compound extensions such as `.fai.zip` / `.fai.js` are invisible to
 * `extname()`, which only returns the last suffix (`.zip` / `.js`). Match the
 * full lower-cased path against every registered extension first, then fall
 * back to the plain `extname()` check for single-suffix formats.
 */
export function extractFilePath(argv: string[]): string | null {
  const supported = new Set(ALL_EXTENSIONS)
  // Also support raw extensions without dot for argv matching
  const supportedNoDot = new Set(ALL_EXTENSIONS.map((e) => e.slice(1)))
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('-')) continue
    const lower = arg.toLowerCase()
    const ext = extname(arg).toLowerCase()
    if (ALL_EXTENSIONS.some((e) => lower.endsWith(e))) return arg
    if (supported.has(ext) || supportedNoDot.has(ext)) return arg
  }
  return null
}
