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
    await panel.locator('[data-test=inspection-next] button').waitFor();
    await selfInspection(page, out, ok);
    await panel.locator('[data-test=inspection-qa][data-mode=advise] [data-test=inspection-decisions]').click();
    const journal = page.locator('[data-test=journal]');
    const qa = journal.locator('[data-test=journal-modes] [data-head=qa]');
    await qa.locator('[data-mode=auto]').click();
    await journal.locator('[data-head=qa][data-mode=auto]').waitFor();
    await journal.locator('.close').click();
    await page.locator('[data-test=goals-open]').click();
    await panel.locator('[data-test=inspection-qa][data-mode=auto]').waitFor();
    ok('из сводки в режимы отделов, передача оценки отклонений начальнику ООК');
    const prep = panel.locator('[data-test=inspection-prep]');
    const option = prep.locator('option[data-person=E5][data-code="TM-0001"]');
    await prep.locator('select').selectOption(await option.getAttribute('value'));
    await prep.locator('[data-test=prep-free]').waitFor();
    await prep.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, 'inspection-choice.png') });
    await prep.locator('[data-test=prep-first]').click();
    const order = prep.locator('[data-test=prep-order][data-person=E5][data-code="TM-0001"]');
    await order.waitFor();
    await officialVisit(page, out, ok);
    await prep.locator('[data-test=prep-order][data-person=E5][data-complete=true]').waitFor();
    ok('поручение об обучении из сводки, проверка знаний и новый срок допуска');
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

// Для браузерной проверки сокращаем ожидание визита. Длительность и итог считает сам движок.
async function officialVisit(page, out, ok) {
  await page.locator('[data-test=goals] .close').click();
  const error = await page.evaluate(async () => {
    const g = window.__game;
    g.actions.setSpeed(0);
    const s = JSON.parse(await g.client.save());
    const begin = s.agenda.heap.find(x => x.e.kind === 'inspectionVisit');
    begin.t = s.t + 1;
    s.agenda.heap.sort((a, b) => a.t - b.t || a.seq - b.seq);
    s.deviations.D900.cls = 'critical';
    const err = await g.client.load(JSON.stringify(s));
    if (!err) g.client.command({ kind: 'advance', seconds: 1 });
    return err;
  });
  if (error) throw new Error(error);
  const panel = page.locator('[data-test=inspection-official]');
  await panel.waitFor();
  await panel.locator('[data-source=D900] button').waitFor();
  await page.evaluate(() => window.__game.client.command({ kind: 'advance', seconds: 2 * 86400 }));
  await panel.locator('[data-test=inspection-verdict][data-hold=true]').waitFor({ timeout: 90_000 });
  if (await page.locator('[data-test=morning]').isVisible()) throw new Error('Планёрка закрыла заключение');
  await panel.locator('[data-source=D900] [data-test=inspection-action]').waitFor();
  await page.locator('[data-test=inspection-stock]').waitFor();
  await page.screenshot({ path: join(out, 'inspection-report.png') });
  const finding = panel.locator('[data-source=D900] button').first();
  await finding.scrollIntoViewIfNeeded();
  const context = () => page.evaluate(() => {
    const g = window.__game;
    return JSON.stringify([g.stage.cam.target.toArray(), g.stage.cam.half, g.selected, g.speed, document.querySelector('[data-test=goals]').scrollTop]);
  });
  const originalContext = await context();
  await finding.press('Enter');
  await page.waitForFunction(() => document.activeElement?.id === 'card-capa');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[data-test=card]'));
  if (!await finding.evaluate(e => e === document.activeElement) || originalContext !== await context()) throw new Error('Потерян контекст заключения');
  ok('заключение → отклонение → CAPA → Esc вернул фокус, прокрутку, камеру и паузу');

  const loadError = await page.evaluate(async () => {
    const g = window.__game;
    const s = JSON.parse(await g.client.save());
    s.deviations.D900.status = 'closed';
    return g.client.load(JSON.stringify(s));
  });
  if (loadError) throw new Error(loadError);
  await page.locator('[data-test="inspection-check"][data-check="deviations"][data-count="0"]').waitFor();
  await panel.locator('[data-test=inspection-repeat]').click();
  await panel.locator('[data-test=inspection-verdict][data-hold=false]').waitFor();
  await panel.locator('[data-test=inspection-outcome][data-result=clean]').waitFor();
  await page.locator('[data-goal=inspectionClosed][data-met="1"]').waitFor();
  await page.locator('[data-goal=inspectionCritical][data-met="0"]').waitFor();
  const before = panel.locator('[data-test=inspection-prior]');
  await before.locator('summary').click();
  await before.locator('[data-source=D900] button').waitFor();
  ok('визит, ограничение выпуска, повторная проверка и прежнее заключение');
}
