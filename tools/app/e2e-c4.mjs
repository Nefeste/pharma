// Д2, шаг 1. Кампания → «Капсулы» → выбор места → письмо заказчика → «Портфель».
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openGame, steps } from './e2e-build.mjs';

export async function c4Part({ browser, port, out, ok, fail, errors, requests, q }) {
  const { ctx, page } = await openGame({ browser, port, errors, requests, q, scn: null });
  const letter = 'let.c4.start';
  try {
    const cards = page.locator('[data-test=campaign-tile]');
    const card = cards.nth(3);
    await card.waitFor({ timeout: 60_000 });
    const intro = await card.innerText();
    if (await card.getAttribute('data-scenario') !== 'scn.c4' || !intro.includes('Капсулы')) {
      throw new Error('«Капсулы» не на четвёртом месте в кампании');
    }
    if (!intro.includes('60 ящиков') || !intro.includes('OEE')) throw new Error('На карточке кампании нет условий первой поставки');
    await page.screenshot({ path: join(out, 'c4-campaign.png') });
    await card.locator('[data-test=campaign-start]').click();
    await page.waitForSelector('[data-test=seats-take]');
    const seats = await page.locator('[data-test=seat-tile]:enabled').evaluateAll(tiles => tiles.map(tile => tile.dataset.seat));
    if (seats.join(',') !== 'director,production,quality') throw new Error(`Доступные места: ${seats.join(', ')}`);

    await page.locator('[data-test=seat-tile][data-seat=director]').click();
    await page.locator('[data-test=seats-take]').click();
    const note = page.locator(`[data-test=letter][data-letter="${letter}"]`);
    const row = page.locator(`[data-test=letter-row][data-letter="${letter}"]`);
    await note.waitFor();
    if (!(await note.innerText()).includes('Подготовка капсульной линии') || !(await row.innerText()).includes('Заказчик')) {
      throw new Error('Письмо заказчика не показано');
    }
    const plan = await page.evaluate(() => {
      const p = window.__game.world.plan;
      return { room: p.rooms.some(r => r.type === 'capsulation'), machine: p.equipment.some(e => e.type === 'eq.encapsulator') };
    });
    if (!plan.room || plan.machine) throw new Error(`Стартовый план: ${JSON.stringify(plan)}`);
    await page.screenshot({ path: join(out, 'c4-letter.png') });

    await note.locator('[data-test=letter-show]').click();
    const product = page.locator('[data-test=portfolio] [data-test=portfolio-row][data-product="prd.fluconazole150"]');
    await product.waitFor();
    const gaps = await product.locator('[data-test=portfolio-gap][data-kind=unit]').allInnerTexts();
    if (!gaps.some(text => text.includes('Капсулирование'))) {
      throw new Error('В «Портфеле» нет названия помещения капсулирования');
    }
    const delivery = product.locator('[data-test=portfolio-delivery]');
    await delivery.waitFor();
    if (await delivery.getAttribute('data-state') !== 'preparing' || !(await delivery.innerText()).includes('Отгружено 0 из 60')) {
      throw new Error('Первый договор не показан на старте');
    }
    await page.waitForFunction(id => window.__game.store.get().letters.view?.rows.some(r => r.id === id && r.end?.how === 'done'), letter);
    await page.screenshot({ path: join(out, 'c4-portfolio.png') });
    await delivery.locator('[data-test=portfolio-delivery-goals]').click();
    const goal = page.locator('[data-test=goals] [data-goal=firstDelivery]');
    await goal.waitFor();
    if (await goal.getAttribute('data-met') !== '0' || !(await goal.innerText()).includes('60 ящиков')) {
      throw new Error('В целях сценария нет поставки 60 ящиков по первому договору');
    }
    const oee = page.locator('[data-test=goals] [data-goal=capsuleOee]');
    if (!(await oee.innerText()).includes('Нет данных')) throw new Error('До первого капсулирования у OEE должно быть «Нет данных»');
    await page.locator('[data-test=goals] .close').click();
    await page.evaluate(() => window.__game.actions.setSpeed(0));
    await page.locator('[data-test=portfolio-open]').click();
    await delivery.waitFor();
    await page.locator('#portfolio .close').click();
    const controls = steps(page, { out, fail, shots: [], feel: [] });
    for (const seat of ['production', 'quality']) {
      await controls.seats([seat]);
      const portfolio = page.locator('[data-test=portfolio]');
      if (!(await portfolio.isVisible())) await page.locator('[data-test=portfolio-open]').click();
      await portfolio.locator(`[data-test=capsule-${seat}-hint]`).waitFor();
      await portfolio.locator('.close').click();
    }
    if (process.env.C4_SAVE) await contractDecision(page, out, ok);
    ok('«Капсулы» — письмо заказчика, цели поставки и OEE, посты производства и качества');
  } catch (error) {
    await page.screenshot({ path: join(out, 'c4-error.png') });
    fail(`«Капсулы»: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await ctx.close();
  }
}

// Снимок прямо перед решением создаёт tools/bench/capsules.ts --out <файл>.
async function contractDecision(page, out, ok) {
  const save = await readFile(process.env.C4_SAVE, 'utf8');
  const ui = id => page.locator('[data-test="' + id + '"]');
  const snap = name => page.screenshot({ path: join(out, 'c4-' + name + '.png') });
  const load = async () => {
    const error = await page.evaluate(async json => {
      const g = window.__game;
      g.actions.setSpeed(0);
      if (g.store.get().portfolio.open) g.actions.togglePortfolio();
      return g.client.load(json);
    }, save);
    if (error) throw new Error(error);
    await ui('portfolio-open').click();
    await ui('delivery-review').waitFor();
  };
  await load();
  const review = ui('delivery-review');
  const n = await review.getAttribute('data-n');
  if (!n) throw new Error('В сохранении нет предложения под договор');
  await snap('decision');
  await review.press('Enter');
  const ask = ui('delivery-proposal').locator('[data-test=journal-row]');
  if (await ask.getAttribute('data-n') !== n) throw new Error('Открыто другое предложение');
  if (await ui('journal').locator(`[data-test=journal-row][data-n="${n}"]`).count() !== 1) throw new Error('Предложение дублируется');
  await snap('journal');
  await ask.locator('[data-test=ask-accept]').click();
  await ui('delivery-answer').locator('[data-test=ask-end][data-how=ok]').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.id === 'delivery-title');
  if (!/в работе 1/.test(await ui('delivery-batches').innerText()) ||
      !/Отгружено 0 из/.test(await ui('portfolio-delivery').innerText()) ||
      await page.evaluate(() => window.__game.speed)) throw new Error('Потеряны задание, объём или пауза');
  await snap('accepted');
  await ui('portfolio-delivery-order').click();
  await page.waitForFunction(() => document.activeElement?.id === 'card-title');
  await page.keyboard.press('Escape');
  if (!await ui('portfolio-delivery-order').evaluate(el => el === document.activeElement)) throw new Error('Нет возврата из заказа');
  await load();
  if (await review.getAttribute('data-n') !== n) throw new Error('Не восстановилось предложение');
  await review.click();
  await ui('delivery-proposal').locator('[data-test=ask-decline]').press('Enter');
  await ui('delivery-answer').locator('[data-test=ask-end][data-how=no]').waitFor();
  await ui('delivery-back').click();
  if (!/в работе 0/.test(await ui('delivery-batches').innerText())) throw new Error('Отклонённое предложение стало заданием');
  await page.evaluate(() => window.__game.actions.setLang('en'));
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  if (!/Planning mode/.test(await review.innerText())) throw new Error('Нет перевода режима планирования');
  for (const k of [0.75, 2, 1]) {
    await page.evaluate(k => window.__game.actions.setScale(k), k);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    if (!await ui('portfolio').evaluate(el => el.scrollWidth <= el.clientWidth + 1)) throw new Error('Обрезан договор при масштабе ' + k);
  }
  await page.evaluate(() => window.__game.actions.setLang('ru'));
  await page.locator('#portfolio .close').click();
  ok('Из договора к нужной записи, принятие, Esc, заказ, загрузка, отказ и перевод');
}
