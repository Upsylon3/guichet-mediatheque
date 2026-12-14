// Recette autonome d’accessibilité : défauts corrigés après l’audit du 14 décembre 2026.
const { test, before, after } = require('node:test');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
let server, origin, browser;
before(async () => {
  server = spawn('python', [
    'scripts/serve-dev.py',
    '--config',
    'dev/config.json',
    '--port',
    '0',
  ]);
  origin = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(Error('Serveur non démarré')), 10000);
    server.stdout.on('data', (c) => {
      output += c;
      const m = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[0]);
      }
    });
    server.on('error', reject);
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : {}),
  });
});
after(async () => {
  await browser?.close();
  server?.kill();
});

// Démonstration au 14 novembre 2026, dans le thème demandé.
async function open(viewport, theme = 'light') {
  const context = await browser.newContext({ viewport });
  await context.addInitScript((t) => localStorage.setItem('guichet-theme', t), theme);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.setFixedTime(new Date('2026-11-14T12:00:00+01:00'));
  await page.goto(origin + '/');
  await page.locator('#sidebar').waitFor();
  return { page, errors };
}
async function closeDialog(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
}

test('Calendrier : le nom de chaque jour commence par le numéro affiché', async () => {
  const { page, errors } = await open({ width: 1280, height: 800 });
  try {
    for (const tab of ['vid', 'soc', 'ani']) {
      await page.locator(`[data-tab=${tab}]`).click();
      const days = await page.locator('#calendar .day').evaluateAll((list) =>
        list.map((b) => ({
          number: b.firstChild.textContent.trim(),
          name: b.getAttribute('aria-label'),
          summaries: [...b.querySelectorAll('small')].map((s) => s.textContent),
        })),
      );
      assert.equal(days.length, 30, tab);
      for (const day of days) {
        // Texte affiché d’abord et dans l’ordre, puis le mois et le jour de la semaine.
        const shown = [day.number, ...day.summaries].join(' · ');
        assert.ok(day.name.startsWith(shown + (day.summaries.length ? ' · ' : ' ')), `${tab} : ${day.name}`);
        assert.match(day.name, / novembre 2026, (lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)$/);
      }
      assert.ok(
        days.some((d) => d.summaries.length),
        `${tab} : au moins un jour porte un résumé`,
      );
    }
    // La commande vocale et le lecteur d’écran trouvent le jour par son numéro.
    await page.getByRole('button', { name: /^14 · .* · novembre 2026, samedi$/ }).click();
    assert.equal(
      await page.locator('#calendar [aria-pressed=true]').getAttribute('data-date'),
      '2026-11-14',
    );
    assert.deepEqual(errors, []);
  } finally {
    await page.context().close();
  }
});

test('Statistiques : le tableau défilant se parcourt au clavier', async () => {
  const { page, errors } = await open({ width: 360, height: 800 });
  try {
    await page.locator('#role').selectOption('Administrateur');
    await page.locator('[data-tab=stats]').click();
    await page.locator('#statsTable table').waitFor();
    const wrap = page.locator('#statsTable');
    assert.ok(
      await wrap.evaluate((w) => w.scrollWidth > w.clientWidth),
      'le tableau déborde à 360 px',
    );
    assert.equal(await wrap.getAttribute('role'), 'region');
    assert.equal(await wrap.getAttribute('aria-label'), 'Tableau des statistiques');
    // Tabulation depuis le dernier bouton du filtre, puis défilement à la flèche.
    await page.locator('#exportStats').focus();
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'statsTable');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.getElementById('statsTable').scrollLeft > 0);
    // Un agent ne garde pas d’arrêt de tabulation vide.
    await page.locator('#role').selectOption('Agent');
    assert.equal(await wrap.getAttribute('tabindex'), null);
    assert.equal(await wrap.getAttribute('role'), null);
    assert.deepEqual(errors, []);
  } finally {
    await page.context().close();
  }
});

test('Fenêtres de saisie sans défilement horizontal à 320 px', async () => {
  const { page, errors } = await open({ width: 320, height: 640 });
  try {
    await page.locator('#role').selectOption('Administrateur');
    for (const [tab, opener] of [
      ['ani', '#quickRegister'],
      ['ani', '#new'],
      ['vid', '#addvideo'],
      ['users', '#createUser'],
    ]) {
      await page.locator(`nav [data-tab=${tab}]`).click();
      if (opener === '#new') await page.locator('#calendar .today').click();
      await page.locator(opener).click();
      await page.locator('dialog[open]').waitFor();
      const overflow = await page.evaluate(() => {
        const dialog = document.querySelector('dialog[open]'),
          right = dialog.getBoundingClientRect().right;
        return {
          dialog: dialog.scrollWidth - dialog.clientWidth,
          page: document.documentElement.scrollWidth - innerWidth,
          outside: [...dialog.querySelectorAll('*')]
            .filter((e) => e.getBoundingClientRect().right > right + 1)
            .map((e) => e.tagName.toLowerCase() + (e.name ? `[${e.name}]` : '')),
        };
      });
      assert.deepEqual(overflow, { dialog: 0, page: 0, outside: [] }, opener);
      await closeDialog(page);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.context().close();
  }
});

test('Contour des champs contrasté (3:1) en modes clair et sombre', async () => {
  // Rapport de contraste de chaque contour de champ visible avec le fond qui l’entoure.
  const measure = (page) =>
    page.evaluate(() => {
      const rgb = (c) => c.match(/[\d.]+/g).map(Number);
      const luminance = ([r, g, b]) =>
        [r, g, b]
          .map((v) => v / 255)
          .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
          .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const behind = (el) => {
        for (let e = el.parentElement; e; e = e.parentElement) {
          const c = rgb(getComputedStyle(e).backgroundColor);
          if (c.length < 4 || c[3] === 1) return c;
        }
        return [255, 255, 255];
      };
      const fields = [
        ...document.querySelectorAll(
          'input:not([type=checkbox]):not([type=radio]):not([type=hidden]), select, textarea',
        ),
      ].filter((f) => f.checkVisibility());
      return fields.map((f) => {
        const [a, b] = [luminance(rgb(getComputedStyle(f).borderTopColor)), luminance(behind(f))].sort(
          (x, y) => y - x,
        );
        return { field: f.name || f.id, ratio: (a + 0.05) / (b + 0.05) };
      });
    });
  for (const theme of ['light', 'dark']) {
    const { page, errors } = await open({ width: 1280, height: 800 }, theme);
    try {
      const results = [];
      await page.locator('[data-tab=soc]').click();
      results.push(...(await measure(page)));
      await page.locator('[data-tab=vid]').click();
      await page.locator('#addvideo').click();
      results.push(...(await measure(page)));
      await closeDialog(page);
      await page.locator('[data-tab=users]').click();
      await page.locator('#createUser').click();
      results.push(...(await measure(page)));
      await closeDialog(page);
      await page.goto(origin + '/dev/index.html');
      await page.locator('#login').waitFor();
      // Champs de l’accès administrateur, affichés sans tenter de connexion.
      await page.locator('#adminLoginFields').evaluate((f) => (f.hidden = false));
      await page.locator('#adminLoginFields input').first().waitFor();
      results.push(...(await measure(page)));
      assert.ok(results.length > 15, `${theme} : ${results.length} champs mesurés`);
      const weak = results.filter((r) => r.ratio < 3).map((r) => `${r.field} ${r.ratio.toFixed(2)}`);
      assert.deepEqual(weak, [], theme);
      assert.deepEqual(errors, []);
    } finally {
      await page.context().close();
    }
  }
});
