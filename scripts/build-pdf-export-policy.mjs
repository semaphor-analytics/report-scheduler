#!/usr/bin/env node
// Bundles react-semaphor's shared PDF policy
// (`react-semaphor/format-utils/pdf-export-policy`: the PDF capacity contract
// and the fast path's own request cap) into
// pdf-generation/lib/generated/pdf-export-policy.js (ignored by git).
//
// --source=package|workspace|auto: see scripts/react-semaphor-source.mjs.
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { reactSemaphorSource, schedulerRoot } from './react-semaphor-source.mjs';

const root = schedulerRoot;
const { source, alias: sourceAlias } = reactSemaphorSource();
const alias = sourceAlias('react-semaphor/format-utils/pdf-export-policy');

await build({
  entryPoints: [resolve(root, 'scripts/pdf-export-policy-entry.mjs')],
  outfile: resolve(root, 'pdf-generation/lib/generated/pdf-export-policy.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  treeShaking: true,
  logLevel: 'warning',
  alias,
});
console.log(`Built the PDF policy adapter from the ${source}.`);
