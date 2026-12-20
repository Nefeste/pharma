import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function environmentPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'environment-' + name + '.png'), animations: 'disabled' });
  const save = () => page.evaluate(() => window.__game.client.save());
  const check = (pass, reason) => { if (!pass) throw new Error(reason); };
  const advance = async hours => {
    const at = await page.evaluate(h => {
      const g = window.__game;
      const to = g.store.get().t + h * 3600;
      g.client.command({ kind: 'advance', seconds: h * 3600 });
      return to;
    }, hours);
    await page.waitForFunction(t => window.__game.store.get().t >= t, at);
  };
  try {
    await steps(page, {}).seats(['director']);
    await ui('letter').waitFor();
    await page.click('.letters .close');
    await page.setViewportSize({ width: 1280, height: 720 });
    await advance(6);
    await page.evaluate(() => {
      const g = window.__game;
      if (g.store.get().letters.open) g.actions.toggleLetters();
      g.actions.showShift(0, 'room');
    });
    await ui('room-urgent').waitFor();
    check(await ui('room-event').locator('.room-options button').count() === 3, 'Варианты');
    check(await ui('climate').locator('svg').count() === 3, 'Нет трёх графиков');
    await ui('climate-hold').waitFor();
    await ui('climate').scrollIntoViewIfNeeded();
    await shot('climate');
    await ui('climate-room-granulation').press('Enter');
    await ui('climate-mode').press('Enter');
    await page.locator('button[data-test=climate-mode]', { hasText: 'Штатная вентиляция' }).waitFor();
    check(JSON.parse(await save()).rooms.granulation.climate.eco, 'Режим комнаты не изменился');
    await ui('climate-mode').press('Enter');
    await page.locator('button[data-test=climate-mode]', { hasText: 'Экономичный режим' }).waitFor();
    await ui('climate-room-packaging').press('Enter');
    await ui('room-event').scrollIntoViewIfNeeded();
    await shot('choice');
    await ui('room-urgent').press('Enter');
    await ui('room-decision').waitFor();
    const current = JSON.parse(await save());
    check(current.lines['line-1'].environment.choice.cost === 1200000, 'Стоимость');
    await advance(19);
    await page.evaluate(() => {
      const g = window.__game;
      if (g.store.get().letters.open) g.actions.toggleLetters();
      if (!g.store.get().morning.open) g.actions.openMorning();
    });
    const result = ui('meeting-environment');
    await result.waitFor();
    await result.scrollIntoViewIfNeeded();
    // В 08:00 наставник может открыть новое письмо поверх планёрки.
    const closeLetter = page.locator('.letters .close');
    if (await closeLetter.isVisible()) await closeLetter.click();
    const before = await save();
    if (await closeLetter.isVisible()) await closeLetter.click();
    await page.locator('.letters').waitFor({ state: 'hidden' });
    check((await result.innerText()).replace(/\s/g, '').includes('6249'), 'Выпуск после сигнала');
    await shot('meeting');
    await ui('meeting-room-open').press('Enter');
    await ui('watch-room').waitFor();
    await page.evaluate(() => {
      window.__game.actions.setLang('en');
      window.__game.actions.setContrast(true);
    });
    await ui('room-event').getByText(/Output resumed/).waitFor();
    check(!/[а-яё]/i.test(await ui('room-event').innerText()), 'Локализация');
    check(await ui('room-event').evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'Ширина');
    await shot('restored');
    await ui('room-dev').first().press('Enter');
    await ui('dev-what').first().waitFor();
    check((await ui('dev-what').first().innerText()).includes('24.9'), 'Нет исходного замера');
    check(await save() === before, 'Просмотр изменил завод');
    ok('Блокировка упаковки, срочный вызов, планёрка и возврат к отклонению');
  } catch (e) {
    console.error(e);
    await shot('error');
    fail(String(e));
  } finally {
    await ctx.close();
  }
}
