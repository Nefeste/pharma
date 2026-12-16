import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { apply } from '../../src/engine/engine';
import { DAY, HOUR } from '../../src/engine/core/calendar';
import { fromSave, toSave } from '../../src/engine/save';
import { floorView, type FloorBoard } from '../../src/sim/floor';
import { paceOf, shiftView } from '../../src/sim/shift';
import { nowView } from '../../src/sim/now';
import { startWeek } from '../bench/first-week';

test('темп по закрытым часам, неполный час входит только в итог задания', () => {
  const b: FloorBoard = { shift: 'a', from: 0, ends: 8 * HOUR, plan: 1000, fact: 520, now: 4,
    hours: [100, 120, 130, 110, 60, undefined, undefined, undefined].map(fact => ({ fact, plan: 125 })) };
  expect(paceOf(b)).toEqual({ count: 4, plan: 500, fact: 460, delta: -40 });
  expect(paceOf({ ...b, now: 0 })).toBeUndefined();
  expect(paceOf({ ...b, plan: 0 })).toBeUndefined();
  expect(paceOf({ ...b, now: undefined, to: b.ends, hours: b.hours.map(h => ({ ...h, fact: h.fact ?? 0 })) })?.delta).toBe(-480);
  expect(paceOf({ ...b, hours: [{ plan: 100 }] })).toBeUndefined();
});

test('обзор совпадает с доской в течение суток, на границе часа, между сменами и после полуночи', () => {
  const { s } = startWeek();
  expect(nowView(db, s).shift).toBeUndefined();
  const from = s.t;
  for (const sec of [0, HOUR - 1, HOUR, HOUR + 1, 8 * HOUR, 16 * HOUR, 17 * HOUR, DAY]) {
    if (s.t < from + sec) apply(db, s, { kind: 'advance', seconds: from + sec - s.t });
    const saved = toSave(s);
    const view = nowView(db, s, { view: 'now', shift: true }).shift!;
    for (const l of floorView(db, s, { view: 'floor', win: 'today' }).lines) {
      expect(view.lines[l.n].board).toEqual(l.board);
      expect(view.lines[l.n].sum).toEqual(l.sum);
    }
    if (sec === HOUR) {
      expect(view.lines[0].pace?.count).toBe(1);
      expect(view.lines[0].batch?.code).toBe('PA0090927');
    }
    expect(toSave(s)).toBe(saved);
  }
}, 60000);

test('видимая авария выделена отдельно от потерь дня, будущего отказа в окне нет', () => {
  const { s } = startWeek();
  apply(db, s, { kind: 'advance', seconds: HOUR });
  const line = Object.values(s.lines)[0];
  const m = line.machines[0];
  const part = Object.values(s.parts).find(p => p.machine === m.id)!;
  const before = shiftView(db, s);
  m.fail = 123;
  m.next = 123;
  part.budget = 123;
  expect(shiftView(db, s)).toEqual(before);
  part.state = 'failed';
  part.failed = s.t;
  const changed = shiftView(db, s).lines[0];
  expect(changed.equipment[0].fault?.since).toBe(s.t);
  expect(changed.equipment[0].fault?.repair).toBe('spare');
  expect(changed.sum).toEqual(before.lines[0].sum);

  // Отдельно задаём накопленные потери двух машин. Они объясняют итог суток, а не текущий отказ.
  const record = s.losses.at(-1)!.lines[line.id];
  record.times[0].wait = 900;
  record.times[1].micro = 720;
  const paused = shiftView(db, s).lines[0];
  expect(paused.sum.loss).toEqual({ what: 'wait', sec: 900 });
  expect(paused.sum.neighbour).toEqual({ k: 1, what: 'micro', sec: 720 });
  expect(paused.equipment.filter(m => m.fault)).toHaveLength(1);
}, 30000);

test('одна удержанная серия занимает одну строку до повторного решения', () => {
  const { json, batch } = startWeek().toLetter(false);
  const s = fromSave(db, json);
  apply(db, s, { kind: 'release', batch, decision: 'hold' });
  apply(db, s, { kind: 'advance', seconds: 4 * HOUR });
  const steps = () => shiftView(db, s).queue.filter(r => 'B' + r.bn === batch).map(r => r.step);
  expect(steps()).toEqual(['held']);
  apply(db, s, { kind: 'release', batch, decision: 'release' });
  expect(steps()).toEqual(['decision']);
  apply(db, s, { kind: 'advance', seconds: DAY });
  expect(steps()).toEqual([]);
}, 60000);

test('автопауза планёрки опережает закрытие часа той же секунды', () => {
  const { s } = startWeek();
  apply(db, s, { kind: 'advance', seconds: HOUR }, notices => !notices.some(n => n.kind === 'morning'));
  delete s.until; // как при остановке потока расчёта
  const paused = shiftView(db, s).lines[0];
  expect(paused.board?.fact).toBe(3300);
  expect(paused.pace).toBeUndefined();
  apply(db, s, { kind: 'advance', seconds: 1 });
  expect(shiftView(db, s).lines[0].pace).toEqual({ count: 1, plan: 574, fact: 3392, delta: 2818 });
}, 30000);

test('покрытие считают по позиции и по сроку, нехватка второй позиции не меняет первую', () => {
  const { s } = startWeek();
  apply(db, s, { kind: 'advance', seconds: HOUR });
  const risks = () => shiftView(db, s).lines[0].demand.map(r => [r.order, r.short]);
  expect(risks()).toEqual([['O2', false], ['O3', false]]);
  const sku = s.batches.B3.pack!.sku;
  const later = s.orders.O3.lines;
  later.find(l => l.sku !== sku)!.cases += 10000;
  expect(risks()).toEqual([['O2', false], ['O3', false]]);
  later.find(l => l.sku === sku)!.cases += 10000;
  expect(risks()).toEqual([['O2', false], ['O3', true]]);
}, 30000);
