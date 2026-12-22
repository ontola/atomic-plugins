// @wc-ignore-file
/**
 * Builds the Syncables drive app to one ES module, `dist/ui.js`: the string an
 * install flow stores as the App's `plugin-source`.
 *
 *   node integrations/syncables/app/build.mjs [--outfile path]
 *
 * Needs an atomic-server checkout's `browser/` beside `integrations/` (see
 * AGENTS.md), for esbuild, and `pnpm install --frozen-lockfile` in
 * integrations/syncables/ for the npm `syncables` (pinned in package.json) that
 * `syncables/browser` resolves to.
 * No code splitting and no CSS file: "a plugin in the drive is one module".
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const path = relative => fileURLToPath(new URL(relative, import.meta.url));

/** Bundles in memory; writes only when `outfile` is given. */
export async function build({ outfile } = {}) {
  const require = createRequire(path('../../../browser/package.json'));
  const esbuild = require('esbuild');
  const result = await esbuild.build({
    entryPoints: [path('src/main.ts')],
    // esbuild's `// path` comments are relative to this, so pin it to the
    // repository root: the bytes (and the catalog's integrity hash for them)
    // must not depend on the directory the build was started from.
    absWorkingDir: path('../../..'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    splitting: false,
    legalComments: 'none',
    // Every drive app is minified (AGENTS.md, "Bundle size"). Syncables embeds no
    // CSS of its own, so there is no stylesheet to minify separately.
    minify: true,
    write: false,
    // `readSelection` with runtime schemas is not in a published syncables
    // release yet: bundle this repository's source, as tests run it.
    alias: { 'syncables/browser': path('../../../syncables/src/browser.ts') },
    outfile: outfile ?? path('dist/ui.js'),
    logLevel: 'silent',
  });
  const text = result.outputFiles[0].text;

  if (outfile) {
    mkdirSync(dirname(outfile), { recursive: true });
    writeFileSync(outfile, text);
  }

  return {
    text,
    bytes: Buffer.byteLength(text),
    sha256: createHash('sha256').update(text).digest('hex'),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--outfile');
  const outfile = at > 0 ? process.argv[at + 1] : path('dist/ui.js');
  const out = await build({ outfile });
  console.info(`${outfile}: ${out.bytes} bytes, sha256 ${out.sha256}`);
}
