// Shared tool discovery for check-env and build-assets.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

export function probe(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000 });
  if (r.error || r.status !== 0) return null;
  return (r.stdout || r.stderr).trim().split('\n')[0];
}

/** Playwright's own Chromium, or the Chrome on this machine when that is not installed. */
export async function launchChromium() {
  const { chromium } = await import('playwright');
  // Without this, a headless Mac draws WebGL on the CPU.
  const args = process.platform === 'darwin' ? ['--use-angle=metal'] : [];
  return chromium.launch({ args }).catch((error) =>
    chromium.launch({ channel: 'chrome', args }).catch(() => {
      throw error;
    }),
  );
}

const BLENDER_CANDIDATES = [
  process.env.BLENDER_BIN,
  'blender',
  '/Applications/Blender.app/Contents/MacOS/Blender',
  '/snap/bin/blender',
  'C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe',
  'C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe',
];

/** Finds the Blender CLI, or a Python that can `import bpy` (pip install bpy). */
export function findBlender() {
  for (const bin of BLENDER_CANDIDATES) {
    if (!bin || (/[\\/]/.test(bin) && !existsSync(bin))) continue;
    const version = probe(bin);
    if (version) return { kind: 'cli', bin, version };
  }
  for (const bin of [process.env.BPY_PYTHON, 'python3', 'python']) {
    if (!bin) continue;
    const version = probe(bin, ['-c', 'import bpy; print("bpy", bpy.app.version_string)']);
    if (version) return { kind: 'bpy', bin, version };
  }
  return null;
}
