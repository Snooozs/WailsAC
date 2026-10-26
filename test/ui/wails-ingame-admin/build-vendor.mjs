// Bundles the panel's real globe engine for this mockup, so the globe looks exactly like the panel.
// Run from the repo root: node test/ui/wails-ingame-admin/build-vendor.mjs
// The output in vendor/ is generated and not committed. Serve the repo root (python -m http.server) to view.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const web = path.join(repo, 'Panel/apps/web');
const require = createRequire(import.meta.url);
const esbuild = require(path.join(repo, 'node_modules/esbuild'));

const PUBLIC = '/Panel/apps/web/public';

const panelPaths = {
  name: 'panel-paths',
  setup(build) {
    build.onResolve({ filter: /^@\// }, (args) => build.resolve(`./${args.path.slice(2)}`, { resolveDir: web, kind: args.kind }));
    build.onResolve({ filter: /^@wails\/types$/ }, () => ({ path: path.join(repo, 'Panel/packages/types/src/index.ts') }));
    build.onResolve({ filter: /^maplibre-gl$/ }, () => ({ path: 'maplibre-gl', namespace: 'global-maplibre' }));
    build.onLoad({ filter: /.*/, namespace: 'global-maplibre' }, () => ({ contents: 'export default globalThis.maplibregl;', loader: 'js' }));
    build.onLoad({ filter: /lib[\\/]globe[\\/]countries\.ts$/ }, async (args) => {
      const source = await readFile(args.path, 'utf8');
      return {
        contents: source.replaceAll('"/globe/countries.geojson"', `"${PUBLIC}/globe/countries.geojson"`).replaceAll('`/globe/flags/', `\`${PUBLIC}/globe/flags/`),
        loader: 'ts',
      };
    });
  },
};

const entry = `
  export { GlobeEngine } from '@/lib/globe/engine';
  export { timeAgo } from '@/lib/globe/feed';
  export { countryName } from '@/lib/globe/countries';
`;

await esbuild.build({
  stdin: { contents: entry, resolveDir: web, loader: 'ts' },
  bundle: true,
  format: 'iife',
  globalName: 'WailsPanel',
  minify: true,
  target: 'es2022',
  outfile: path.join(here, 'vendor/panel-engines.js'),
  plugins: [panelPaths],
  logLevel: 'info',
});
