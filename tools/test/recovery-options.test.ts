import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { DAY } from '../../src/engine/core/calendar';
import { apply } from '../../src/engine/engine';
import { check } from '../../src/engine/invariants';
import { fastOffer, validRecovery } from '../../src/engine/plan/recoveryDraft';
import { fromSave, toSave } from '../../src/engine/save';
import type { Command, RecoveryMeasure, RecoveryPlan } from '../../src/engine/types';
import { ganttView } from '../../src/sim/plan';
import { planRun } from '../../src/sim/planHost';
import type { FromPlan } from '../../src/sim/protocol';
import { canSave, restorePlans } from '../../src/ui/recoveryPlans';
import { startWeek } from '../bench/first-week';

function fixture() {
  const { s } = startWeek();
  const q = { view: 'gantt' as const, from: s.t, to: s.t + DAY };
  const blank: RecoveryPlan = { at: s.t, shifts: [], fast: [] };
  const x = ganttView(db, s, { ...q, combo: blank }).combined;
  if (!x?.valid) throw new Error('Нет редактора');
  const { person, tab, current, roles } = x.people[0];
  const { machine, part, spare, installed } = x.parts[0];
  const maintenance = { kind: 'maintain', machine, part, spare, installed } satisfies RecoveryMeasure;
  const measures: RecoveryMeasure[] = [
    { kind: 'also', person, tab, role: roles[0] },
    { kind: 'roster', person, tab, shift: 'shift.a', current, from: x.transferDay },
    { kind: 'overtime', dept: 'wms', from: 'need', mode: 'finish' },
  ];
  const a = { ...blank, measures };
  const b = { ...blank, measures: [...measures, maintenance] };
  return { s, q, a, b, blank, maintenance, person, x };
}

test('решения директора без переноса. Срок перевода, обучение, режим и плановая замена', () => {
  const { s, q, a, b, blank, person, x, maintenance } = fixture();
  expect(validRecovery(db, s, blank)).toBe(false);
  const before = toSave(s);
  const v = ganttView(db, s, { ...q, combo: b, savedPlans: [a, b, blank] });
  expect(v.eligible).toEqual([JSON.stringify(a), JSON.stringify(b)]);
  expect(JSON.stringify(v.combined)).not.toContain('"budget"');
  expect(toSave(s)).toBe(before);
  for (const plan of [a, b]) {
    const c = fromSave(db, before);
    const notices = apply(db, c, { kind: 'recoverPlan', plan });
    expect(notices.some(n => n.kind === 'refused')).toBe(false);
    expect(c.people[person].also).toContain(x.people[0].roles[0]);
    expect(c.people[person].roster?.at(-1)).toEqual({ shift: 'shift.a', from: x.transferDay });
    expect(c.policy.wms).toBe('finish');
    expect(c.journal.some(r => r.d.kind === 'replace' && r.d.part === maintenance.machine + '/' + maintenance.part)).toBe(plan === b);
    expect(c.t).toBe(s.t);
    expect(check(db, fromSave(db, toSave(c)))).toEqual([]);
  }
}, 120000);

test('отказ по любой строке сохраняет кассу, персонал, заказы, резервы и журнал', () => {
  const { s, b, person, maintenance: m } = fixture();
  const plan = { ...b, shifts: [{ batch: 'B10', from: s.batches.B10.notBefore, notBefore: s.t }], fast: [fastOffer(db, s, 'P2')!] };
  const reject = (p: RecoveryPlan) => {
    const before = toSave(s);
    expect(apply(db, s, { kind: 'recoverPlan', plan: p })[0]).toMatchObject({ kind: 'refused', why: 'planChanged' });
    expect(toSave(s)).toBe(before);
  };
  expect(validRecovery(db, s, plan)).toBe(true);
  for (const row of b.measures) reject({ ...plan, measures: [...b.measures, row] });
  s.policy.wms = 'finish';
  reject(plan);
  s.policy.wms = 'need';
  s.people[person].tab++;
  reject(plan);
  s.people[person].tab--;
  const pt = s.parts[m.machine + '/' + m.part];
  pt.state = 'failed';
  reject(plan);
  pt.state = 'ok';
  s.spares[m.spare].qty = 1;
  const second = { ...pt, machine: 'copy', id: 'copy/' + m.part };
  s.parts[second.id] = second;
  reject({ ...plan, measures: [...b.measures, { ...m, machine: second.machine }] });
  second.plan = 'player';
  reject(plan);
}, 120000);

test('три сохранённых черновика сравниваются с одной очередью, у каждого своя парная оценка', () => {
  const { s, a, b } = fixture();
  const paid = { ...b, fast: [fastOffer(db, s, 'P2')!] };
  const json = toSave(s);
  const saved = [{ name: 'А', plan: a }, { name: 'Б', plan: b }, { name: 'В', plan: paid }];
  expect(canSave(saved.slice(0, 1), 'А', b)).toBe(false);
  expect(canSave(saved.slice(0, 1), 'Б', a)).toBe(false);
  expect(canSave(saved.slice(0, 1), 'Б', b)).toBe(true);
  expect(canSave(saved, 'Г', { ...a, measures: [] })).toBe(false);
  expect(restorePlans(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  expect(restorePlans([{ name: 'А', plan: {} }, null])).toEqual([]);
  const variants: Command[][] = [[], ...saved.map(({ plan }): Command[] => [{ kind: 'recoverPlan', plan }])];
  const output: FromPlan[] = [];
  planRun(db, { kind: 'run', id: 1, json, seeds: 2, days: 0, variants }, m => output.push(m));
  const runs = output.filter(m => m.kind === 'variant');
  expect(runs.map(r => r.index)).toEqual([0, 1, 2, 3]);
  expect(runs[0].impact).toBeUndefined();
  for (const r of runs.slice(1)) {
    expect(r.at).toBe(s.t);
    expect(r.impact?.delays.B10).toBeNull();
    expect(r.impact?.cash[1]).toBe(r.sum.cash[1] - runs[0].sum.cash[1]);
  }
  expect(runs[3].impact!.cash[1] - runs[2].impact!.cash[1]).toBe(-paid.fast[0].fee);
  expect(toSave(s)).toBe(json);
}, 120000);
