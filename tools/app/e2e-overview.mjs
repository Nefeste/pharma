// Одна пауза. Из работ на линию, к машине и записи серии, затем в восстановление.
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function overviewPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'overview-' + name + '.png'), animations: 'disabled' });
  const save = () => page.evaluate(() => window.__game.client.save());
  const check = (pass, reason) => { if (!pass) throw new Error(reason); };
  try {
    await steps(page, {}).seats(['director']);
    await ui('letter').waitFor();
    await page.click('.letters .close');
    await ui('until-morning').press('Enter');
    await ui('morning-now').waitFor();
    await page.waitForFunction(() => !window.__game.ff);
    await ui('morning-live').press('Enter');
    await ui('now-shift').press('Enter');
    await ui('shift-hours').waitFor();
    const text = async name => (await ui(name).innerText()).replace(/\s/g, '');
    check((await text('shift-output')) === '3300/4595' && (await text('shift-hours')).includes('Часещёнезакрыт'), 'Автопауза до закрытия часа');
    await page.evaluate(() => window.__game.client.command({ kind: 'advance', seconds: 1 }));
    await page.waitForFunction(() => window.__game.store.get().now.view?.shift?.lines[0].pace?.count === 1);
    const before = await save();
    check((await text('shift-output')) === '3392/4595', 'Выпуск первой смены');
    check((await text('shift-pace')).includes('+2818'), 'Сравнение за закрытый час');
    await shot('ru');
    for (const lang of ['ru', 'en']) {
      if (lang === 'en') {
        await page.evaluate(() => {
          window.__game.actions.setLang('en');
          window.__game.actions.setContrast(true);
        });
        await page.getByText('Packs by hour', { exact: true }).waitFor();
        await shot('en');
      }
      check(await page.locator('.now-body').evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'По ширине не вошла смена');
      await ui('shift-machine').first().press('Enter');
      await page.waitForFunction(() => document.activeElement?.id === 'card-title');
      check(await page.evaluate(() => window.__game.selected?.kind === 'machine' && window.__game.selected.line === 0), 'Открыта другая машина');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement?.dataset.test === 'shift-machine');
      await ui('shift-dossier').first().press('Enter');
      await ui('stage-jump').first().waitFor();
      check(await ui('dossier').getAttribute('data-batch') === '3', 'Открыта другая серия');
      const i = await ui('dossier-stage').evaluateAll(rows => rows.findIndex(e => e.querySelector('.stage-meter')));
      check(i >= 0, 'Нет зарегистрированных параметров');
      await ui('stage-jump').nth(i).press('Enter');
      check(await ui('dossier-stage').nth(i).evaluate(e => e === document.activeElement), 'Не выбрана стадия');
      check(await ui('dossier').evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'По ширине не вошло досье');
      await shot(lang === 'ru' ? 'stages' : 'stages-en');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement?.dataset.test === 'shift-dossier');
      await page.locator('.now-body').evaluate(e => { e.scrollTop = 0; });
    }
    check(await save() === before, 'Просмотр изменил завод');
    check(await ui('shift-order').count() === 2, 'Заказы по выбранной позиции');
    await ui('shift-order').first().press('Enter');
    await ui('card-order').waitFor();
    check(await page.evaluate(() => window.__game.selected?.n === 2), 'Открыт другой заказ');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.dataset.test === 'shift-order');
    await ui('shift-recovery').press('Enter');
    await ui('recovery-pick').waitFor();
    check(await page.evaluate(() => window.__game.speed === 0), 'Пропала пауза');
    ok('Смена, машина и возврат, маршрут серии, восстановление на паузе, RU и EN');
  } catch (e) {
    console.error(e);
    await shot('error');
    fail(String(e));
  } finally {
    await ctx.close();
  }
}
