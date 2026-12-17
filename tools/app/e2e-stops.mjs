// Случай из кампании с сокращённым запасом узла на копии завода.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function stopsPart({ browser, port, out, ok, fail, errors, requests, q }) {
  const start = execFileSync('bun', ['tools/bench/line-stop.ts'], { encoding: 'utf8' });
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: 'scn.c1' });
  const ui = name => page.locator('[data-test="' + name + '"]');
  const press = name => ui(name).first().press('Enter');
  const shot = name => page.screenshot({ path: join(out, 'stops-' + name + '.png'), animations: 'disabled' });
  const save = () => page.evaluate(() => window.__game.client.save());
  const check = (pass, message) => { if (!pass) throw new Error(message); };
  try {
    await steps(page, {}).seats(['director']);
    await ui('letter').waitFor();
    await page.click('.letters .close');
    const error = await page.evaluate(json => window.__game.client.load(json), start);
    if (error) throw new Error(error);
    await page.evaluate(() => window.__game.client.command({ kind: 'advance', seconds: 200 }));
    await page.waitForFunction(() => window.__game.store.get().notices.some(n => n.signal?.event.kind === 'failure'));
    await press('recent-open');
    await press('notice-shift');
    await ui('stop-keep').waitFor();
    check(await ui('line-stop').count() === 1, 'Один отказ размножился');
    check(!await ui('stop-priority').count(), 'Назначен приоритет уже начатой работе');
    check((await ui('shift-machine').allInnerTexts()).filter(x => x.includes('Нет подачи')).length === 2, 'Цепочка ожидания');
    await shot('shift');
    await press('stop-machine');
    await page.waitForFunction(() => document.activeElement?.id === 'card-title');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.dataset.test === 'stop-machine');
    ok('Один отказ и два ожидания. Возврат с машины к причине');
    const before = await save();
    await press('stop-compare');
    await ui('incident').waitFor();
    await ui('combine').waitFor();
    check(await save() === before, 'Просмотр изменил завод');
    ok('Сравнение не изменило завод');
    await press('combine');
    await page.waitForFunction(() => document.querySelector('[data-test=draft-approve]:enabled'));
    await press('draft-approve');
    await ui('draft-approve').waitFor({ state: 'hidden' });
    const approved = await save();
    const record = JSON.parse(approved).maintLog.find(e => e.stop);
    check(record.stop.choice?.kind === 'plan', 'Нет связи с утверждением');
    await page.evaluate(async json => {
      const g = window.__game;
      if (g.store.get().gantt.open) g.actions.toggleGantt();
      await g.client.load(json);
    }, approved);
    ok('Перенос утверждён и связан с отказом');
    await page.evaluate(t => {
      // Проживаем сутки одним вызовом. В обычной промотке между ними есть автопаузы писем.
      const day = 86400;
      window.__game.client.command({ kind: 'advance', seconds: day + 8 * 3600 - t % day });
    }, JSON.parse(approved).t);
    await ui('morning-stops').waitFor();
    await page.evaluate(() => {
      const g = window.__game;
      if (g.store.get().letters.open) g.actions.toggleLetters();
    });
    await page.locator('[data-jump=stops]').press('Enter');
    const report = ui('morning-stops');
    const text = await report.innerText();
    for (const word of ['PA0090927', 'Выпуск возобновился', 'Утверждён план восстановления', 'Заказ покупателя'])
      check(text.includes(word), text);
    await ui('stop-review').waitFor();
    await shot('meeting');
    await page.evaluate(() => {
      window.__game.actions.setLang('en');
      window.__game.actions.setContrast(true);
    });
    await report.getByText(/Packaging stops/).waitFor();
    check(!/[а-яё]/i.test(await report.innerText()), 'Не переведено');
    check(await report.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Окно шире экрана');
    await shot('en');
    ok('Отказ, цепочка ожидания, машина, утверждение, повторная загрузка и планёрка RU и EN');
  } catch (e) {
    console.error(e);
    await shot('error');
    fail(String(e));
  } finally {
    await ctx.close();
  }
}
