// Выбор из парного сравнения, утверждение, загрузка и ход за границу прогноза.
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function executionPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'execution-' + name + '.png'), animations: 'disabled' });
  const save = () => page.evaluate(() => window.__game.client.save());
  const check = (pass, reason) => { if (!pass) throw new Error(reason); };
  async function remember(name) {
    await ui('variant-name').fill(name);
    await ui('variant-save').press('Enter');
    await ui('saved-variant').filter({ hasText: name }).waitFor();
  }
  try {
    await steps(page, {}).seats(['director']);
    await ui('letter').waitFor();
    await page.click('.letters .close');
    const before = await save();
    await ui('gantt-open').click();
    await ui('gantt-tab-recovery').press('Enter');
    await ui('recovery-pick').selectOption('B10');
    await page.waitForFunction(() => window.__game.store.get().gantt.view?.recovery?.preview?.change.batch === 'B10');
    await ui('combine').press('Enter');
    await ui('combined-B10').waitFor();
    await remember('Один перенос');
    await page.selectOption('#combined-job', 'B11');
    await ui('combined-add').press('Enter');
    await ui('combined-B11').waitFor();
    await ui('combined-fast').press('Enter');
    await ui('combined-P2').waitFor();
    await remember('Два переноса и поставка');
    await ui('variant-compare').press('Enter');
    await ui('plan-stop').waitFor();
    await ui('plan-stop').waitFor({ state: 'detached', timeout: 540000 });
    const forecast = await page.evaluate(() => window.__game.store.get().plan.sums[2]?.cash);
    check(forecast && await save() === before, 'Снимок изменился или не посчитан второй вариант');
    await ui('variant-open').nth(1).click();
    await ui('draft-approve').press('Enter');
    await ui('execution-open').press('Enter');
    await ui('execution-summary').waitFor();
    const approved = await save();
    const record = JSON.parse(approved).planning.executions[0];
    check(JSON.stringify(forecast) === JSON.stringify(record.prediction?.cash) && record.name === 'Два переноса и поставка', 'Потерян выбранный прогноз');
    check(!record.closed && record.fee === 5270400, 'Неверный итог в начале');
    await shot('start');
    await page.evaluate(async json => {
      const g = window.__game;
      if (await g.client.load(json)) throw new Error('Не загружено');
      g.client.command({ kind: 'advance', seconds: 16 * 86400 });
      await g.client.save();
      if (g.store.get().morning.open) g.actions.closeMorning(false);
      if (g.store.get().letters.open) g.actions.toggleLetters();
    }, approved);
    const after = await save();
    const report = JSON.parse(after).planning.executions[0];
    check(report.closed.at === record.until && report.closed.at < JSON.parse(after).t, 'Неверный конец периода');
    await ui('gantt-open').click();
    await ui('gantt-tab-recovery').press('Enter');
    await ui('execution-open').press('Enter');
    await ui('execution-sales').locator('summary').press('Enter');
    await ui('execution-summary').waitFor();
    console.log(await ui('execution-summary').innerText());
    await shot('ru');
    await ui('execution-B10').press('Enter');
    check(await ui('execution-stages').locator('tbody tr').count() === 6, 'Не все стадии');
    await ui('execution-jobs').evaluate(el => el.scrollIntoView({ block: 'start' }));
    await shot('stages');
    await page.evaluate(() => window.__game.actions.setLang('en'));
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    check((await ui('execution-summary').innerText()).includes('Cash balance'), 'Нет перевода');
    check(await ui('gantt').evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'Окно шире экрана');
    await ui('execution').evaluate(el => el.scrollIntoView({ block: 'start' }));
    await shot('en');
    await ui('execution-open').press('Enter');
    check(await save() === after, 'Просмотр изменил завод');
    ok('Разбор выбранного варианта, сохранение, граница срока, отгрузки, шесть стадий, RU и EN');
  } catch (e) {
    console.error(e);
    await shot('error');
    fail(String(e));
  } finally {
    await ctx.close();
  }
}
