/**
 * Copy the faijs engine wasm binaries from the installed npm packages into
 * the renderer's public assets.
 *
 * Opening a `.fai.js` / `.fai.zip` executes the model at runtime, which needs
 * the OCCT BREP kernel, the manifold mesh/CSG engine, and (for cad.sketch)
 * the planegcs constraint solver. Fetching them from a public CDN at runtime
 * fails outright on networks where that CDN is unreachable, and pinning a CDN
 * version separately from the installed JS glue risks loading a mismatched
 * wasm. Copying from the very packages Vite bundles keeps both sides in
 * lockstep and makes the viewer work offline.
 *
 * Sources are the top-level links pnpm creates for the packages that the
 * renderer build resolves; the destination is served locally by Vite in dev
 * and by the `faicad-viewer` protocol handler (asar) in production.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const destDir = path.resolve(rootDir, 'src/renderer/public/wasm/faijs');

const filesToCopy = [
  { src: 'node_modules/occt-wasm/dist/occt-wasm.wasm', dest: 'occt-wasm.wasm' },
  { src: 'node_modules/manifold-3d/manifold.wasm', dest: 'manifold.wasm' },
  { src: 'node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', dest: 'planegcs.wasm' },
];

const missing = filesToCopy.filter(({ src }) => !fs.existsSync(path.resolve(rootDir, src)));
if (missing.length > 0) {
  // Fail loudly: silently skipping is exactly how a viewer ends up aborting
  // at "both async and sync fetching of the wasm failed" on the user's desk.
  console.error('[copy-faijs-wasm] missing source wasm files:');
  for (const { src } of missing) console.error(`  ${src}`);
  console.error('[copy-faijs-wasm] run the package install first (occt-wasm / manifold-3d / @salusoft89/planegcs).');
  process.exit(1);
}

fs.mkdirSync(destDir, { recursive: true });

for (const { src, dest } of filesToCopy) {
  const from = path.resolve(rootDir, src);
  const to = path.join(destDir, dest);
  fs.copyFileSync(from, to);
  console.log(`[copy-faijs-wasm] Copied ${dest} (${fs.statSync(to).size} bytes)`);
}
