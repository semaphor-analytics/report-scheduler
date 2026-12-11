#!/usr/bin/env node
// Bundles react-semaphor's custom visual checks (`react-semaphor/extensions`,
// custom visuals Plan 1 Phase 4) into
// pdf-generation/lib/generated/extension-check.js (ignored by git): the
// audits and fix list rules for Node, and the viewers' sandbox host as a
// browser script the worker injects into the page it renders in.
//
// --source=package|workspace|auto: see scripts/react-semaphor-source.mjs.
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { reactSemaphorSource, schedulerRoot } from './react-semaphor-source.mjs';

const root = schedulerRoot;
const { source, alias: sourceAlias } = reactSemaphorSource();
const alias = sourceAlias('react-semaphor/extensions');
// The page only needs the runner and the host under it.
const runnerAlias = sourceAlias('react-semaphor/extensions', 'src/shared/extensions/check-runner.ts');

// The host for the page: one browser script, returned as text.
const runner = await build({
  entryPoints: [resolve(root, 'scripts/extension-check-runner-entry.mjs')],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  target: 'chrome120',
  treeShaking: true,
  minify: true,
  logLevel: 'warning',
  alias: runnerAlias,
});
const runnerScript = runner.outputFiles[0].text;

await build({
  entryPoints: [resolve(root, 'scripts/extension-check-entry.mjs')],
  outfile: resolve(root, 'pdf-generation/lib/generated/extension-check.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  treeShaking: true,
  logLevel: 'warning',
  alias,
  plugins: [
    {
      name: 'runner-script',
      setup(builder) {
        builder.onResolve({ filter: /^extension-check-runner-script$/ }, () => ({ path: 'runner', namespace: 'runner-script' }));
        builder.onLoad({ filter: /.*/, namespace: 'runner-script' }, () => ({
          contents: `export const RUNNER_SCRIPT = ${JSON.stringify(runnerScript)};`,
          loader: 'js',
        }));
      },
    },
  ],
});
console.log(`Built the custom visual checks from the ${source}.`);
