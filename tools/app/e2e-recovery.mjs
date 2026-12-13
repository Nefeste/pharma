// Кампания, директор на паузе. Вручную задерживаем № 7, затем возвращаем прежний срок через окно.
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function recoveryPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'recovery-' + name + '.png'), animations: 'disabled' });
  const save = () => page.evaluate(() => window.__game.client.save());
  try {
    await steps(page, {}).seats(['director']);
    await ui('letter').waitFor();
    await page.click('.letters .close');
    const start = JSON.parse(await save()).batches.B7.notBefore;
    await page.evaluate(at => window.__game.client.command({ kind: 'shift', batch: 'B7', notBefore: at + 86400, by: 'player' }), start);
    const baseline = await save();
    if (JSON.parse(baseline).batches.B7.notBefore !== start + 86400) throw new Error('Срок не изменился');
    await ui('gantt-open').click();
    await ui('gantt-tab-recovery').press('Enter');
    await ui('recovery-add').waitFor();
    if (await ui('recovery-pick').inputValue() !== 'B7') throw new Error('Перенос потерян');
    await shot('ru');
    await ui('recovery-add').press('Enter');
    await ui('draft-price').waitFor();
    await ui('draft-reset').click();
    await ui('recovery-add').waitFor();
    if (await save() !== baseline) throw new Error('Сброс изменил завод');
    await ui('recovery-pick').selectOption('B8');
    await page.waitForFunction(() => window.__game.store.get().gantt.view?.recovery?.preview?.change.batch === 'B8');
    await ui('recovery-pick').selectOption('B7');
    await page.waitForFunction(() => window.__game.store.get().gantt.view?.recovery?.preview?.change.batch === 'B7');
    await ui('recovery-add').click();
    await ui('draft-price').waitFor();
    await ui('plan-run').click();
    await ui('recovery-impact').waitFor({ timeout: 420000 });
    if (await save() !== baseline) throw new Error('Прогон изменил завод');
    await ui('recovery-neighbours').waitFor();
    await shot('paired');
    await page.evaluate(() => window.__game.actions.setLang('en'));
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    if (!(await ui('recovery-impact').innerText()).includes('Cash balance')) throw new Error('Нет перевода');
    if (!await page.locator('#gantt').evaluate(e => e.scrollWidth <= e.clientWidth + 1)) throw new Error('Окно шире экрана');
    await shot('en');
    await ui('draft-approve').press('Enter');
    await page.waitForFunction(at => window.__game.store.get().gantt.view?.jobs.rows.find(b => b.id === 'B7')?.notBefore === at, start);
    const after = JSON.parse(await save());
    if (after.batches.B7.notBefore !== start || after.t !== JSON.parse(baseline).t) throw new Error('Проверить срок и паузу');
    ok('Восстановление № 7, сброс, выбор, парный прогон, утверждение и пауза, RU и EN');
  } catch (e) {
    await shot('error');
    fail(String(e));
  } finally {
    await ctx.close();
  }
}
