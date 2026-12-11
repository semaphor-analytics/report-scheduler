#!/usr/bin/env node
// Bundles react-semaphor's PDF table layout engine
// (`react-semaphor/format-utils/pdf-table-layout`) into
// pdf-generation/lib/generated/pdf-table-layout.js (ignored by git).
//
// --source=package|workspace|auto: see scripts/react-semaphor-source.mjs.
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { reactSemaphorSource, schedulerRoot } from './react-semaphor-source.mjs';

const root = schedulerRoot;
const { source, alias: sourceAlias } = reactSemaphorSource();
const alias = sourceAlias('react-semaphor/format-utils/pdf-table-layout');

await build({
  entryPoints: [resolve(root, 'scripts/pdf-table-layout-entry.mjs')],
  outfile: resolve(root, 'pdf-generation/lib/generated/pdf-table-layout.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  treeShaking: true,
  logLevel: 'warning',
  alias,
});
console.log(`Built the PDF table layout adapter from the ${source}.`);
