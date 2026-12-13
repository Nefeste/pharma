// «Три серии подряд». Извещение о риске приходит из симуляции в ходе восьми суток.
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function incidentsPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c3' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'incidents-' + name + '.png'), animations: 'disabled' });
  const save = () => page.evaluate(() => window.__game.client.save());
  const event = page.locator('[data-test="notice-recovery"][data-kind="orderRisk"]').first();
  const check = (pass, message) => { if (!pass) throw new Error(message); };
  try {
    await steps(page, {}).seats(['director']);
    await ui('letter').waitFor();
    await page.click('.letters .close');
    await page.evaluate(() => {
      const g = window.__game;
      g.actions.setSpeed(0);
      for (let day = 0; day < 8; day++) g.client.command({ kind: 'advance', seconds: 86400 });
    });
    await page.waitForFunction(() => window.__game.store.get().notices.some(n => n.signal?.event.kind === 'orderRisk'));
    await page.evaluate(() => {
      const g = window.__game;
      if (g.store.get().morning.open) g.actions.closeMorning(false);
    });
    const before = await save();
    await ui('recent-open').click();
    await page.click('[data-notices="links"]');
    await event.waitFor();
    await shot('notice');
    await event.press('Enter');
    await ui('incident').waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-test') === 'incident');
    check(await ui('incident-option').count() === 2, 'Нет двух вариантов');
    await shot('ru');
    await ui('incident-keep').press('Enter');
    await ui('gantt').waitFor({ state: 'hidden' });
    check(await save() === before, 'Отказ изменил сохранение');
    await ui('recent-open').click();
    await event.click();
    await ui('incident-option').nth(1).press('Enter');
    const batch = await ui('incident-option').nth(1).getAttribute('data-batch');
    const at = Number(await ui('incident-option').nth(1).getAttribute('data-start'));
    await page.waitForFunction(t => window.__game.store.get().gantt.view?.recovery?.preview?.change.notBefore === t, at);
    await page.evaluate(() => window.__game.actions.setLang('en'));
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    check(!/[а-яё]/i.test(await ui('incident').innerText()), 'Извещение не перевелось');
    check(await page.locator('#gantt').evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'Окно шире экрана');
    await shot('en');
    await ui('recovery-add').click();
    await ui('draft-reset').waitFor();
    check(await page.evaluate(() => window.__game.store.get().gantt.draft[0].notBefore) === at, 'В черновике другой срок');
    await page.evaluate(() => window.__game.actions.setLang('ru'));
    await ui('plan-run').click();
    await ui('incident-risk').waitFor({ timeout: 420000 });
    check((await ui('incident-risk').innerText()).includes('O11'), 'Результат другого заказа');
    await shot('risk');
    await ui('recent-open').click();
    await event.click();
    await ui('incident-existing').waitFor();
    check(await page.evaluate(() => window.__game.store.get().gantt.draft[0].batch) === batch, 'Черновик заменён');
    await ui('draft-reset').click();
    await ui('incident-keep').waitFor();
    check(await save() === before, 'Просмотр изменил завод');
    check(await page.evaluate(() => !window.__game.speed && !window.__game.ff), 'Снята пауза');
    await ui('recovery-add').click();
    await ui('draft-reset').waitFor();
    const error = await page.evaluate(json => window.__game.client.load(json), before);
    check(!error, 'Загрузка не удалась');
    check(await page.evaluate(() => {
      const h = window.__game.store.get();
      return !h.gantt.source && !h.gantt.draft.length && !h.plan.sums.length;
    }), 'При загрузке остался старый черновик или расчёт');
    ok('Риск заказа, два варианта, отказ, выбор с клавиатуры, прогон, черновик и загрузка, RU и EN');
  } catch (e) {
    await shot('error');
    fail(String(e));
  } finally {
    await ctx.close();
  }
}
