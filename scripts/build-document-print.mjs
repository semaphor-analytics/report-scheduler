#!/usr/bin/env node
// Bundles react-semaphor's Document print contract
// (`react-semaphor/format-utils`, its `document-print` module) into
// pdf-generation/lib/generated/document-print.js (ignored by git).
//
// --source=package|workspace|auto: see scripts/react-semaphor-source.mjs.
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { reactSemaphorSource, schedulerRoot } from './react-semaphor-source.mjs';

const root = schedulerRoot;
const { source, alias: sourceAlias } = reactSemaphorSource();
const alias = sourceAlias('react-semaphor/format-utils', 'src/shared/format-utils/document-print.ts');

await build({
  entryPoints: [resolve(root, 'scripts/document-print-entry.mjs')],
  outfile: resolve(root, 'pdf-generation/lib/generated/document-print.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  treeShaking: true,
  logLevel: 'warning',
  alias,
});
console.log(`Built the Document print adapter from the ${source}.`);
