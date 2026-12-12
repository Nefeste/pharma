// Первое утро «Цеха на окраине». HUD_SAVE позволяет повторить проход на одном файле между сборками.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openGame } from './e2e-build.mjs';

export async function hudPart({ browser, port, out, ok, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'hud-' + name + '.png'), animations: 'disabled' });
  const layout = async () => {
    const report = await page.evaluate(() => {
      const rect = e => e.getBoundingClientRect();
      const top = document.querySelector('.top');
      const parts = [top, ...document.querySelectorAll('.departments,.layers,#lab')];
      const overflow = parts.filter(e => rect(e).bottom > innerHeight + 1 || rect(e).right > innerWidth + 1 || e.scrollWidth > e.clientWidth + 1);
      return { buttons: top.querySelectorAll(':scope > .group button, :scope > .balance, :scope > .bulletin button').length, height: rect(top).height, overflow: overflow.map(e => e.className) };
    });
    if (report.overflow.length || report.buttons > 13) throw new Error(JSON.stringify(report));
    ok('Панели завода ' + JSON.stringify(report));
  };
  try {
    await page.locator('[data-test=seat-tile][data-seat=director]').click();
    await ui('seats-take').click();
    await ui('letter-skip-all').waitFor();
    await page.evaluate(() => window.__game.actions.setSpeed(0));
    await ui('letter-skip-all').click();
    await page.waitForFunction(() => !window.__game.store.get().letters.view.mentor);
    const save = process.env.HUD_SAVE ? readFileSync(process.env.HUD_SAVE, 'utf8') : await page.evaluate(() => window.__game.client.save());
    const restore = async () => {
      const error = await page.evaluate(async json => {
        const g = window.__game;
        if (g.store.get().letters.open) g.actions.toggleLetters();
        return g.client.load(json);
      }, save);
      if (error) throw new Error(error);
      await page.waitForFunction(() => window.__game.store.get().top?.seats?.includes('director'));
    };
    await restore();
    await layout();
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.mouse.move(460, 510);
    await shot('plant');
    await ui('lab-open').press('Enter');
    const sample = page.locator('[data-test=lab-row][data-lot=L24]');
    const header = sample.locator('[data-test=lab-sample]');
    await header.press('Enter');
    if (!/PA0100927/.test(await header.innerText()) || !/людей нет в смене/.test(await sample.innerText())) throw new Error('Пропала серия или причина ожидания');
    await shot('lab');
    await page.setViewportSize({ width: 1280, height: 720 });
    await layout();
    await shot('small');
    const locate = sample.locator('[data-test=lab-locate]');
    const context = () => page.evaluate(() => {
      const g = window.__game;
      return JSON.stringify([g.stage.cam.target.toArray(), g.stage.cam.half, g.selected, g.speed, document.querySelector('#lab').scrollTop]);
    });
    await locate.scrollIntoViewIfNeeded();
    const start = await context();
    await locate.click();
    await page.waitForFunction(() => window.__game.selected?.kind === 'unit' && document.activeElement?.id === 'card-title');
    await shot('lot');
    await page.keyboard.press('Escape');
    if (start !== await context() || !await locate.evaluate(e => e === document.activeElement)) throw new Error('Потерян контекст пробы');
    await sample.locator('[data-test=lab-rush]').click();
    const result = ui('lab-moved');
    await result.waitFor();
    if (!/PA0100927.*2 → 1/.test(await result.innerText()) || !/PA0110927.*1 → 2/.test(await result.innerText())) throw new Error('Не видна цена смены порядка');
    await shot('raised');
    await restore();
    await page.locator('[data-lot=L24][data-rank="2"]').waitFor();
    if (await result.count()) throw new Error('Осталась перестановка до загрузки');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.dataset.test === 'lab-open' && !window.__game.speed);
    await ui('lab-open').click();
    await page.evaluate(() => {
      const a = window.__game.actions;
      a.setLang('en');
      a.setScale(0.75);
      a.setContrast(true);
    });
    await page.waitForFunction(() => document.documentElement.lang === 'en' && document.documentElement.classList.contains('contrast'));
    await header.click();
    await layout();
    await shot('en');
    await page.setViewportSize({ width: 2560, height: 1440 });
    await page.evaluate(() => window.__game.actions.setScale(2));
    await layout();
    ok('Первая смена, очередь, партия на плане, возврат, перестановка и загрузка. RU и EN, контраст и масштаб.');
  } finally {
    await ctx.close();
  }
}
