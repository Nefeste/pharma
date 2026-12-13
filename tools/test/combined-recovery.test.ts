import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { DAY } from '../../src/engine/core/calendar';
import { apply } from '../../src/engine/engine';
import { check } from '../../src/engine/invariants';
import { fastOffer } from '../../src/engine/plan/recoveryDraft';
import { fromSave, toSave } from '../../src/engine/save';
import type { RecoveryPlan } from '../../src/engine/types';
import { ganttView } from '../../src/sim/plan';
import { planRun } from '../../src/sim/planHost';
import type { FromPlan } from '../../src/sim/protocol';
import { startWeek } from '../bench/first-week';

function fixture() {
  const { s } = startWeek();
  const shifts = ['B10', 'B11'].map(batch => ({ batch, from: s.batches[batch].notBefore, notBefore: s.t }));
  const fast = [fastOffer(db, s, 'P2')!];
  const plan = { at: s.t, shifts, fast };
  function preview(combo: RecoveryPlan) {
    const x = ganttView(db, s, { view: 'gantt', from: s.t, to: s.t + DAY, combo }).combined;
    if (!x?.valid) throw new Error('Нет оценки');
    return x;
  }
  return { s, plan, preview };
}

test('общая очередь меняет сроки и цену иначе, чем сумма двух переносов', () => {
  const { s, plan, preview } = fixture();
  const before = toSave(s);
  const [a, b] = plan.shifts.map(shift => preview({ ...plan, shifts: [shift], fast: [] }));
  const x = preview(plan);
  expect(x.dates[1].end! - b.dates[0].end!).toBe(20118);
  expect(x.price!.minor).not.toBe(a.price!.minor + b.price!.minor);
  expect(x.later).toContainEqual({ batch: 'B7', delay: 10343 });
  expect(x.available.some(o => o.batch === 'B10' || o.batch === 'B11')).toBe(false);
  expect(x.offers).toEqual([]);
  expect(preview({ ...plan, fast: [] }).offers.map(o => o.offer)).toEqual(plan.fast);
  expect(x.fee).toBe(5270400);
  expect(toSave(s)).toBe(before);
  const cash = s.cash.balance;
  const notices = apply(db, s, { kind: 'recoverPlan', plan });
  expect(notices.filter(n => n.kind === 'poFast')).toHaveLength(1);
  expect(s.cash.balance).toBe(cash - x.fee);
  expect(s.pos.P2.eta).toBe(plan.fast[0].eta);
  for (const r of plan.shifts) expect(s.batches[r.batch].notBefore).toBe(s.t);
  expect(check(db, fromSave(db, toSave(s)))).toEqual([]);
  const done = toSave(s);
  expect(apply(db, s, { kind: 'recoverPlan', plan })[0]).toMatchObject({ why: 'planChanged' });
  expect(toSave(s)).toBe(done);
}, 120000);

test('ни одного списания или переноса при устаревании, повторе, начале работы или чужом посте', () => {
  const { s, plan } = fixture();
  const { at, shifts, fast } = plan;
  const reject = (p: RecoveryPlan, why = 'planChanged') => {
    const before = toSave(s);
    expect(apply(db, s, { kind: 'recoverPlan', plan: p })[0]).toMatchObject({ kind: 'refused', why });
    expect(toSave(s)).toBe(before);
  };
  reject({ at, shifts: [], fast: [] });
  reject({ ...plan, at: at - 1 });
  reject({ ...plan, shifts: [...shifts, shifts[1]] });
  reject({ ...plan, fast: [...fast, fast[0]] });
  reject({ ...plan, shifts: [shifts[0], { ...shifts[1], from: at }] });
  reject({ ...plan, shifts: [{ ...shifts[0], notBefore: at - 1 }] });
  reject({ ...plan, fast: [{ ...fast[0], fee: 0 }] });
  reject({ ...plan, fast: [{ ...fast[0], eta: at }] });
  s.seats = [{ seat: 'production', from: at }];
  reject(plan, 'notYours');
  s.seats = [{ seat: 'director', from: at }];
  s.batches.B11.status = 'released';
  reject(plan);
}, 120000);

test('сравнение целого плана в потоке учитывает платёж ровно один раз', () => {
  const { s, plan } = fixture();
  const json = toSave(s);
  const messages: FromPlan[] = [];
  planRun(db, { kind: 'run', id: 1, variants: [[], [{ kind: 'recoverPlan', plan }]], json, seeds: 2, days: 0 },
    m => messages.push(m));
  const out = messages.find(m => m.kind === 'variant' && m.index === 1);
  if (out?.kind !== 'variant') throw new Error(JSON.stringify(messages));
  const cost = -plan.fast[0].fee;
  expect(out.impact?.cash).toEqual([cost, cost, cost]);
  expect(out.impact?.delays.B10).toBeNull();
  expect(out.impact?.delays.B11).toBeNull();
  messages.length = 0;
  planRun(db, { kind: 'run', id: 2, variants: [[], [{ kind: 'recoverPlan', plan: { ...plan, at: plan.at - 1 } }]],
    json, seeds: 2, days: 0 }, m => messages.push(m));
  expect(messages).toEqual([{ kind: 'error', id: 2, message: 'planChanged' }]);
  expect(toSave(s)).toBe(json);
}, 120000);
