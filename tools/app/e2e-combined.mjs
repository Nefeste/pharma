// Первая неделя. Два переноса конкурируют за одни и те же ресурсы, ускорение оплачивается один раз.
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function combinedPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'combined-' + name + '.png'), animations: 'disabled' });
  const save = () => page.evaluate(() => window.__game.client.save());
  const check = (pass, reason) => { if (!pass) throw new Error(reason); };
  try {
    await steps(page, {}).seats(['director']);
    await ui('letter').waitFor();
    await page.click('.letters .close');
    const saved = await save();
    const s = JSON.parse(saved);
    await ui('gantt-open').click();
    await ui('gantt-tab-recovery').press('Enter');
    await ui('recovery-pick').selectOption('B10');
    await page.waitForFunction(() => window.__game.store.get().gantt.view?.recovery?.preview?.change.batch === 'B10');
    await ui('recovery-add').press('Enter');
    await ui('draft-price').waitFor();
    await ui('combine').press('Enter');
    await ui('combined-B10').waitFor();
    await ui('combined-fast').press('Enter');
    await ui('combined-P2').waitFor();
    await ui('draft-reset').press('Enter');
    await ui('recovery-add').waitFor();
    check(await save() === saved, 'Сброс изменил завод');
    await ui('combine').press('Enter');
    await ui('combined-B10').waitFor();
    await page.selectOption('#combined-job', 'B11');
    await ui('combined-add').press('Enter');
    await ui('combined-B11').waitFor();
    await ui('combined-fast').press('Enter');
    await ui('combined-P2').waitFor();
    await page.click('#gantt .close');
    await ui('gantt-open').click();
    await ui('combined-P2').waitFor();
    await shot('ru');
    await ui('plan-run').press('Enter');
    await ui('recovery-impact').waitFor({ timeout: 420000 });
    check(await save() === saved, 'Прогон изменил завод');
    console.log(await ui('recovery-impact').innerText());
    await ui('recovery-impact').scrollIntoViewIfNeeded();
    await shot('paired');
    await page.evaluate(() => window.__game.actions.setLang('en'));
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    check((await ui('combined-fee').innerText()).includes('VAT'), 'Нет перевода');
    check(await page.locator('#gantt').evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'Окно не поместилось');
    await ui('draft-approve').scrollIntoViewIfNeeded();
    await shot('en');
    await ui('combined-P2').locator('button').press('Enter');
    await ui('combined-fast').waitFor();
    check(!await ui('recovery-impact').count(), 'Старый расчёт остался');
    await ui('combined-fast').press('Enter');
    await ui('combined-P2').waitFor();
    await ui('draft-approve').press('Enter');
    await ui('recovery-add').waitFor();
    const after = JSON.parse(await save());
    check(after.t === s.t && after.batches.B10.notBefore === s.t && after.batches.B11.notBefore === s.t, 'Не применены переносы');
    const { net, vat } = after.pos.P2.fast;
    check(after.cash.balance === s.cash.balance - net - vat, 'Неверная доплата');
    await ui('combine').press('Enter');
    await ui('combined').waitFor();
    await page.evaluate(() => window.__game.client.command({ kind: 'advance', seconds: 60 }));
    await ui('combined-stale').waitFor();
    check(await ui('draft-approve').isDisabled() && await ui('plan-run').isDisabled(), 'Доступен устаревший план');
    ok('Составной план, сброс и возврат, сравнение, пересмотр, утверждение, устаревание, RU и EN');
  } catch (e) {
    await shot('error');
    fail(String(e));
  } finally {
    await ctx.close();
  }
}
