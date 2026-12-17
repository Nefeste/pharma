// Смены на заводе из кампании. Проверяем одним и тем же сохранением оба языка.
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function shiftWeekPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'shift-week-' + name + '.png'), animations: 'disabled' });
  const save = () => page.evaluate(() => window.__game.client.save());
  const check = (pass, reason) => { if (!pass) throw new Error(reason); };
  try {
    await steps(page, {}).seats(['director']);
    await ui('letter').waitFor();
    await page.click('.letters .close');
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate(() => window.__game.client.command({ kind: 'advance', seconds: 3 * 86400 + 6000 }));
    await page.waitForFunction(() => window.__game.store.get().t >= 895200);
    await page.evaluate(() => {
      const g = window.__game;
      if (g.store.get().letters.open) g.actions.toggleLetters();
      g.actions.showShift(0);
    });
    await ui('shift-compare').press('Enter');
    await ui('week-grid').waitFor();
    const before = await save();
    const values = async () => (await ui('week-table').innerText()).replace(/[\s,]/g, '');
    check(await ui('week-bar').count() === 4 && (await values()).includes('1415513898+257'), await values());
    check(await ui('week-day').count() === 7 && await page.locator('[data-test=week-day]:disabled').count() === 3, 'Дни без выпуска');
    await ui('week-role').first().press('Enter');
    await ui('week-person').first().waitFor();
    await shot('ru');
    await ui('week-bar').first().press('Enter');
    check((await values()).includes('14270'), 'Не сменилось задание');
    await ui('week-ref').selectOption({ index: 0 });
    check((await values()).includes('1427015291'), 'Не сменилось сравнение');
    await ui('week-day').first().press('Enter');
    const code = (await ui('week-batch').first().innerText()).split(' ')[0];
    await ui('week-batch').first().press('Enter');
    await ui('dossier-head').waitFor();
    check((await ui('dossier').innerText()).includes(code), 'Открылась другая серия');
    await page.locator('#dossier .close').press('Enter');
    await ui('week-person').first().press('Enter');
    await page.waitForFunction(() => document.activeElement?.id === 'card-title');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.dataset.test === 'week-person');
    await page.evaluate(() => {
      window.__game.actions.setLang('en');
      window.__game.actions.setContrast(true);
    });
    await ui('week-grid').getByText('Packaging staff now', { exact: true }).waitFor();
    check(!/[а-яё]/i.test(await ui('kpi').innerText()), 'Не переведено');
    check(await ui('kpi').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Не вошло по ширине');
    await shot('en');
    await ui('week-month').press('Enter');
    await ui('kpi-month').waitFor();
    await ui('kpi-week').press('Enter');
    await ui('week-grid').waitFor();
    check(await save() === before, 'Просмотр изменил завод');
    ok('Сравнение смен, состав выпуска, досье, сотрудник и месячные показатели на паузе, RU и EN');
  } catch (e) {
    console.error(e);
    await shot('error');
    fail(String(e));
  } finally {
    await ctx.close();
  }
}
