// Директор «Цеха на окраине». Не подменяем отчёт, ход времени и события.
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function shiftPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const shot = name => page.screenshot({ path: join(out, 'shift-' + name + '.png'), animations: 'disabled' });
  const check = (pass, message) => { if (!pass) throw new Error(message); };
  const focused = el => el.evaluate(e => e === document.activeElement);
  const paused = () => page.evaluate(() => !window.__game.speed && !window.__game.ff);
  try {
    await steps(page, {}).seats(['director']);
    await ui('letter').waitFor();
    await page.click('.letters .close');
    await ui('recent-open').click();
    await ui('recent').waitFor();
    check(await ui('notice-row').count() === 0, 'на старте в ленте чужие извещения');
    await page.keyboard.press('Escape');
    check(await focused(ui('recent-open')), 'нет возврата к извещениям');

    await ui('until-morning').click();
    await ui('morning-now').waitFor();
    await page.waitForFunction(() => !window.__game.ff);
    await shot('morning');
    check(await paused(), 'планёрка без паузы');
    for (const key of ['daily', 'events', 'yesterday', 'now', 'summary']) {
      await page.locator('[data-jump="' + key + '"]').click();
      check(await focused(ui('morning-' + key)), 'переход к разделу ' + key);
    }
    const late = page.locator('[data-jump=materials-late]');
    check(await late.isEnabled() && await ui('morning-materials-late').count() === 1, 'не видно опаздывающую позицию');
    await late.press('Enter');
    check(await focused(ui('morning-materials-late')), 'переход к поставке');
    ok('все разделы планёрки и строка опаздывающей поставки доступны с клавиатуры');

    await ui('morning-live').click();
    const pack = page.locator('#now [data-kind=pack]');
    await pack.waitFor();
    await shot('now');
    check(await paused() && await pack.locator('progress').count() === 1, 'пауза или выпуск');
    await page.click('#now [data-dept=line]');
    check(await ui('now-row').count() === 1 && await pack.isVisible(), 'фильтр упаковки');
    const place = pack.locator('.nmain');
    await place.click();
    await page.waitForFunction(() => document.activeElement?.id === 'card-title');
    await page.keyboard.press('Escape');
    check(await focused(place) && await paused(), 'возврат к работе');
    await page.click('#now [data-dept=all]');
    await ui('now-morning').click();
    await ui('morning-now').waitFor();
    await page.keyboard.press('Escape');
    check(await paused() && !await ui('morning').count(), 'закрытие планёрки');
    ok('из планёрки к работам, из работы в карточку и обратно на паузе');

    await ui('recent-open').click();
    await ui('notice-row').first().waitFor();
    await shot('recent');
    const count = await ui('notice-row').count();
    await page.click('[data-notices=stops]');
    check(count >= 2 && await ui('notice-row').count() === 1 && await ui('notice-row').first().getAttribute('data-stop') === 'true', 'отбор автопауз');
    await page.click('[data-notices=links]');
    check(await ui('notice-link').count() === 2, 'переходы к фуре и планёрке');
    const old = await ui('recent').innerText();
    const day = await page.locator('.day-label').innerText();
    check(/сутки 2/i.test(day) && /сутки 2/i.test(old), 'дни прогрева попали в извещения');
    await page.evaluate(() => window.__game.actions.setLang('en'));
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    check(!/[а-яё]/i.test(await ui('recent').innerText()) && /Фура/.test(old), 'старые извещения не перевелись');
    await shot('en');
    await ui('notice-link').first().click();
    await ui('morning-now').waitFor();
    check(await paused(), 'переход из извещения снял паузу');
    await ui('morning-live').click();
    const watch = pack.locator('[data-test=now-watch]');
    await watch.click();
    await ui('watching').waitFor();
    await watch.click();
    await ui('watching').waitFor({ state: 'detached' });
    check(await paused(), 'остановка наблюдения не вернула паузу');
    ok('автопаузы, переходы, перевод истории и возврат к прежней скорости');
  } catch (e) {
    await shot('error').catch(() => {});
    fail('Окна смены — ' + e.message);
  } finally {
    await ctx.close();
  }
}
