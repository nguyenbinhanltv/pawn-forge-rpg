// Reports which tools are available. Missing optional tools are logged, never fatal.
import { findBlender, probe } from './tools.mjs';

const rows = [];
const add = (name, value, needed) => rows.push({ name, value, needed });

add('Node.js', process.version, 'everything');
add('pnpm', probe('pnpm'), 'scripts and installs');
const blender = findBlender();
add('Blender', blender && `${blender.version} (${blender.kind}: ${blender.bin})`, 'pnpm assets:build (built .glb files are committed)');
add('gltf-transform', probe('gltf-transform'), 'optional .glb validation');

let webgl = null;
try {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  webgl = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : null;
  });
  add('Chromium', browser.version(), 'pnpm verify:webgl');
  await browser.close();
} catch (error) {
  add('Chromium', null, `pnpm verify:webgl (${String(error.message).split('\n')[0]})`);
}
add('Headless WebGL2', webgl, 'pnpm verify:webgl');

for (const { name, value, needed } of rows) {
  console.log(`${value ? 'ok     ' : 'missing'}  ${name.padEnd(16)} ${value ?? `needed for ${needed}`}`);
}
