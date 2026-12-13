// Директор первой кампании. Две сохранённые альтернативы, один снимок и один выбор.
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function optionsPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'options-' + name + '.png'), animations: 'disabled' });
  const save = () => page.evaluate(() => window.__game.client.save());
  const check = (pass, reason) => { if (!pass) throw new Error(reason); };
  async function add(kind) {
    if (!await ui('measure-kind').isVisible()) await ui('resources').locator('summary').press('Enter');
    await ui('measure-kind').selectOption(kind);
    await ui('measure-add').press('Enter');
    await ui('decision-' + kind).waitFor();
  }
  async function remember(name) {
    await ui('variant-name').fill(name);
    await ui('variant-save').press('Enter');
    await ui('saved-variant').filter({ hasText: name }).first().waitFor();
  }
  try {
    await steps(page, {}).seats(['director']);
    await ui('letter').waitFor();
    await page.click('.letters .close');
    const before = await save();
    await ui('gantt-open').click();
    await ui('gantt-tab-recovery').press('Enter');
    await ui('resources-open').press('Enter');
    await ui('resources').waitFor();
    check(await ui('draft-approve').isDisabled(), 'Пустой план доступен');
    await add('also');
    await add('roster');
    await add('overtime');
    await remember('Смена');
    await add('maintain');
    await remember('С заменой');
    await shot('ru');
    await page.selectOption('#combined-job', 'B10');
    await ui('combined-add').press('Enter');
    await ui('combined-B10').waitFor();
    await ui('combined-fast').press('Enter');
    await ui('combined-P2').waitFor();
    await remember('С ускорением');
    await ui('draft-reset').press('Enter');
    await ui('resources-open').waitFor();
    check(await save() === before, 'Черновик изменил завод');
    await page.evaluate(async () => {
      const g = window.__game;
      if (!await g.save('manual')) throw new Error('Не записана ячейка');
      await g.loadSlot('manual-1');
    });
    await ui('gantt-open').click();
    await ui('resources-open').press('Enter');
    await ui('saved-variant').nth(2).waitFor();
    await ui('variant-compare').click();
    await page.waitForFunction(() => {
      const p = window.__game.store.get().plan;
      return !p.running && (p.error || p.comparison?.impacts[3]);
    }, undefined, { timeout: 520000 });
    await ui('compare-fees').waitFor();
    const result = await page.evaluate(() => {
      const p = window.__game.store.get().plan;
      return p.comparison.impacts.slice(1).map((r, i) => ({ cash: r.cash, ot: r.overtime, margin: r.margin,
        released: p.sums[i + 1].released, orders: r.orders }));
    });
    console.log(JSON.stringify(result));
    check(result.length === 3 && result.every(Boolean), 'Не все варианты посчитаны');
    check((await ui('compare-fees').locator('td').last().innerText()).replace(/\s/g, '').includes('52704'), 'Цена третьего варианта');
    check(await save() === before, 'Сравнение изменило завод');
    await ui('plan-sum').evaluate(el => el.scrollIntoView({ block: 'start' }));
    await shot('compare');
    await page.evaluate(() => window.__game.actions.setLang('en'));
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    check((await ui('plan-sum').innerText()).includes('Cash balance'), 'Нет перевода');
    check(await ui('gantt').evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'Окно шире экрана');
    await shot('en');
    await ui('variant-open').nth(1).press('Enter');
    await ui('decision-maintain').waitFor();
    check(!await ui('plan-sum').count(), 'Старый прогон остался');
    await ui('decision-maintain').locator('button').press('Enter');
    await ui('decision-maintain').waitFor({ state: 'detached' });
    await ui('combined').waitFor();
    await ui('variant-open').nth(1).click();
    await ui('decision-maintain').waitFor();
    await ui('variant-remove').first().press('Enter');
    check(await ui('saved-variant').count() === 2, 'Вариант не удалён');
    await ui('draft-approve').press('Enter');
    await ui('resources-open').waitFor();
    const s = JSON.parse(await save());
    check(!s.pos.P2.fast && s.batches.B10.notBefore === JSON.parse(before).batches.B10.notBefore, 'Принят чужой вариант');
    check(s.people.E1.also?.length && s.people.E1.roster?.length && s.policy.wms === 'finish', 'Решения по людям не приняты');
    check(s.journal.some(r => r.d.kind === 'replace' && r.d.part === 'press-1/punches'), 'Нет замены');
    ok('Люди, часы, замена, сохранение, сравнение, копия и утверждение, RU и EN');
  } catch (e) {
    console.error(e);
    await shot('error');
    fail(String(e));
  } finally {
    await ctx.close();
  }
}
