// Д3, шаг 1. Кампания → «Инспекция» → письмо ООК → сводка подготовки.
import { openGame } from './e2e-build.mjs';

export async function c5Part({ browser, port, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: null });
  try {
    const card = page.locator('[data-test=campaign-tile]').nth(4);
    await card.waitFor({ timeout: 60_000 });
    if (await card.getAttribute('data-scenario') !== 'scn.c5') throw new Error('«Инспекция» не на пятом месте');
    await card.locator('[data-test=campaign-start]').click();
    await page.locator('[data-test=seat-tile][data-seat=supply]:enabled').waitFor();
    const seats = await page.locator('[data-test=seat-tile]:enabled').evaluateAll(tiles => tiles.map(t => t.dataset.seat));
    if (seats.join(',') !== 'director,quality,supply') throw new Error(`Места сценария: ${seats.join(', ')}`);
    await page.locator('[data-test=seat-tile][data-seat=quality]').click();
    await page.locator('[data-test=seats-take]').click();
    const note = page.locator('[data-test=letter][data-letter="let.c5.start"]');
    await note.waitFor();
    if (!(await note.innerText()).includes('16 декабря 2031')) throw new Error('В письме ООК нет даты визита');
    await note.locator('[data-test=letter-show]').click();
    const panel = page.locator('[data-test=inspection]');
    await panel.waitFor();
    const checks = await panel.locator('[data-test=inspection-check]').evaluateAll(rows => rows.map(r => r.dataset.check));
    if (checks.join(',') !== 'training,assets,deviations,layout') throw new Error(`Проверки: ${checks.join(', ')}`);
    if (!(await panel.locator('[data-test=inspection-date]').innerText()).includes('16 декабря 2031')) throw new Error('Даты письма и сводки различаются');
    await page.waitForFunction(() => window.__game.store.get().letters.view?.rows.some(r => r.id === 'let.c5.start' && r.end?.how === 'done'));
    ok('«Инспекция»: пятый сценарий, письмо ООК и сводка с датой и четырьмя проверками');
  } catch (e) {
    fail(`«Инспекция»: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await ctx.close();
  }
}
