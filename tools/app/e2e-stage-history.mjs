// Серия с отклонениями на двух разных стадиях. Снимок сделан до появления истории.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function stageHistoryPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q });
  const ui = name => page.locator('#dossier [data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'stage-history-' + name + '.png'), animations: 'disabled' });
  const save = () => page.evaluate(() => window.__game.client.save());
  const check = (pass, reason) => { if (!pass) throw new Error(reason); };
  try {
    await steps(page, {}).seats(['director']);
    const json = readFileSync(new URL('../test/fixtures/save-v54.json', import.meta.url), 'utf8');
    const error = await page.evaluate(data => window.__game.client.load(data), json);
    if (error) throw new Error(error);
    await page.evaluate(() => {
      const g = window.__game;
      if (g.store.get().letters.open) g.actions.toggleLetters();
      if (g.store.get().morning.open) g.actions.closeMorning(false);
      g.actions.openDossier(2);
    });
    await ui('dossier-head').waitFor();
    const before = await save();
    const stage = page.locator('[data-test=dossier-stage][data-stage=compress]');
    const opener = stage.locator('[data-test=stage-history-open]');
    await ui('stage-jump').nth(5).press('Enter');
    await opener.focus();
    const scroll = await page.locator('#dossier').evaluate(el => el.scrollTop);
    await opener.press('Enter');
    await ui('dev-what').waitFor();
    check(await ui('history-log').locator('[data-event=ipc]').count() === 13, 'Потеряны точки контроля');
    check(await ui('dev-none').isDisabled() && await ui('dev-reject').isDisabled(), 'Открыто расследование');
    await ui('history-important').press('Enter');
    check(await ui('history-log').locator('[data-event=ipc]').count() === 5, 'Отбор измерений');
    check((await ui('history-link').allInnerTexts()).every(x => x.endsWith('0002')), 'Смешаны отклонения');
    await shot('ru');
    await ui('history-capa').press('Enter');
    check(await page.evaluate(() => document.activeElement?.id === 'history-capa'), 'Переход к CAPA');
    await ui('history-assess').press('Enter');
    check(await page.evaluate(() => document.activeElement?.id === 'history-assess'), 'Переход к оценке');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.dataset.test === 'stage-history-open');
    check(Math.abs(await page.locator('#dossier').evaluate(el => el.scrollTop) - scroll) < 2, 'Сместилась исходная строка');
    await ui('dossier-devs').locator('button').first().press('Enter');
    await ui('dev-what').waitFor();
    check((await ui('history-review').innerText()).includes('0001'), 'Открыта другая запись');
    await ui('history-back').press('Enter');
    await opener.press('Enter');
    await ui('dev-what').waitFor();
    await page.evaluate(() => {
      window.__game.actions.setLang('en');
      window.__game.actions.setContrast(true);
    });
    await ui('history-review').getByText('Deviation review').waitFor();
    check(!/[а-яё]/i.test(await ui('stage-history').innerText()), 'Не переведено');
    check(await page.locator('.history-columns section').evaluateAll(els => els.every(e => e.scrollWidth <= e.clientWidth + 1)), 'Ширина');
    await shot('en');
    check(await save() === before, 'Просмотр изменил завод');
    await ui('dev-cls-critical').press('Enter');
    await ui('history-log').locator('[data-event=classify]').waitFor();
    const changed = JSON.parse(await save());
    check(changed.deviations.D2.cls === 'critical' && changed.deviations.D1.cls === 'major', 'Класс другого отклонения');
    await ui('history-assess').press('Enter');
    await shot('assessment');
    await ui('dev-inv').press('Enter');
    await page.waitForFunction(() => window.__game.store.get().inv.id === 'I1' && !window.__game.store.get().dossier.open);
    ok('История стадии, отклонение и расследование. Два языка, клавиатура, пауза, смена класса');
  } catch (e) {
    console.error(e);
    await shot('error');
    fail(String(e));
  } finally {
    await ctx.close();
  }
}
