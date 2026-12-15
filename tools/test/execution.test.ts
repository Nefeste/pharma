import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { DAY } from '../../src/engine/core/calendar';
import { apply } from '../../src/engine/engine';
import { check } from '../../src/engine/invariants';
import { kpiPick, otIn, sincePeriod } from '../../src/engine/kpi';
import { observe } from '../../src/engine/plan/execution';
import { fastOffer } from '../../src/engine/plan/recoveryDraft';
import { fromSave, toSave } from '../../src/engine/save';
import type { Command, PlantState } from '../../src/engine/types';
import { ganttView } from '../../src/sim/plan';
import { planRun } from '../../src/sim/planHost';
import type { FromPlan } from '../../src/sim/protocol';
import { startWeek } from '../bench/first-week';

const planFor = (s: PlantState, id = 'B10') => ({
  at: s.t, shifts: [{ batch: id, from: s.batches[id].notBefore, notBefore: s.t }], fast: [fastOffer(db, s, 'P2')!],
});
const report = (s: PlantState) => s.planning.executions![0];

test('граница 14 суток. Промотка через границу равна остановке на ней, разбор не меняет ход', () => {
  const { s } = startWeek();
  const plan = planFor(s);
  apply(db, s, { kind: 'recoverPlan', plan });
  const json = toSave(s);
  expect(report(s).prediction).toBeUndefined();
  expect(report(s).fee).toBe(plan.fast[0].fee);
  const until = s.t + 14 * DAY;
  apply(db, s, { kind: 'advance', seconds: 3 * DAY });
  const loaded = fromSave(db, toSave(s));
  expect(report(loaded).closed).toBeUndefined();
  apply(db, loaded, { kind: 'advance', seconds: until - loaded.t });
  const r = report(loaded);
  const fact = r.closed!;
  expect(fact.at).toBe(until);
  expect(fact.ot).toBe(otIn(loaded, plan.at, until));
  expect(fact.margin).toBe(kpiPick(db, loaded, sincePeriod(loaded, plan.at), ['margin']).margin);
  expect(fact.cash).toBe(loaded.cash.balance);
  expect(fact.deliveries[0].came).toBe(loaded.pos.P2.came);
  expect(fact).toEqual(observe(db, loaded, r));
  const finished = fact.jobs.findIndex(j => j.end !== undefined);
  expect(finished).toBeGreaterThanOrEqual(0);
  const partial = structuredClone(r);
  partial.jobs[finished].stages = [];
  const actual = observe(db, loaded, partial).jobs[finished];
  expect(actual.end).toBe(fact.jobs[finished].end);
  expect(actual.rows).toEqual([]);
  const direct = fromSave(db, json);
  apply(db, direct, { kind: 'advance', seconds: 16 * DAY });
  expect(report(direct)).toEqual(r);
  const control = fromSave(db, json);
  delete control.planning.executions;
  apply(db, control, { kind: 'advance', seconds: 16 * DAY });
  delete direct.planning.executions;
  expect(toSave(direct)).toBe(toSave(control));
  expect(check(db, loaded)).toEqual([]);
  for (const [i, j] of r.jobs.entries()) {
    const observed = fact.jobs[i];
    if (observed.end === undefined || !j.stages.length) continue;
    const error = observed.end - j.stages.at(-1)!.to;
    expect(observed.rows.reduce((sum, row) => sum + row.gap + row.work, 0)).toBe(error);
    if (j.wait) expect(j.wait.to).toBeLessThanOrEqual(observed.end);
  }
}, 180000);

test('утверждение выбранного варианта сохраняет только его прогноз и не показывает будущий приход', () => {
  const { s } = startWeek();
  const a = { ...planFor(s), fast: [] };
  const b = planFor(s);
  const variants: Command[][] = [[], [{ kind: 'recoverPlan', plan: a }], [{ kind: 'recoverPlan', plan: b }]];
  const messages: FromPlan[] = [];
  const json = toSave(s);
  planRun(db, { kind: 'run', id: 1, variants, json, days: 14, seeds: 2 }, m => messages.push(m));
  const out = messages.filter(m => m.kind === 'variant');
  expect(out.map(r => r.index)).toEqual([0, 1, 2]);
  const p = out[2].prediction!;
  expect(p.cash).toEqual(out[2].sum.cash);
  expect(p.key).toBe(JSON.stringify(b));
  expect(p.margin?.[1]).toBe(Object.values(p.sales!).reduce((sum, x) => sum + x.value, 0));
  expect(toSave(s)).toBe(json);
  const wrong = fromSave(db, json);
  apply(db, wrong, { kind: 'recoverPlan', plan: b, prediction: out[1].prediction });
  expect(report(wrong).prediction).toBeUndefined();
  apply(db, s, { kind: 'recoverPlan', name: 'Б', plan: b, prediction: p });
  expect(report(s).prediction).toEqual(p);
  const loaded = fromSave(db, toSave(s));
  const before = toSave(loaded);
  const q = { view: 'gantt' as const, from: s.t, to: s.t + DAY, recovery: '' };
  const view = ganttView(db, loaded, q).executions![0];
  expect(view.name).toBe('Б');
  expect(view.final).toBe(false);
  expect(view.facts.deliveries[0].came).toBeUndefined();
  expect(view.facts.jobs.every(j => j.end === undefined)).toBe(true);
  expect(toSave(loaded)).toBe(before);
  loaded.pos.P2.truth = loaded.pos.P2.eta + DAY;
  expect(ganttView(db, loaded, q).executions![0]).toEqual(view);
}, 180000);

test('отказ не прерывает период, новое утверждение фиксирует прежний факт, остаются три записи', () => {
  const { s } = startWeek();
  for (const [i, id] of ['B10', 'B11', 'B12', 'B13'].entries()) {
    const plan = { ...planFor(s, id), fast: [] };
    apply(db, s, { kind: 'recoverPlan', plan, name: id });
    expect(report(s).name).toBe(id);
    if (i) expect(s.planning.executions![1].closed?.at).toBe(s.t);
    const json = toSave(s);
    expect(apply(db, s, { kind: 'recoverPlan', plan })[0]).toMatchObject({ kind: 'refused' });
    expect(toSave(s)).toBe(json);
    apply(db, s, { kind: 'advance', seconds: 60 });
  }
  expect(s.planning.executions!.map(r => r.name)).toEqual(['B13', 'B12', 'B11']);
  expect(report(s).closed).toBeUndefined();
}, 120000);

test('версия 58 не получает вымышленных прогнозов, в версии 59 сохранены стадии', async () => {
  const load = async (v: number) => fromSave(db, await Bun.file(new URL('./fixtures/save-v' + v + '.json', import.meta.url)).text());
  expect((await load(58)).planning.executions).toBeUndefined();
  expect(report(await load(59)).jobs.find(j => j.batch === 'B10')?.stages.length).toBe(6);
});
