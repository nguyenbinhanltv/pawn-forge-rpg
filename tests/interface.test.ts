import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { Gestures } from '../src/game/engine/Gestures';
import { Simulation } from '../src/game/engine/Simulation';
import { renderLedgerReport } from '../src/game/ledgerReport';
import { escapeDoes, hintText, nextHint } from '../src/ui/guide';
import { securityHeaders } from '../vite.config';

const root = resolve(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

describe('gestures', () => {
  test('a press that hardly moves is a tap, and a thumb may wobble more than a mouse', () => {
    const g = new Gestures();
    g.down(1, 100, 100);
    expect(g.move(1, 103, 102)).toBeNull();
    expect(g.up(1)).toBe(true);
    g.down(1, 100, 100, true);
    expect(g.move(1, 109, 100)).toBeNull();
    expect(g.up(1)).toBe(true);
    g.down(1, 100, 100);
    expect(g.move(1, 109, 100)).not.toBeNull();
    expect(g.up(1)).toBe(false);
  });

  test('one pointer orbits by the distance it moved', () => {
    const g = new Gestures();
    g.down(1, 0, 0);
    expect(g.move(1, 20, 5)).toEqual({ t: 'orbit', dx: 20, dy: 5 });
    expect(g.move(1, 25, 5)).toEqual({ t: 'orbit', dx: 5, dy: 0 });
    expect(g.up(1)).toBe(false);
    expect(g.move(1, 40, 5)).toBeNull();
  });

  test('two fingers zoom in as they part, and neither counts as a tap', () => {
    const g = new Gestures();
    g.down(1, 100, 100, true);
    g.down(2, 200, 100, true);
    expect(g.move(2, 300, 100)).toEqual({ t: 'zoom', factor: 0.5 });
    expect(g.move(2, 200, 100)).toEqual({ t: 'zoom', factor: 2 });
    expect(g.up(2)).toBe(false);
    expect(g.up(1)).toBe(false);
  });

  test('a pointer the browser takes away is not a tap', () => {
    const g = new Gestures();
    g.down(1, 0, 0, true);
    g.cancel(1);
    expect(g.up(1)).toBe(false);
  });
});

describe('hints', () => {
  const fresh = { terms: false, subsidy: false, repo: false };

  test('start with the ledger, and give way to what is going wrong', () => {
    expect(nextHint({ tried: fresh, troubled: 0, balance: 0 })).toBe('terms');
    expect(nextHint({ tried: fresh, troubled: 0, balance: -30 })).toBe('subsidy');
    expect(nextHint({ tried: fresh, troubled: 2, balance: -30 })).toBe('repo');
  });

  test('are gone once each has been done', () => {
    expect(nextHint({ tried: { terms: true, subsidy: false, repo: false }, troubled: 0, balance: 5 })).toBeNull();
    expect(nextHint({ tried: { terms: true, subsidy: true, repo: true }, troubled: 4, balance: 90 })).toBeNull();
  });

  test('name the sect that is losing', () => {
    expect(hintText('subsidy', 40, true)).toContain('Demon Sect is losing');
    expect(hintText('subsidy', -40, false)).toContain('Righteous Sect is losing');
  });
});

describe('Escape', () => {
  test('backs out of one thing at a time, then leaves the frame', () => {
    const selected = { id: 1 } as never;
    expect(escapeDoes({ phase: 'running', placing: 'pylon', selected }, true)).toBe('cancel');
    expect(escapeDoes({ phase: 'paused', placing: null, selected }, true)).toBe('deselect');
    expect(escapeDoes({ phase: 'running', placing: null, selected: null }, true)).toBe('leave');
    expect(escapeDoes({ phase: 'ended', placing: null, selected }, true)).toBe('leave');
    expect(escapeDoes({ phase: 'running', placing: null, selected: null }, false)).toBeNull();
  });
});

describe('what a stranger gets', () => {
  test('is in English', () => {
    const files = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(20);
    const vietnamese = /[À-ỹ]/;
    // The multiplication sign sits among the accented letters.
    const found = files.filter((f) => vietnamese.test(read(join('src', f)).replaceAll('×', '')));
    expect(found).toEqual([]);
    expect(read('index.html')).toContain('<title>Pawn Forge</title>');
    expect(vietnamese.test(read('index.html'))).toBe(false);
  });

  test('includes a ledger under the name of the game', () => {
    const s = new Simulation(5);
    while (!s.ended) s.step();
    expect(renderLedgerReport([s.settlement!])).toMatch(/^# Pawn Forge: ledger report\n/);
  });

  test('includes the licence of everything the build ships', () => {
    const shipped = read('public/licenses.txt');
    const modules = join(root, 'node_modules');
    // scheduler comes with react-dom, next to it in pnpm's store.
    const scheduler = join(dirname(realpathSync(join(modules, 'react-dom'))), 'scheduler');
    const packages = [...['three', 'react', 'react-dom', '@fontsource/be-vietnam-pro', '@fontsource/grenze'].map((name) => join(modules, name)), scheduler];
    for (const at of packages) {
      const { version } = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8')) as { version: string };
      expect(shipped).toContain(version);
      expect(shipped).toContain(readFileSync(join(at, 'LICENSE'), 'utf8').trim());
    }
    expect(existsSync(join(root, 'LICENSE'))).toBe(true);
  });

  test('comes with a policy that allows no inline or evaluated code', () => {
    const headers = securityHeaders();
    expect(Object.keys(headers)).toEqual(['Content-Security-Policy', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy']);
    expect(headers['Content-Security-Policy']).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self' blob:; worker-src 'self' blob:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' https://alandev.io.vn",
    );
  });
});
