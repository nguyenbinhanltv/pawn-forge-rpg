// pnpm verify:webgl — drives the production build in headless Chromium, checks behaviour through
// window.__PAWN_FORGE__ and the real UI, and saves the reference screenshots.
import { mkdir, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shots = join(root, 'docs/screenshots');
const report = join(root, 'docs/ledger-report.md');
const WAIT = 45_000;

if (!existsSync(join(root, 'dist/index.html'))) {
  console.error('No production build found. Run pnpm build first.');
  process.exit(1);
}
await mkdir(shots, { recursive: true });

const server = await preview({ root, logLevel: 'error', preview: { port: 4177, strictPort: false } });
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch();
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

async function open(scene, live) {
  const page = await browser.newPage({ viewport: live ? FULL : SMALL, deviceScaleFactor: live ? 1 : 2 });
  page.setDefaultTimeout(WAIT);
  page.on('pageerror', (e) => problems.push(`${scene}: uncaught ${e.message}`));
  page.on('console', (m) => {
    // Chromium logs a performance note whenever a WebGL page is captured. It is not a page error.
    if (m.type() === 'error') problems.push(`${scene}: console ${m.text()}`);
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__PAWN_FORGE__);
  await page.getByRole('button', { name: 'Open the stall' }).waitFor();
  return page;
}

/** Freezes the campaign, waits for fresh frames, saves the shot and checks the stage is not blank. */
async function shoot(page, scene, file) {
  await page.evaluate(() => window.__PAWN_FORGE__.pause(true));
  await page.setViewportSize(FULL);
  // The first frame picks up the new size; the second is drawn and laid out with it.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
  const png = await page.screenshot({ path: join(shots, file), timeout: WAIT });
  const spread = await page.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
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
  },
};

const t0 = Date.now();
// Longest first, so nothing is left running alone at the end.
const queue = Object.entries(scenes).reverse();
// Software WebGL is CPU-bound, so three pages at a time is as fast as six.
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const [name, run] = job;
      const began = Date.now();
      const page = await open(name, name === 'player-input');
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
