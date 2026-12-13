// Regenerate the guide/README screenshots in public/guide/, light and dark.
//
// Every surface is captured twice: `NN-name.png` (light) and `NN-name-dark.png`.
// Run the dev server first (`npm run dev`), then:
//
//   GUIDE_BACKUP=~/my-export.zip node scripts/capture-guide-shots.mjs [name ...]
//
// No pedal is needed. The page talks to a stand-in GP-200 (guide-shot-pedal.ts)
// that holds the patches of the backup: a ZIP made with EXPORT ALL, kept out of
// the repo. Only its first 34 banks are used, the ones the pedal ships with.
//
//   GUIDE_ORIGIN    the dev server, default http://localhost:5173
//   GUIDE_BROWSER   a Chromium-based browser to use instead of Playwright's own
//   GUIDE_GP180     a GP-180 .prst file for the GP-150/GP-180 page; skipped if unset
//   name ...        only shots whose name contains one of these, e.g. global-eq

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const ORIGIN = (process.env.GUIDE_ORIGIN ?? 'http://localhost:5173').replace(/\/$/, '');
const ROOT = process.cwd();
const OUT = join(ROOT, 'public/guide');
const BACKUP = process.env.GUIDE_BACKUP;
const GP180 = process.env.GUIDE_GP180;
const NAM_FILE = join(ROOT, 'tests/fixtures/nam/nam_core_a2.nam');
const only = process.argv.slice(2);

// All come out 2400 wide, and all but the info bar 1250 high. WIDE leaves the board at
// zoom 1: anything narrower shrinks the pedals to make the chain fit, which is correct
// behaviour and a poor photograph of it. SHEET and CLOSE are for side sheets and
// dialogs, where the text matters.
const WIDE = { viewport: { width: 1920, height: 1000 }, deviceScaleFactor: 1.25 };
const SHEET = { viewport: { width: 1680, height: 875 }, deviceScaleFactor: 10 / 7 };
const CLOSE = { viewport: { width: 1440, height: 750 }, deviceScaleFactor: 5 / 3 };
// The info bar shot is a crop of CLOSE: the bar and the first row of pedals, 2400x510.
const INFO_HEIGHT = 306;

const SET_LISTS = {
  v: 1,
  activeListId: 'friday',
  lists: [{
    id: 'friday',
    name: 'Friday gig',
    updatedAt: 0,
    entries: [[27, 'Scotland Kiss'], [8, '50s Plexi'], [5, 'Voodoo Child'], [14, 'Pure Clean'], [39, 'Classic 800'], [15, 'Love of God'], [40, 'Paradise City']]
      .map(([slot, name], i) => ({ id: `e${i}`, slot, name })),
  }],
  favourites: [[5, 'Voodoo Child'], [8, '50s Plexi'], [27, 'Scotland Kiss']].map(([slot, name]) => ({ slot, name })),
};

const results = [];
const wanted = (name) => only.length === 0 || only.some((part) => name.includes(part));

/** Capture one surface, logging rather than aborting the run when it fails. */
async function shot(page, theme, name, prepare, options = {}) {
  if (!wanted(name)) return;
  const file = `${name}${theme === 'dark' ? '-dark' : ''}`;
  try {
    await prepare();
    await page.waitForTimeout(options.settle ?? 500);
    const clip = options.clip ? await options.clip() : undefined;
    await page.screenshot({ path: join(OUT, `${file}.png`), clip });
    results.push(`  ok   ${file}`);
  } catch (error) {
    results.push(`  FAIL ${file}: ${error.message.split('\n')[0]}`);
  }
}

/** Close whatever dialog/drawer is open, so the next surface starts clean. */
async function closeOverlays(page) {
  for (let attempt = 0; attempt < 5; attempt++) {
    if ((await page.locator('[role="dialog"]').count()) === 0) return;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    // A half-made new order asks first.
    const discard = page.getByRole('button', { name: /^discard/i });
    if (await discard.count()) await discard.first().click();
  }
}

/** A page with the stand-in pedal plugged in. */
async function openPage(browser, theme, size) {
  const page = await browser.newPage(size);
  page.on('pageerror', (error) => console.log(`PAGEERROR(${theme}):`, error.message));
  await page.route('**/guide-backup.zip', (route) => route.fulfill({ body: readFileSync(BACKUP) }));
  await page.addInitScript(({ mode, setLists }) => {
    localStorage.setItem('gp200:theme', mode);
    localStorage.setItem('gp200-studio.looper.mode', 'simple');
    localStorage.setItem('gp200:setlists:v1', JSON.stringify(setLists));
    // index.html stamps data-theme before first paint; documentElement may not
    // exist yet this early, so only help it along when it does.
    if (document.documentElement) document.documentElement.dataset.theme = mode;
    let pedal;
    navigator.requestMIDIAccess = () => {
      pedal ??= import('/scripts/guide-shot-pedal.ts').then((m) => m.plugIn('/guide-backup.zip'));
      return pedal;
    };
  }, { mode: theme, setLists: SET_LISTS });
  return page;
}

async function connect(page) {
  await page.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /connect your gp-200/i }).click();
  await page.waitForURL('**/editor');
  // useBoardFit binary-searches the zoom from a ResizeObserver callback, so
  // the layout is still moving for a beat after the pedals change.
  await page.waitForTimeout(2500);
}

const dialog = (page) => page.getByRole('dialog').last();

async function openPatches(page) {
  await closeOverlays(page);
  await page.getByRole('button', { name: /^patches$/i }).first().click();
  // It reopens on the tab it was left on.
  await page.getByRole('tab', { name: /^patches$/i }).click();
  // The names are read from the pedal one by one.
  await page.waitForFunction(() => {
    const text = document.querySelector('[role=dialog]')?.textContent ?? '';
    return /Scotland Kiss/.test(text) && !/Loading names|syncing/.test(text);
  }, null, { timeout: 120_000 });
  await page.waitForTimeout(500);
}

const row = (page, slot) => dialog(page).locator(`.pp-row[data-slot="${slot}"]`);

/** The board and the deck's drawers, at full width. */
async function captureBoard(browser, theme) {
  const page = await openPage(browser, theme, WIDE);
  await page.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  await shot(page, theme, '01-landing', async () => {});
  await connect(page);

  await shot(page, theme, '02-editor-board', async () => {});

  await shot(page, theme, '03-effect-picker', async () => {
    await page.getByRole('button', { name: /^Change .* effect: mess dualv/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^hi-gain/i }).first().click();
  }, { settle: 700 });
  await closeOverlays(page);

  await shot(page, theme, '05-deck-fxloop', async () => {
    await page.getByRole('button', { name: /fx loop/i }).first().click();
  }, { settle: 700 });
  await closeOverlays(page);

  await shot(page, theme, '06-deck-exp', async () => {
    await page.getByRole('button', { name: /^settings$/i }).first().click();
    await page.waitForTimeout(400);
    await page.getByRole('tab', { name: /expression/i }).click();
  }, { settle: 700 });
  await closeOverlays(page);

  await shot(page, theme, '07-deck-ctrl', async () => {
    await page.getByRole('button', { name: /^settings$/i }).first().click();
    await page.waitForTimeout(400);
    await page.getByRole('tab', { name: 'Footswitches', exact: true }).click();
  }, { settle: 700 });
  await closeOverlays(page);

  await shot(page, theme, '11-drums', async () => {
    await page.getByRole('button', { name: /^drums$/i }).first().click();
  }, { settle: 700 });
  await closeOverlays(page);

  // Loop station last: recording two takes costs ~12s of wall clock.
  if (wanted('08-deck-loop') || wanted('12-loop-advanced')) {
    await page.getByRole('button', { name: /^loop$/i }).first().click();
    await page.waitForTimeout(1200);
    const enable = page.getByRole('button', { name: /enable audio in/i });
    if (await enable.count()) {
      await enable.click();
      await page.waitForTimeout(2000);
    }
    const rec = page.locator('[role="dialog"] button')
      .filter({ hasText: /RECORD|STOP|LISTENING|ARMED|ADD A TAKE/ }).first();
    await rec.click();
    await page.waitForTimeout(3200);
    await rec.click();
    await page.waitForTimeout(1500);
    await rec.click();
    await page.waitForTimeout(4200);
    await rec.click();
    await page.waitForTimeout(1800);
  }
  await shot(page, theme, '08-deck-loop', async () => {});
  await shot(page, theme, '12-loop-advanced', async () => {
    await page.getByRole('button', { name: /^advanced$/i }).click();
    await page.waitForTimeout(400);
    // Takes exist, so RECORD SETUP defaults shut; open it, since it is the
    // thing this face exists to show.
    const setup = page.locator('[role="dialog"] summary').filter({ hasText: /Record setup/i });
    if (await setup.count()) await setup.first().click();
  }, { settle: 700 });
  await page.close();
}

/** The info line of the pedal under the mouse, with the first row below it. */
async function captureInfoBar(browser, theme) {
  if (!wanted('04-info-bar-chain')) return;
  const page = await openPage(browser, theme, CLOSE);
  await connect(page);
  await shot(page, theme, '04-info-bar-chain', async () => {
    await page.getByText('MESS DUALV').first().hover();
  }, {
    clip: async () => {
      const info = await page.locator('.info-bar').boundingBox();
      return { x: 0, y: Math.floor(info.y), width: CLOSE.viewport.width, height: INFO_HEIGHT };
    },
  });
  await page.close();
}

/** Dialogs, closer up. */
async function captureDialogs(browser, theme) {
  const page = await openPage(browser, theme, CLOSE);
  await connect(page);

  await shot(page, theme, '13-global-eq', async () => {
    await page.getByRole('button', { name: /global eq/i }).first().click();
    await page.getByTestId('eq-graph').waitFor();
    await page.waitForTimeout(800);
    // Move one point, so the dashed "before" line is in the picture too.
    const dot = await page.getByRole('slider', { name: 'Band 3 point' }).locator('.dot').boundingBox();
    const from = [dot.x + dot.width / 2, dot.y + dot.height / 2];
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(from[0] + 30, from[1] - 45, { steps: 12 });
    await page.mouse.up();
    await page.locator('[data-status=confirmed]').waitFor();
  });
  await closeOverlays(page);

  await shot(page, theme, '14-footswitch-actions', async () => {
    await page.getByRole('button', { name: /^settings$/i }).first().click();
    await page.getByRole('tab', { name: 'Footswitch actions' }).click();
    await page.getByText(/The pedal is in/).waitFor();
  });
  await closeOverlays(page);

  await page.close();
}

/** The patch manager and what it opens. */
async function capturePatches(browser, theme) {
  const page = await openPage(browser, theme, SHEET);
  await connect(page);

  await shot(page, theme, '10-patch-manager', async () => {
    await openPatches(page);
    await row(page, 27).scrollIntoViewIfNeeded();
    await row(page, 27).click();
  });

  await shot(page, theme, '09-export-dialog', async () => {
    await openPatches(page);
    await page.getByRole('button', { name: /export \.prst/i }).click();
  }, { settle: 700 });

  await shot(page, theme, '15-rearrange', async () => {
    await openPatches(page);
    await row(page, 11).click();
    await row(page, 12).click({ modifiers: ['Shift'] });
    for (let i = 0; i < 3; i++) await dialog(page).getByRole('button', { name: '▲ UP' }).click();
    await row(page, 9).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  });
  await closeOverlays(page);

  await shot(page, theme, '16-restore-backup', async () => {
    await openPatches(page);
    await dialog(page).locator('input[type=file][accept=".zip"]').setInputFiles(BACKUP);
    await page.getByRole('button', { name: /^WRITE / }).waitFor();
  });
  // The question stays until it is answered, also after closing the sheet.
  const cancel = page.getByRole('alertdialog').getByRole('button', { name: /^cancel$/i });
  if (await cancel.count()) await cancel.click();
  await closeOverlays(page);

  await shot(page, theme, '17-find-by-gear', async () => {
    await openPatches(page);
    await dialog(page).getByPlaceholder(/Search patches/).fill('plexi');
  }, { settle: 1500 });

  await shot(page, theme, '19-set-list', async () => {
    await openPatches(page);
    await page.getByRole('tab', { name: /set lists/i }).click();
  }, { settle: 800 });

  await shot(page, theme, '20-set-list-stage', async () => {
    if (!wanted('19-set-list')) {
      await openPatches(page);
      await page.getByRole('tab', { name: /set lists/i }).click();
    }
    await dialog(page).getByRole('button', { name: /^stage/i }).click();
  }, { settle: 800 });
  const exitStage = page.getByRole('button', { name: /^exit stage$/i });
  if (await exitStage.count()) await exitStage.click();
  await closeOverlays(page);

  await shot(page, theme, '21-load-ir', async () => {
    await openPatches(page);
    await dialog(page).getByRole('button', { name: /load ir from wav/i }).click();
    await dialog(page).locator('input[type=file]').setInputFiles({ name: '412 V30 edge.wav', mimeType: 'audio/wav', buffer: cabinetWav() });
    await dialog(page).getByText(/what will be written/i).waitFor();
  }, { settle: 1200 });
  await closeOverlays(page);

  await shot(page, theme, '22-import-nam', async () => {
    await openPatches(page);
    await dialog(page).getByRole('button', { name: /^import nam/i }).click();
    await dialog(page).locator('input[type=file]').setInputFiles(NAM_FILE);
    await dialog(page).getByRole('region', { name: 'Listen' }).waitFor({ timeout: 240_000 });
  }, { settle: 1200 });
  await closeOverlays(page);

  await shot(page, theme, '23-match-loudness', async () => {
    await openPatches(page);
    await row(page, 8).click();
    await row(page, 12).click({ modifiers: ['Shift'] });
    await dialog(page).getByRole('button', { name: /match loudness/i }).click();
    await dialog(page).getByRole('button', { name: 'CONNECT AUDIO' }).click();
    await dialog(page).getByText(/Listening to/).waitFor();
    await dialog(page).getByRole('button', { name: /^START/ }).click();
    await dialog(page).getByRole('button', { name: 'APPLY' }).waitFor({ timeout: 240_000 });
  }, { settle: 800 });
  await page.close();
}

/** The User IR and SnapTone lists need the extra height to show more than two names. */
async function captureToneSlots(browser, theme) {
  if (!wanted('18-irs-and-snaptones')) return;
  const page = await openPage(browser, theme, WIDE);
  await connect(page);
  await shot(page, theme, '18-irs-and-snaptones', async () => {
    await openPatches(page);
    await dialog(page).getByRole('button', { name: /user irs/i }).click();
    await dialog(page).getByText('Plexi Crunch').waitFor();
  });
  await page.close();
}

/** The separate page for the smaller pedals. */
async function captureGp180(browser, theme) {
  if (!GP180 || !wanted('24-gp150-gp180')) return;
  const page = await openPage(browser, theme, WIDE);
  await shot(page, theme, '24-gp150-gp180', async () => {
    await page.goto(`${ORIGIN}/gp150-gp180`, { waitUntil: 'networkidle' });
    await page.getByLabel('Model').selectOption('gp180');
    await page.locator('input[type=file]').first().setInputFiles(GP180);
    await page.getByLabel('Patch name').waitFor();
  }, { settle: 1200 });
  await page.close();
}

/** A made-up cabinet response: a low resonance, a presence peak and a fast decay. */
function cabinetWav() {
  const rate = 44100;
  const length = 2048;
  const wav = Buffer.alloc(44 + length * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + length * 2, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(length * 2, 40);
  for (let n = 0; n < length; n++) {
    const t = n / rate;
    const tone = (hz, amp, decay) => amp * Math.exp(-t * decay) * Math.sin(2 * Math.PI * hz * t);
    const sample = tone(110, 0.16, 190) + tone(420, 0.1, 700) + tone(2700, 0.45, 2600) + tone(3900, 0.3, 4200);
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), 44 + n * 2);
  }
  return wav;
}

if (!BACKUP || !existsSync(BACKUP)) {
  console.error('Set GUIDE_BACKUP to a ZIP made with EXPORT ALL in the patch manager.');
  process.exit(1);
}
const browser = await chromium.launch({
  executablePath: process.env.GUIDE_BROWSER,
  args: ['--autoplay-policy=no-user-gesture-required'],
});
for (const theme of ['light', 'dark']) {
  results.push(`${theme}:`);
  await captureBoard(browser, theme);
  await captureInfoBar(browser, theme);
  await captureDialogs(browser, theme);
  await capturePatches(browser, theme);
  await captureToneSlots(browser, theme);
  await captureGp180(browser, theme);
}
await browser.close();
console.log(results.join('\n'));

// Derive the AVIF/WebP variants the guide actually serves. Chained here rather
// than left as a separate manual step, so a re-capture can never leave stale
// derivatives sitting next to fresh PNGs.
console.log('\nOptimizing…');
await import('./optimize-guide-shots.mjs');
