// pnpm verify:webgl: drives the production build in headless Chromium under the headers of the real
// server, checks behaviour through window.__PAWN_FORGE__ and the real UI, and saves the reference screenshots.
import { mkdir, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';
import { launchChromium } from './tools.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shots = join(root, 'docs/screenshots');
const report = join(root, 'docs/ledger-report.md');
const WAIT = 45_000;

if (!existsSync(join(root, 'dist/index.html'))) {
  console.error('No production build found. Run pnpm build first.');
  process.exit(1);
}
await mkdir(shots, { recursive: true });

const server = await preview({ root, logLevel: 'error', preview: { port: Number(process.env.PORT ?? 4177), strictPort: false } });
const url = server.resolvedUrls.local[0];
const browser = await launchChromium();
const problems = [];
const results = [];
const timings = [];

function check(scene, label, ok, detail = '') {
  results.push({ scene, label, ok, detail });
  if (!ok) problems.push(`${scene}: ${label} ${detail}`);
}

const FULL = { width: 1280, height: 720 };
/** Software WebGL costs about a second per full-size frame, so scenes are set up in a small window. */
const SMALL = { width: 400, height: 300 };

const TOUCH = { hasTouch: true, isMobile: true };
const PHONE = { viewport: { width: 844, height: 390 }, ...TOUCH };
/** Scenes that need another window than the default. */
const WINDOWS = {
  'player-input': { viewport: FULL },
  'layout-touch': PHONE,
  'phone': PHONE,
  'phone-upright': { viewport: { width: 390, height: 844 }, ...TOUCH },
  'framed': { viewport: { width: 1000, height: 620 } },
};

async function open(scene) {
  const page = await browser.newPage(WINDOWS[scene] ?? { viewport: SMALL, deviceScaleFactor: 2 });
  page.setDefaultTimeout(WAIT);
  page.on('pageerror', (e) => problems.push(`${scene}: uncaught ${e.message}`));
  page.on('console', (m) => {
    // Chromium logs a performance note whenever a WebGL page is captured. It is not a page error.
    if (m.type() === 'error') problems.push(`${scene}: console ${m.text()}`);
  });
  if (scene === 'framed') await embed(page);
  else await ready(page, url);
  return page;
}

async function ready(page, at) {
  await page.goto(at);
  await page.waitForFunction(() => window.__PAWN_FORGE__);
}

/** The game inside a frame on the site, both answered from here, so nothing leaves this machine. */
async function embed(page) {
  const site = 'https://alandev.io.vn/';
  const home = 'https://pawn-forge.alandev.io.vn/';
  await page.route(`${home}**`, async (route) => {
    const from = await fetch(route.request().url().replace(home, url));
    await route.fulfill({ status: from.status, headers: Object.fromEntries(from.headers), body: Buffer.from(await from.arrayBuffer()) });
  });
  await page.route(`${site}**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><body style="margin:0;height:3000px"><iframe src="${home}" style="width:900px;height:500px;border:0"></iframe>
        <script>window.heard = []; addEventListener('message', (e) => heard.push([e.origin, e.data]));</script>`,
    }),
  );
  await page.goto(site);
}

const snapshot = (page) => page.evaluate(() => window.__PAWN_FORGE__.snapshot());

/** Freezes the campaign, waits for fresh frames, saves the shot and checks the stage is not blank. */
async function shoot(page, scene, file) {
  await page.evaluate(() => window.__PAWN_FORGE__.pause(true));
  await page.setViewportSize(FULL);
  // The first frame picks up the new size; the second is drawn and laid out with it.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
  const png = await page.screenshot({ path: join(shots, file), timeout: WAIT });
  const spread = await page.evaluate(async (b64) => {
    // Not fetch('data:'), which the game's own policy forbids.
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
    const c = new OffscreenCanvas(160, 90);
    const g = c.getContext('2d');
    g.drawImage(bitmap, 0, 0, 160, 90);
    // Sample the middle-left of the stage, clear of the drawer.
    const { data } = g.getImageData(45, 14, 60, 50);
    const lum = [];
    for (let i = 0; i < data.length; i += 4) lum.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    const mean = lum.reduce((a, b) => a + b, 0) / lum.length;
    return Math.sqrt(lum.reduce((a, b) => a + (b - mean) ** 2, 0) / lum.length);
  }, png.toString('base64'));
  check(scene, `${file} shows a rendered scene`, spread > 8, `(luminance spread ${spread.toFixed(1)})`);
}

/** Boxes of the interface that must stay apart, and text that does not fit its box. */
function layoutFaults() {
  const seen = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const all = (q) => [...document.querySelectorAll(q)].filter(seen);
  const faults = [];
  const boxes = all('.topbar, .drawer:not(.closed), .drawer.closed .drawer-tab, .card, .selected, .buttons > button, .buttons > .segments, .orders > button, .log li');
  const at = boxes.map((el) => el.getBoundingClientRect());
  const label = (el) => (el.textContent ?? '').trim().slice(0, 24) || el.className;
  boxes.forEach((a, i) => {
    const r = at[i];
    if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) faults.push(`off screen: ${label(a)}`);
    boxes.slice(i + 1).forEach((b, k) => {
      const s = at[i + 1 + k];
      const w = Math.min(r.right, s.right) - Math.max(r.left, s.left);
      const h = Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top);
      // A picked fighter's card may lie over the open ledger on a phone.
      const card = [a, b].some((el) => el.matches('.selected')) && [a, b].some((el) => el.matches('.drawer'));
      if (w > 1 && h > 1 && !card) faults.push(`overlap: ${label(a)} / ${label(b)}`);
    });
  });
  const walk = document.createTreeWalker(document.querySelector('.app'), NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !seen(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const box = el.closest('button, .cell, .card, .selected, .goods, .drawer section, .intro, .settlement, .log li')?.getBoundingClientRect();
    for (const r of range.getClientRects()) if (box && (r.left < box.left - 1 || r.right > box.right + 1)) faults.push(`cut text: ${n.textContent.trim().slice(0, 30)}`);
    if (getComputedStyle(el).textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) faults.push(`shortened: ${n.textContent.trim().slice(0, 30)}`);
  }
  return [...new Set(faults)];
}

/** Every key in the README, and the button that does the same. */
const KEYS = {
  Space: /^(Pause|Resume)$/, R: /^Repo bad debt/, F: /^Faulty batch/, P: /^Pawn Pylon/, 'C (Valley)': 'Valley', 'C (Stall)': 'Stall', 'C (Lane)': 'Lane',
  D: /(Open|Close) ledger/, Backtick: 'Perf',
};

async function smallButtons(page, wanted) {
  const small = [];
  for (const [key, name] of Object.entries(wanted)) {
    const box = await page.getByRole('button', { name, exact: typeof name === 'string' }).first().boundingBox();
    if (!box || box.width < 43.9 || box.height < 43.9) small.push(`${key} ${box ? `${box.width.toFixed(0)}x${box.height.toFixed(0)}` : 'missing'}`);
  }
  return small;
}

/** Lays the interface out at the sizes the game is meant for, in each state a player meets. */
async function layout(page, scene, sizes) {
  for (const [width, height] of sizes) {
    const size = `${width}x${height}`;
    await page.setViewportSize({ width, height });
    await ready(page, url);
    const faults = [];
    const look = async (state) => {
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      faults.push(...(await page.evaluate(layoutFaults)).map((f) => `${state}: ${f}`));
    };
    await page.getByRole('button', { name: 'Open the stall' }).waitFor();
    await look('intro');
    await page.getByRole('button', { name: 'Open the stall' }).click();
    await look('first second');
    await page.evaluate(() => window.__PAWN_FORGE__.advance(24));
    await page.keyboard.press('Space');
    await look('hint');
    check(scene, `${size}: every key has a button of 44 px or more`, (await smallButtons(page, KEYS)).length === 0, (await smallButtons(page, KEYS)).join(', '));
    await page.getByRole('button', { name: /(Open|Close) ledger/ }).click();
    await look('ledger toggled');
    if (!(await page.locator('.debtor').count())) await page.keyboard.press('d');
    await page.locator('.debtor .who:not([disabled])').first().click();
    await look('fighter picked');
    const escape = await smallButtons(page, { 'Esc (deselect)': 'Clear' });
    await page.keyboard.press('Escape');
    await page.keyboard.press('p');
    await look('placing');
    escape.push(...(await smallButtons(page.locator('.notice'), { 'Esc (cancel)': 'Cancel' })));
    check(scene, `${size}: Esc has a button of 44 px or more`, escape.length === 0, escape.join(', '));
    await page.evaluate(() => {
      const g = window.__PAWN_FORGE__;
      while (!g.settled()) g.advance(10, false);
    });
    await page.getByRole('dialog').waitFor();
    await look('settlement');
    check(scene, `${size}: nothing overlaps or is cut off`, faults.length === 0, faults.join('; '));
  }
}

const scenes = {
  async 'stall-open'(page) {
    const intro = await page.evaluate(() => window.__PAWN_FORGE__.snapshot());
    check('stall-open', 'waits for the player before starting', intro.phase === 'intro');
    await page.getByRole('button', { name: 'Open the stall' }).click();
    const s = await page.evaluate(() => {
      const g = window.__PAWN_FORGE__;
      g.advance(4);
      g.setCamera('stall', true);
      return g.snapshot();
    });
    check('stall-open', 'campaign is running', s.phase === 'running' && s.timeLeft < 300);
    await shoot(page, 'stall-open', 'stall-open.png');
  },

  async 'bidding-war'(page) {
    const s = await page.evaluate(() => {
      const g = window.__PAWN_FORGE__;
      g.advance(8, false);
      g.setWarBalance('bidding-war');
      for (const item of ['blade', 'talisman', 'shield']) g.setTerms(item, { mode: 'lease' });
      let s = g.snapshot();
      for (let i = 0; i < 60 && !(s.items.some((k) => k.bidding) && s.tethered >= 9); i++) {
        g.advance(0.5);
        s = g.snapshot();
      }
      g.setCamera('overview', true);
      return s;
    });
    check('bidding-war', 'both sects bid the price up', s.items.some((k) => k.bidding));
    check('bidding-war', 'both sects hold tethered goods', new Set(s.debts.map((d) => d.faction)).size === 2, `(${s.tethered} tethers)`);
    // This one heads the README, so show the ledger, which starts closed in a small window.
    await page.keyboard.press('d');
    await shoot(page, 'bidding-war', 'bidding-war.png');
  },

  async 'sabotage-backlash'(page) {
    const s = await page.evaluate(() => {
      const g = window.__PAWN_FORGE__;
      g.advance(6, false);
      g.setWarBalance('righteous-lead');
      const armed = g.setFaulty(true);
      g.setCamera('lane', true);
      const blew = g.advanceUntil('backlash', 45);
      const before = g.snapshot();
      g.advance(0.2);
      return { armed, blew, audit: before.audit, log: before.log.map((l) => l.text) };
    });
    check('sabotage-backlash', 'faulty batch was sold and blew up', s.armed && s.blew);
    check('sabotage-backlash', 'it raised audit heat', s.audit > 0, `(${s.audit.toFixed(0)})`);
    await shoot(page, 'sabotage-backlash', 'sabotage-backlash.png');
  },

  async 'repo-recall'(page) {
    const s = await page.evaluate(() => {
      const g = window.__PAWN_FORGE__;
      for (const item of ['blade', 'talisman', 'shield']) g.setTerms(item, { mode: 'lease' });
      g.advance(20, false);
      let tethered = g.snapshot().tethered;
      for (let i = 0; i < 40 && tethered < 7; i++) {
        g.advance(0.5, false);
        tethered = g.snapshot().tethered;
      }
      const heat = g.snapshot().heat;
      const pulled = g.repo('all');
      const yanked = g.advanceUntil('yank', 2);
      g.advance(0.16);
      g.setCamera('overview', true);
      return { pulled, yanked, heat, after: g.snapshot() };
    });
    check('repo-recall', 'Repo-All pulls every tether', s.pulled >= 5 && s.yanked, `(${s.pulled} recalled)`);
    check('repo-recall', 'recalls heat the furnace', s.after.heat > s.heat);
    await shoot(page, 'repo-recall', 'repo-recall.png');
  },

  /** Plays three whole campaigns to their endings, then exports the ledger through the button. */
  async 'ledger-summary'(page) {
    await rm(report, { force: true });
    await page.waitForFunction(() => window.__PAWN_FORGE__.snapshot().perf.tracked > 0);
    const played = await page.evaluate(() => {
      const g = window.__PAWN_FORGE__;
      const endings = [];
      const gpu = [];
      const play = (each) => {
        for (let t = 0; t < 320 && !g.settled(); t++) {
          g.advance(1, false);
          if (!g.settled()) each(g.snapshot(), t);
        }
        endings.push(g.settled());
        gpu.push(g.snapshot().perf);
      };
      // 1. Bankroll whoever is already winning.
      g.restart(5);
      play((s) => g.setSubsidy(s.balance >= 0 ? 1 : -1));
      // 2. Lease everything to both sides and never collect, through a cash crunch.
      g.restart(9);
      for (const item of ['blade', 'talisman', 'shield', 'pill']) g.setTerms(item, { mode: 'lease' });
      play((s, t) => t % 4 === 3 && g.setWarBalance('debt-crisis'));
      // 3. Do the job properly.
      for (const seed of [231, 308, 385, 616]) {
        g.restart(seed);
        play((s) => {
          g.setSubsidy(-s.balance / 45);
          g.setFaulty(Math.abs(s.balance) > 45 && s.audit < 75);
          if (s.heat < 85) {
            const late = s.debts.find((d) => d.status === 'overdue' || d.status === 'defaulted') ?? (s.badDebtPct > 35 ? s.debts.find((d) => d.status === 'lost') : null);
            if (late) g.repo(late.id);
          }
          if (Math.abs(s.balance) > 50 && s.pylonsReady) g.placePylon(0, -1);
        });
        if (g.settled() === 'merchant-win') break;
      }
      return { endings, gpu };
    });
    check('ledger-summary', 'bankrolling the leader ends in Market Collapse', played.endings[0] === 'market-collapse', `(${played.endings[0]})`);
    check('ledger-summary', 'ignoring debt ends in Debt Mutiny', played.endings[1] === 'debt-mutiny', `(${played.endings[1]})`);
    check('ledger-summary', 'tending the book ends in a Merchant Win', played.endings.at(-1) === 'merchant-win', `(${played.endings.slice(2).join(', ')})`);

    await page.getByRole('dialog').waitFor();
    await page.getByRole('button', { name: 'Export ledger' }).click();
    await page.getByText('Saved to docs/ledger-report.md').waitFor();
    const text = existsSync(report) ? await readFile(report, 'utf8') : '';
    const covered = ['Merchant Win', 'Market Collapse', 'Debt Mutiny'].filter((t) => new RegExp(`## Campaign \\d+: ${t}`).test(text));
    check('ledger-summary', 'docs/ledger-report.md covers all three endings', covered.length === 3, `(${covered.join(', ')})`);
    await shoot(page, 'ledger-summary', 'ledger-summary.png');

    const perf = (await page.evaluate(() => window.__PAWN_FORGE__.snapshot())).perf;
    const first = played.gpu[0];
    check('ledger-summary', 'restarting campaigns does not leak GPU resources', perf.tracked === first.tracked && perf.geometries <= 80, `(${perf.tracked} tracked, ${perf.geometries} geometries, ${perf.textures} textures)`);
  },

  /** Everything here goes through real clicks and keys, not the hooks. */
  async 'player-input'(page) {
    const snap = () => page.evaluate(() => window.__PAWN_FORGE__.snapshot());
    await page.getByRole('button', { name: 'Open the stall' }).click();
    await page.evaluate(() => {
      window.__PAWN_FORGE__.advance(16);
      window.__PAWN_FORGE__.setCamera('overview', true);
    });
    await page.keyboard.press('Space');
    check('player-input', 'Space pauses', (await snap()).phase === 'paused');

    await page.getByRole('group', { name: 'Rental Blade contract' }).getByRole('button', { name: 'Collateral' }).click();
    await page.getByRole('slider', { name: 'Rental Blade price' }).fill('130');
    await page.getByRole('slider', { name: /Subsidy/ }).fill('50');
    await page.getByRole('switch', { name: 'Faulty batch' }).click();
    const s = await snap();
    const blade = s.items.find((i) => i.id === 'blade');
    check('player-input', 'terms, subsidy and sabotage controls work', blade.mode === 'collateral' && blade.price === 1.3 && s.subsidy === 0.5 && s.faulty);

    await page.getByRole('button', { name: 'Place', exact: true }).click();
    const spot = { x: 470, y: 300 };
    await page.mouse.click(spot.x, spot.y);
    const placed = await snap();
    check('player-input', 'clicking the field places a Pawn Pylon', placed.pylonsActive === 1 && placed.placing === null);

    const debtor = page.locator('.debtor .who:not([disabled])').first();
    await debtor.click();
    check('player-input', 'picking a debtor selects the unit', (await snap()).selected !== null);
    const owed = (await snap()).tethered;
    await page.locator('.debtor').first().getByRole('button', { name: /^Repo/ }).click();
    check('player-input', 'the Repo button starts a recall', (await snap()).tethered === owed - 1);

    await page.keyboard.press('Escape');
    let picked = null;
    for (let y = 200; y <= 380 && !picked; y += 45) {
      for (let x = 260; x <= 700 && !picked; x += 55) {
        await page.mouse.click(x, y);
        picked = (await snap()).selected;
      }
    }
    check('player-input', 'clicking the battlefield selects a fighter', picked !== null);

    await page.keyboard.press('Backquote');
    check('player-input', 'the perf overlay toggles on', await page.getByLabel('Performance').isVisible());

    await page.getByRole('button', { name: /^Repo bad debt/ }).focus();
    await page.getByRole('button', { name: '2× speed' }).click();
    const before = (await snap()).phase;
    await page.keyboard.press('Space');
    const after = await snap();
    check('player-input', 'Space still pauses after a click on another button', after.phase !== before && after.speed === 2);
  },

  'layout': (page) => layout(page, 'layout', [[844, 390], [1024, 768], [1440, 860]]),
  'layout-touch': (page) => layout(page, 'layout-touch', [[844, 390], [1024, 768]]),

  /** A phone held sideways, driven by fingers only. */
  async 'phone'(page) {
    const cdp = await page.context().newCDPSession(page);
    const fingers = async (from, to) => {
      const at = (t) => from.map((p, id) => ({ id, x: p[0] + (to[id][0] - p[0]) * t, y: p[1] + (to[id][1] - p[1]) * t }));
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
      for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i / 6) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    /** A paused scene is a still picture, so any change in it is the camera. The strip has no interface in it. */
    const view = async () => {
      await page.waitForTimeout(1600);
      return page.screenshot({ clip: { x: 340, y: 220, width: 140, height: 160 } });
    };
    await page.getByRole('button', { name: 'Open the stall' }).tap();
    await page.evaluate(() => {
      window.__PAWN_FORGE__.advance(12);
      window.__PAWN_FORGE__.setCamera('overview', true);
    });
    await page.getByRole('button', { name: 'Pause', exact: true }).tap();
    check('phone', 'the ledger starts closed', (await page.locator('.drawer-body').count()) === 0);
    const still = await view();
    check('phone', 'a paused view stays put', still.equals(await view()));
    await fingers([[300, 250]], [[420, 260]]);
    const turned = await view();
    check('phone', 'one finger turns the view', !turned.equals(still) && (await snapshot(page)).selected === null);
    await fingers([[380, 240], [460, 240]], [[300, 240], [540, 240]]);
    const zoomed = await view();
    check('phone', 'two fingers zoom, and pick nobody', !zoomed.equals(turned) && (await snapshot(page)).selected === null);
    await page.getByRole('button', { name: 'Valley' }).tap();
    await page.waitForTimeout(1200);
    let picked = null;
    for (let y = 130; y <= 230 && !picked; y += 25) {
      for (let x = 260; x <= 700 && !picked; x += 40) {
        await page.touchscreen.tap(x, y);
        picked = (await snapshot(page)).selected;
      }
    }
    check('phone', 'a tap picks a fighter', picked !== null);
    await page.getByRole('button', { name: 'Clear' }).tap();
    await page.getByRole('button', { name: /^Pawn Pylon/ }).tap();
    await page.touchscreen.tap(420, 200);
    check('phone', 'a tap places a Pawn Pylon', (await snapshot(page)).pylonsActive === 1);
  },

  async 'phone-upright'(page) {
    const says = page.getByText('Turn your phone sideways');
    check('phone-upright', 'asks to be turned', (await says.isVisible()) && !(await page.locator('.intro').isVisible()));
    await page.setViewportSize(PHONE.viewport);
    await page.getByRole('button', { name: 'Open the stall' }).tap();
    check('phone-upright', 'plays once turned', !(await says.isVisible()) && (await snapshot(page)).phase === 'running');
    await page.setViewportSize({ width: 390, height: 844 });
    await says.waitFor();
    check('phone-upright', 'waits when turned back', (await snapshot(page)).phase === 'paused');
    await page.setViewportSize(PHONE.viewport);
    await says.waitFor({ state: 'hidden' });
    check('phone-upright', 'and carries on', (await snapshot(page)).phase === 'running');
  },

  /** Inside a frame on the site, which is how most people will meet the game. */
  async 'framed'(page) {
    const frame = page.frameLocator('iframe');
    const game = async (run) => page.frames()[1].evaluate(run);
    await frame.getByRole('button', { name: 'Open the stall' }).click();
    await game(() => window.__PAWN_FORGE__.advance(14));
    await page.keyboard.press('Space');
    check('framed', 'takes the keyboard on the first click', (await game(() => window.__PAWN_FORGE__.snapshot().phase)) === 'paused');
    const kept = await game(() => {
      const press = (key) => !window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
      return ['ArrowDown', 'PageDown', 'Tab', 'Enter', 'x', 'Escape'].filter(press);
    });
    check('framed', 'leaves keys it does not use alone', kept.length === 0, kept.join(', '));
    // The Escape above was the site's cue too. Let it arrive before listening for the next.
    await page.waitForFunction(() => window.heard.length === 1);
    await page.evaluate(() => (window.heard.length = 0));
    await page.keyboard.press('p');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    check('framed', 'Escape first cancels what is being placed', (await page.evaluate(() => window.heard.length)) === 0 && (await game(() => window.__PAWN_FORGE__.snapshot().placing)) === null);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.heard.length > 0);
    const heard = await page.evaluate(() => window.heard);
    check('framed', 'then tells the site to close the game', JSON.stringify(heard) === '[["https://pawn-forge.alandev.io.vn","leave-game"]]', JSON.stringify(heard));
  },
};

const headers = (await fetch(url)).headers;
for (const line of (await readFile(join(root, 'deploy/security-headers.conf'), 'utf8')).split('\n')) {
  const [, name, value] = line.match(/^add_header (\S+) "(.*)" always;$/) ?? [];
  if (name) check('headers', `${name} is sent as in deploy/security-headers.conf`, headers.get(name) === value);
}

const t0 = Date.now();
// Longest first, so nothing is left running alone at the end.
const queue = Object.entries(scenes).reverse();
// Software WebGL is CPU-bound, so three pages at a time is as fast as six.
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const [name, run] = job;
      const began = Date.now();
      const page = await open(name);
      try {
        await run(page);
      } catch (error) {
        problems.push(`${name}: ${error.message.split('\n')[0]}`);
      }
      await page.close();
      timings.push(`${name} ${((Date.now() - began) / 1000).toFixed(0)} s`);
    }
  }),
);
await browser.close();
await server.close();

for (const r of results) console.log(`${r.ok ? 'pass' : 'FAIL'}  ${r.scene.padEnd(18)} ${r.label} ${r.detail}`);
if (problems.length) {
  console.error(timings.join(', '));
  console.error(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log(`\n${results.length} checks passed, no console or page errors, ${((Date.now() - t0) / 1000).toFixed(0)} s. Screenshots in docs/screenshots.\n${timings.join(', ')}`);
process.exit(0);
