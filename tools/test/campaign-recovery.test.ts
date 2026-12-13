import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { DAY, HOUR } from '../../src/engine/core/calendar';
import { apply } from '../../src/engine/engine';
import { pairedImpact } from '../../src/engine/plan/run';
import { fromSave, toSave } from '../../src/engine/save';
import { ganttView } from '../../src/sim/plan';
import { commandsOf } from '../../src/ui/draft';
import { holds, type Hud } from '../../src/ui/store';
import { delayedWeek } from '../bench/campaign-recovery';

test('кампания. После загрузки предложение возвращает прежний срок, до утверждения завод не меняется', () => {
  const { delayed, shift, json } = delayedWeek();
  const s = fromSave(db, delayed);
  const before = toSave(s);
  const q = { view: 'gantt' as const, from: s.t, to: s.t + DAY };
  expect(ganttView(db, s, q).recovery).toBeUndefined();
  const review = { ...q, recovery: '' };
  const r = ganttView(db, s, review).recovery!;
  const p = r.preview!;
  expect(p.change).toEqual({ batch: shift.batch, notBefore: shift.notBefore - DAY });
  expect(p.proposed.kit).toBe(p.change.notBefore + HOUR);
  expect(p.original.end! - p.proposed.end!).toBe(DAY);
  expect(r.choices.every(c => s.batches[c.batch].status === 'reserved')).toBe(true);
  const alt = ganttView(db, s, { ...q, recovery: 'B8' }).recovery!.preview!;
  expect(alt.change).toEqual({ batch: 'B8', notBefore: s.t });
  expect(alt.later.some(b => b.batch === 'B7')).toBe(false);
  const conflict = ganttView(db, s, { ...q, recovery: 'B10' }).recovery!.preview!;
  expect(conflict.later).toContainEqual({ batch: 'B11', delay: 15804 });
  const draft = ganttView(db, s, { ...review, draft: [p.change] });
  expect(draft.price).toBeDefined();
  expect(draft.recovery!.preview).toEqual(p);
  expect(ganttView(db, s, { ...review, draft: [p.change, alt.change] }).recovery).toBeUndefined();
  expect(ganttView(db, s, { ...review, drop: ['B9'] }).recovery).toBeUndefined();
  expect(toSave(s)).toBe(before);
  const [cmd] = commandsOf([p.change]);
  expect(apply(db, s, cmd).some(n => n.kind === 'refused')).toBe(false);
  expect(s.batches.B7.notBefore).toBe(fromSave(db, json).batches.B7.notBefore);
  expect(s.journal.at(-1)?.d).toMatchObject({ kind: 'shift', batch: 'B7', from: shift.notBefore });
  expect(s.t).toBe(q.from);
  const loaded = fromSave(db, toSave(s));
  expect(ganttView(db, loaded, review).recovery!.preview!.pick.previous).toBeUndefined();
}, 120000);

test('нет подходящих комплектов, а при дефиците в начале списка стоит нужная позиция', () => {
  const s = fromSave(db, delayedWeek().delayed);
  const q = { view: 'gantt' as const, from: s.t, to: s.t + DAY, recovery: '' };
  const order = Object.values(s.orders).find(o => o.status === 'open')!;
  order.lines = [{ sku: s.batches.B8.sku!, cases: 1000000, reserved: 0, shipped: 0 }];
  const view = ganttView(db, s, q).recovery!;
  expect(view.preview!.pick.sku).toBe(s.batches.B8.sku);
  expect(view.preview!.pick.risk).toBe(true);
  for (const b of Object.values(s.batches)) if (b.status === 'reserved') b.notBefore = s.t;
  const empty = ganttView(db, s, q).recovery!;
  expect(empty.choices).toEqual([]);
  expect(empty.preview).toBeUndefined();
  for (const seat of ['director', 'quality', 'production']) {
    expect(holds({ top: { seats: [seat] } } as Hud, 'production')).toBe(seat !== 'quality');
  }
}, 120000);

test('сравнение по парам. Встречные срывы, пропущенные данные и медиана разностей', () => {
  const row = (order: string, ok: boolean, known = true) => ({ order, ok, known, due: 24, customer: 'C', missing: ok ? 0 : 1 });
  const run = (seed: number, cash: number, ok: boolean) => ({ seed, cash, margin: cash * 2, ot: 450 - cash,
    orders: [row('one', ok), row('two', !ok), row('new', ok, false)] });
  const a = [run(0, 0, true), run(1, 100, false), run(2, 120, true)];
  const b = [run(2, 0, true), run(0, 200, false), run(1, 110, true)];
  const impact = pairedImpact(a, b)!;
  expect(impact.cash).toEqual([-120, 10, 200]);
  expect(impact.margin).toEqual([-240, 20, 400]);
  expect(impact.overtime).toEqual([-200, -10, 120]);
  expect(impact.orders.map(x => [x.order, x.saved, x.lost])).toEqual([['one', 1, 1], ['two', 1, 1]]);
  expect(pairedImpact(a, b.slice(1))).toBeUndefined();
  expect(pairedImpact(a, [b[0], b[0], b[2]])).toBeUndefined();
  expect(pairedImpact(a, [{ ...b[0], orders: [] }, b[1], b[2]])).toBeUndefined();
  expect(pairedImpact(a, [{ ...b[0], margin: undefined }, b[1], b[2]])!.margin).toBeUndefined();
});
