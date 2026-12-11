#!/usr/bin/env node
// Bundles react-semaphor's export file contracts from format-utils into
// pdf-generation/lib/generated/ (ignored by git). pdf-generation has no
// react-semaphor dependency, so this is how it shares them:
//   csv-file.js       the CSV file contract (the BOM, quoting and record
//                     separators every delivered CSV uses) and the export file
//                     format owner (names, content types and storage of CSV
//                     and Excel artifacts);
//   rendered-file.js  the rendered file contract (PDF, PNG and zip names and
//                     content types, the image size and scale rule; PNG
//                     exports SPEC §2.1 to §2.3).
//
// --source=package|workspace|auto: see scripts/react-semaphor-source.mjs.
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { reactSemaphorSource, schedulerRoot } from './react-semaphor-source.mjs';

const root = schedulerRoot;
const { source, alias: sourceAlias } = reactSemaphorSource();
const alias = sourceAlias('react-semaphor/format-utils', 'src/shared/format-utils/exporters/index.ts');

for (const adapter of ['csv-file', 'rendered-file']) {
  await build({
    entryPoints: [resolve(root, `scripts/${adapter}-entry.mjs`)],
    outfile: resolve(root, `pdf-generation/lib/generated/${adapter}.js`),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    treeShaking: true,
    logLevel: 'warning',
    alias,
  });
}
console.log(`Built the CSV and rendered file contract adapters from the ${source}.`);
