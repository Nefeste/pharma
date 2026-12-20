import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function handoverPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('#now [data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'handover-' + name + '.png'), animations: 'disabled' });
  const save = () => page.evaluate(() => window.__game.client.save());
  const check = (pass, reason) => { if (!pass) throw new Error(reason); };
  const shift = () => page.evaluate(() => {
    const g = window.__game;
    if (g.store.get().letters.open) g.actions.toggleLetters();
    if (g.store.get().morning.open) g.actions.closeMorning(false);
    g.actions.showShift(0);
  });
  try {
    await steps(page, {}).seats(['director']);
    await page.locator('[data-test=letter]').waitFor();
    await page.click('.letters .close');
    await page.setViewportSize({ width: 1280, height: 720 });
    await shift();
    await ui('watch-tab-review').press('Enter');
    await ui('watch-pass').first().press('Enter');
    await ui('watch-passed').waitFor();
    const state = JSON.parse(await save());
    check(state.tests.Q10.transfer.by === 'player', 'Передача не записана');
    await page.evaluate(() => window.__game.client.command({ kind: 'advance', seconds: 7200 }));
    await page.waitForFunction(() => window.__game.store.get().t >= 637200);
    await shift();
    await ui('watch-tab-room').press('Enter');
    await ui('watch-room').waitFor();
    const before = await save();
    check(await ui('watch-reading').first().getAttribute('data-state') === 'missing', 'Нет пропуска');
    check(await ui('watch-reading').count() === 2, 'Чужие замеры');
    await shot('ru');
    await ui('watch-room-open').press('Enter');
    await page.waitForFunction(() => document.activeElement?.id === 'card-title');
    await page.keyboard.press('Escape');
    await ui('watch-tab-review').press('Enter');
    await ui('watch-accepted').waitFor();
    await shot('review');
    await ui('watch-batch').first().press('Enter');
    await page.locator('#dossier [data-test=dossier-transfers]').waitFor();
    await page.locator('#dossier .close').press('Enter');
    check(await save() === before, 'Чтение изменило завод');

    // Подводим к сроку только запись обучения, затем загружаем через обычный клиент.
    const snap = JSON.parse(before);
    const record = Object.values(snap.people.E4.train)[0];
    const { y, m, d } = snap.start;
    record.until = Date.UTC(y, m - 1, d) / 86400000 + Math.floor(snap.t / 86400) + 1;
    const error = await page.evaluate(data => window.__game.client.load(data), JSON.stringify(snap));
    if (error) throw new Error(error);
    await shift();
    await ui('watch-tab-due').press('Enter');
    await ui('watch-person').first().press('Enter');
    await page.locator('[data-test=card-train]').waitFor();
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      window.__game.actions.setLang('en');
      window.__game.actions.setContrast(true);
    });
    await ui('watch-due').getByText(/Valid through/).first().waitFor();
    check(!/[а-яё]/i.test(await ui('watch-due').innerText()), 'Не переведено');
    await shot('en');
    check(await page.locator('.handover, .handover-row').evaluateAll(els => els.every(e => e.scrollWidth <= e.clientWidth + 1)), 'Ширина');
    ok('Приём смены, пропуск показаний, карточки, передача, досье и срок допуска');
  } catch (e) {
    console.error(e);
    await shot('error');
    fail(String(e));
  } finally {
    await ctx.close();
  }
}
