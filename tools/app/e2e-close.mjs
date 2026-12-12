// Воспроизводимые ракурсы на паузе. Только по --only close, отдельно от замера частоты кадров.
import { join } from 'node:path';
import { openGame } from './e2e-build.mjs';

export async function closePart({ browser, port, out, ok, errors, requests }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q: 'low&fastff=1', scn: 'scn.c1' });
  try {
    await page.click('[data-test=seat-tile][data-seat=director]');
    await page.click('[data-test=seats-take]');
    await page.waitForSelector('[data-test=letter-skip-all]');
    await page.evaluate(() => window.__game.actions.setSpeed(0));
    await page.click('[data-test=letter-skip-all]');
    await page.waitForFunction(() => !window.__game.store.get().letters.view.mentor);
    await page.evaluate(() => {
      const g = window.__game;
      if (g.store.get().letters.open) g.actions.toggleLetters();
      // Синтетический блок на уровне пола. В учёт и сохранение не попадает.
      g.extra = Array.from({ length: 700 }, (_, k) => {
        const spot = Math.floor(k / 2);
        return {
          x: -21.5 + (spot % 15) * 1.4, z: 8.5 + Math.floor(spot / 15) * 0.95, y: (k % 2) * 1.414,
          turn: 0, load: 'cases', fill: 40, tag: 'released',
        };
      });
      g.stage.reserve(g.pallets.length + g.extra.length);
      g.stage.setPallets([...g.pallets, ...g.extra]);
      g.stage.cam.setYawNow(Math.PI / 4);
      g.stage.cam.half = 6;
    });
    for (const [name, x, z] of [['rack', 12, 16.5], ['line', 24, 11], ['yard', -12, 16]]) {
      await page.evaluate(([x, z]) => window.__game.stage.cam.target.set(x, 0, z), [x, z]);
      await page.waitForTimeout(600);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.screenshot({ path: join(out, 'close-' + name + '.png') });
      const stats = await page.evaluate(() => {
        const g = window.__game;
        return { at: g.store.get().t, pallets: g.pallets.length + g.extra.length, calls: g.stage.calls, triangles: g.stage.tris };
      });
      if (!stats.triangles || stats.pallets < 700) throw new Error('Неполный кадр ' + name);
      ok(name + ' ' + JSON.stringify(stats));
    }
  } finally {
    await ctx.close();
  }
}
