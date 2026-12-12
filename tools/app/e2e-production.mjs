// Одна пауза директора. Та же партия после Esc, тот же план после досье.
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function productionPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'production-' + name + '.png'), animations: 'disabled' });
  const check = (pass, message) => { if (!pass) throw new Error(message); };
  const focused = selector => page.evaluate(sel => document.activeElement?.matches(sel), selector);
  const fits = selector => page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1);
  try {
    await steps(page, {}).seats(['director']);
    await ui('letter').waitFor();
    await page.click('.letters .close');
    await ui('until-morning').click();
    await ui('morning-now').waitFor();
    await page.click('#morning .phead .close');
    const time = await page.evaluate(() => window.__game.store.get().t);
    await shot('plant');
    await ui('stock').click();
    const rows = ui('stock-row');
    await rows.first().waitFor();
    check(await fits('#stock .stock-list'), 'адрес места за правой границей склада');
    await shot('stock');
    const code = await ui('stock-code').first().textContent();
    const search = ui('stock-search');
    await search.fill('0000-нет');
    await page.locator('#stock .empty').waitFor();
    await search.fill(code.toLowerCase());
    await page.waitForFunction(c => document.querySelectorAll('[data-test=stock-row]').length === 1 && document.querySelector('[data-test=stock-code]')?.textContent === c, code);
    check(await rows.count() === 1, 'поиск партии по полному номеру');
    await rows.first().press('Enter');
    await page.waitForFunction(c => document.querySelector('#card-title')?.textContent.includes(c), code);
    check(await page.evaluate(() => document.querySelector('#card').getBoundingClientRect().right <= document.querySelector('#stock').getBoundingClientRect().left), 'карточка закрывает склад');
    check(await fits('#card'), 'карточка шире панели');
    await shot('lot');
    await ui('card-to-history').click();
    check(await focused('#card-history'), 'переход к истории партии');
    await page.keyboard.press('Escape');
    check(await focused('[data-test=stock-row]') && await search.inputValue() === code.toLowerCase(), 'возврат к партии');
    await ui('stock-reset').click();
    await rows.nth(1).waitFor();
    await page.click('#stock .close');
    ok('склад, пустая выборка, партия, история и возврат к найденной строке');

    await ui('gantt-open').click();
    await ui('gantt-row').first().waitFor();
    const period = await ui('gantt-period').textContent();
    await ui('gantt-next').click();
    await page.waitForFunction(p => document.querySelector('[data-test=gantt-period]').textContent !== p, period);
    await ui('gantt-today').click();
    await page.waitForFunction(p => document.querySelector('[data-test=gantt-period]').textContent === p, period);
    const bar = page.locator('[data-test=gbar][data-kind=pack][data-batch]').first();
    await bar.focus();
    check((await ui('gantt-read').textContent()).includes(await bar.textContent()), 'подпись узкой полосы');
    check(await fits('#gantt'), 'горизонтальная прокрутка расписания');
    await shot('plan');
    await bar.press('Enter');
    await ui('dossier').waitFor();
    await page.keyboard.press('Escape');
    await ui('gantt-row').first().waitFor();
    const line = page.locator('[data-test=gantt-row]').filter({ has: page.locator('[data-kind=pack]') }).first();
    await line.locator('[data-test=gantt-place]').press('Enter');
    await ui('card-to-service').waitFor();
    check(await page.evaluate(() => window.__game.selected?.kind === 'machine' && !window.__game.store.get().gantt.open), 'переход к машине линии');
    await ui('card-to-service').click();
    check(await focused('#card-service'), 'переход к обслуживанию');
    await ui('card-top').click();
    check(await focused('#card-title') && await page.locator('#card').evaluate(el => !el.scrollTop), 'возврат к состоянию');
    await page.evaluate(() => {
      const g = window.__game;
      const k = g.layout.plan.plant.lines[0].machines.findIndex(m => g.db.machines[m.type].item === 'carton');
      g.actions.show({ kind: 'machine', line: 0, k });
    });
    await page.waitForFunction(() => document.querySelector('#card-title')?.textContent.includes('Картонажная'));
    await ui('card-watch').waitFor();
    await shot('machine');
    await page.evaluate(() => window.__game.actions.setLang('en'));
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    check(await ui('card-to-history').textContent() === 'History', 'перевод навигации');
    await page.keyboard.press('Escape');
    await ui('stock').click();
    await rows.first().waitFor();
    check((await ui('stock-code').first().textContent()).startsWith('L-') && await fits('#stock .stock-list'), 'склад на английском');
    check(await page.evaluate(t => !window.__game.speed && !window.__game.ff && window.__game.store.get().t === t, time), 'при переходах ушла пауза');
    ok('даты, полоса и досье, машина и обслуживание, перевод и пауза');
  } catch (e) {
    await shot('error').catch(() => {});
    fail('Окна производства — ' + e.message);
  } finally {
    await ctx.close();
  }
}
