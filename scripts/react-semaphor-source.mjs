// Where the adapter builders read react-semaphor from: one decision per build.
//
//   --source=package    the installed react-semaphor; deploys use this.
//   --source=workspace  react-semaphor's source in the sibling semaphor-app
//                       checkout (packages/react-semaphor), for checking
//                       unreleased changes locally.
//   --source=auto       the workspace when that checkout is present, else the
//                       package; tests and local runs use this.
//
// The mode is decided once, from the package root, never per entry: an entry
// that moved fails the build instead of quietly falling back to npm while the
// other adapters build from source. Entry targets come from the workspace
// package's own `exports`.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const schedulerRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const workspacePackage = resolve(schedulerRoot, '../semaphor-app/packages/react-semaphor');

export function reactSemaphorSource(argv = process.argv) {
  const sourceArg = argv.find((arg) => arg.startsWith('--source='));
  const requested = sourceArg ? sourceArg.slice('--source='.length) : 'package';
  if (!['package', 'workspace', 'auto'].includes(requested)) {
    throw new Error(`Unknown --source "${requested}"; use package, workspace or auto.`);
  }
  const manifestPath = resolve(workspacePackage, 'package.json');
  const present = existsSync(manifestPath);
  const source = requested === 'auto' ? (present ? 'workspace' : 'package') : requested;
  if (source === 'workspace' && !present) throw new Error(`No react-semaphor workspace at ${workspacePackage}.`);
  const manifest = source === 'workspace' ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;

  /**
   * The esbuild alias for `specifier` in this mode: none for the package; in
   * the workspace, the file its `exports` name, or `file` (relative to the
   * package) where an adapter deliberately bundles a narrower module.
   */
  function alias(specifier, file) {
    if (source === 'package') return {};
    let target;
    if (file) {
      target = resolve(workspacePackage, file);
    } else {
      const subpath = `.${specifier.slice('react-semaphor'.length)}`;
      const exported = manifest.exports?.[subpath];
      if (typeof exported !== 'string') throw new Error(`react-semaphor exports no "${subpath}" (${specifier}).`);
      target = resolve(workspacePackage, exported);
    }
    if (!existsSync(target)) throw new Error(`${specifier}: ${target} does not exist in the workspace.`);
    return { [specifier]: target };
  }

  return { source, alias };
}
