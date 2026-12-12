// Д3. Кампания → «Инспекция» → сводка → обход → CAPA из журнала.
import { join } from 'node:path';
import { openGame } from './e2e-build.mjs';

export async function c5Part({ browser, port, out, ok, fail, errors, requests, q }) {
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
    await selfInspection(page, out, ok);
  } catch (e) {
    fail(`«Инспекция»: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await ctx.close();
  }
}

async function selfInspection(page, out, ok) {
  await page.locator('[data-test=letters] .close').click();
  await page.locator('[data-test=goals] .close').click();
  // У общего журнала есть просроченная запись, по которой можно проверить переход к CAPA.
  const error = await page.evaluate(async () => {
    const game = window.__game;
    game.actions.setSpeed(0);
    const save = JSON.parse(await game.client.save());
    save.deviations.D900 = { id: 'D900', kind: 'param', opened: save.t - 31 * 86400, status: 'open', cls: 'major' };
    return game.client.load(JSON.stringify(save));
  });
  if (error) throw new Error(error);
  await page.locator('[data-test=goals-open]').click();
  const walk = page.locator('[data-test=inspection-walk]');
  const first = walk.locator('[data-test=inspection-area]:not([data-area=common])').first();
  await first.waitFor();
  const area = await first.getAttribute('data-area');
  const common = walk.locator('[data-test=inspection-area][data-area=common]');
  await first.check();
  await common.check();
  await walk.locator('[data-test=inspection-begin]').click();
  const camera = await page.evaluate(() => window.__game.stage.cam.target.toArray());
  const visit = walk.locator('[data-test=inspection-visit]');
  await visit.filter({ hasText: 'Пройти на участок' }).click();
  await walk.locator(`[data-test=inspection-stop][data-area="${area}"][data-checked=true]`).waitFor();
  await page.waitForFunction(before => {
    const after = window.__game.stage.cam.target.toArray();
    return before.some((v, i) => Math.abs(v - after[i]) > 0.1);
  }, camera);
  await visit.filter({ hasText: 'Проверить общие записи' }).click();
  const done = walk.locator('[data-test=inspection-log-entry][data-walk="1"]');
  await done.locator('summary').click();
  const finding = done.locator('[data-test=inspection-finding][data-source=D900] button');
  await finding.click();
  const card = page.locator('[data-test=card]');
  await card.locator('[data-test=dev-capas]').waitFor({ state: 'attached' });
  if (!(await card.locator('#card-title').innerText()).includes('900')) throw new Error('Из наблюдения открылась чужая карточка');
  await page.waitForFunction(() => document.activeElement?.id === 'card-capa');
  await page.screenshot({ path: join(out, 'inspection-capa.png') });
  await card.locator('.close').click();
  await walk.locator('[data-test=inspection-begin]').click();
  await visit.filter({ hasText: 'Пройти на участок' }).click();
  await walk.locator(`[data-test=inspection-active] [data-test=inspection-stop][data-area="${area}"][data-checked=true]`).waitFor();
  await walk.locator('[data-test=inspection-interrupt]').click();
  await walk.locator('[data-test=inspection-log-entry][data-walk="2"][data-interrupted=true]').waitFor();
  await page.locator('[data-test=goals] .close').click();
  await page.locator('[data-test=menu-open]').click();
  await page.locator('[data-test=save-new]').click();
  const saveRow = page.locator('[data-test=save-row][data-slot="manual-1"]');
  await saveRow.waitFor();
  await page.reload();
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60_000 });
  await page.evaluate(() => window.__game.actions.toggleMenu());
  await saveRow.locator('[data-test=save-load]').click();
  await page.waitForFunction(() => window.__game.store.get().scenario === 'scn.c5' && !window.__game.store.get().menu.busy);
  await page.locator('[data-test=goals-open]').click();
  const restored = walk.locator('[data-test=inspection-log-entry][data-walk="2"][data-interrupted=true]');
  await restored.locator('summary').click();
  await restored.locator(`[data-test=inspection-stop][data-area="${area}"][data-checked=true]`).waitFor();
  await restored.locator('[data-test=inspection-stop][data-area=common][data-checked=false]').waitFor();
  ok('самоинспекция: камера на участке, переход из наблюдения к CAPA и прерванный обход после загрузки');
}
