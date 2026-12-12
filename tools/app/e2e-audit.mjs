// Повтор первого аудита, без автоматической оценки впечатлений игрока.
import { join } from 'node:path';
import { openGame } from './e2e-build.mjs';

export async function auditPart({ browser, port, out, ok, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'audit-' + name + '.png'), animations: 'disabled' });
  const check = (good, message) => { if (!good) throw new Error(message); };
  const tab = async name => {
    const button = ui('gantt-tab-' + name);
    await button.click();
    check(await button.getAttribute('aria-pressed') === 'true', 'не выделена вкладка ' + name);
  };
  try {
    await page.click('[data-test=seat-tile][data-seat=director]');
    await ui('seats-take').click();
    await ui('letter-skip-all').waitFor();
    await page.evaluate(() => window.__game.actions.setSpeed(0));
    await ui('letter-skip-all').click();
    await page.waitForFunction(() => !window.__game.store.get().letters.view.mentor);
    await ui('lab-count').waitFor();
    check((await ui('lab-count').textContent()).includes('2'), 'не видно число партий');
    const save = await page.evaluate(() => window.__game.client.save());
    await shot('start');
    await ui('gantt-open').click();
    await tab('jobs');
    await ui('jobs-row').first().waitFor();
    await shot('jobs');
    await ui('jobs-find').fill('9');
    check(await ui('jobs-row').count() === 1 && (await ui('jobs-row').innerText()).includes('9'), 'поиск задания');
    await ui('jobs-only-late').press('Enter');
    check(!await ui('jobs-row').count(), 'просрок без срока');
    await ui('jobs-clear').click();
    await tab('launch');
    await ui('launch-job').first().click();
    await shot('launch');
    const day = await ui('launch-day').locator('option').last().getAttribute('value');
    await ui('launch-day').selectOption(day);
    const picked = page.locator('.launch-grid thead [data-picked=true]');
    check(await picked.getAttribute('data-day') === day && await picked.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.right <= innerWidth && box.left > 250 && el.scrollWidth <= el.clientWidth;
    }), 'последний день вне видимой области');
    await ui('launch-start').click();
    check(await page.locator('.launch-scroll').evaluate(el => !el.scrollLeft), 'не вернулись к началу');
    await page.click('#gantt .close');
    ok('поиск задания, опоздания и переход к последнему дню плана');

    await ui('lab-open').press('Enter');
    const row = page.locator('[data-test=lab-row][data-lot=L24]');
    await row.locator('[data-test=lab-sample]').click();
    const locate = row.locator('[data-test=lab-locate]');
    const camera = () => page.evaluate(() => {
      const g = window.__game;
      return JSON.stringify([g.stage.cam.half, g.stage.cam.target.toArray(), g.speed]);
    });
    const origin = await camera();
    check(await ui('letters').isVisible(), 'до перехода нет письма');
    await locate.click();
    await ui('card-reason').waitFor();
    check(await ui('card-reason').evaluate(e => e.getBoundingClientRect().bottom <=
      e.closest('#card').getBoundingClientRect().bottom), 'причина за краем карточки');
    check(await ui('letters').isHidden(), 'письмо закрывает паллету');
    await shot('lot');
    await ui('card-to-why').press('Enter');
    check(await page.evaluate(() => {
      const part = document.querySelector('#card-why + .why');
      return document.activeElement?.id === 'card-why' && part.getBoundingClientRect().bottom <= document.querySelector('#card').getBoundingClientRect().bottom + 1;
    }), 'не видно объяснение');
    await page.keyboard.press('Escape');
    await ui('letters').waitFor();
    check(await locate.evaluate(e => e === document.activeElement) && await camera() === origin &&
      await row.locator('[data-test=lab-sample]').getAttribute('aria-expanded') === 'true', 'потерян контекст пробы');
    await row.locator('[data-test=lab-keep]').click();
    check(await row.getAttribute('data-rank') === '2' && !await ui('lab-moved').count(), 'сохранение порядка изменило очередь');
    await row.locator('[data-test=lab-sample]').click();
    await ui('live').click();
    await row.locator('[data-test=lab-rush]').click();
    const moved = ui('lab-moved');
    await moved.waitFor();
    const message = await moved.innerText();
    check(/PA0100927.*2 → 1/.test(message) && /PA0110927.*1 → 2/.test(message), 'на ходу потеряна цена приоритета');
    await ui('pause').click();
    check(await moved.innerText() === message, 'пауза изменила ответ');
    await shot('rush');
    const error = await page.evaluate(json => window.__game.client.load(json), save);
    check(!error, 'загрузка исходной очереди');
    await page.locator('[data-lot=L24][data-rank="2"]').waitFor();
    check(!await moved.count(), 'остался ответ до загрузки');
    const first = page.locator('[data-test=lab-row][data-rank="1"]');
    await first.locator('[data-test=lab-first]').waitFor();
    await first.locator('[data-test=lab-rush]').click();
    await moved.waitFor();
    check(/PA0110927.*не изменился/.test(await moved.innerText()), 'нет подтверждения для лидера');
    await page.evaluate(() => window.__game.actions.setLang('en'));
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    check(/unchanged/.test(await moved.innerText()) && /Queue/.test(await ui('lab-open').getAttribute('aria-label')), 'не переведён ответ или подсказка');
    ok('очередь с письмом, причина, возврат, решение при 1:1, пауза, загрузка и приоритет лидера');
  } catch (error) {
    await shot('error').catch(() => {});
    throw error;
  } finally {
    await ctx.close();
  }
}
