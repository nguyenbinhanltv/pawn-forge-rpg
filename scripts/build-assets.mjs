// pnpm assets:build — runs the headless Blender export and checks what came out.
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { findBlender, probe } from './tools.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'scripts/blender/build_assets.py');
const out = join(root, 'public/assets');

const blender = findBlender();
if (!blender) {
  if (existsSync(join(out, 'manifest.json'))) {
    console.warn('Blender not found: keeping the .glb files already in public/assets.');
    console.warn('To rebuild them, install Blender, set BLENDER_BIN, or `pip install bpy`.');
    process.exit(0);
  }
  console.error('Blender not found and public/assets has not been built. Install Blender, set BLENDER_BIN, or `pip install bpy`.');
  process.exit(1);
}

console.log(`Using ${blender.version} (${blender.kind}: ${blender.bin})`);
const args =
  blender.kind === 'cli'
    ? ['--background', '--factory-startup', '--python-exit-code', '1', '--python', script, '--', '--out', out]
    : [script, '--out', out];
const run = spawnSync(blender.bin, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const log = `${run.stdout ?? ''}${run.stderr ?? ''}`;
if (run.status !== 0) {
  console.error(log);
  console.error(`Blender exited with status ${run.status}`);
  process.exit(1);
}
console.log(log.split('\n').filter((l) => l.startsWith('[assets]')).join('\n'));

const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
const files = Object.values(manifest.assets).map((a) => a.file);
const missing = files.filter((f) => !existsSync(join(out, f)));
if (files.length !== 5 || missing.length) {
  console.error(`Manifest is incomplete. Listed: ${files.join(', ')}. Missing: ${missing.join(', ') || 'none'}`);
  process.exit(1);
}

if (probe('gltf-transform')) {
  const exec = promisify(execFile);
  const results = await Promise.all(
    files.map((f) => exec('gltf-transform', ['validate', join(out, f)]).then((r) => r.stdout, (e) => `${e.stdout}${e.stderr}`)),
  );
  const bad = results.filter((text) => !text.includes('No errors found'));
  if (bad.length) {
    console.error(bad.join('\n'));
    process.exit(1);
  }
  console.log(`gltf-transform validate: ${files.length} files clean`);
} else {
  console.log('gltf-transform not installed: skipping optional validation');
}
