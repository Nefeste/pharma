// Сопоставляем конец стадий в расписании с тем же событием в движке. Только для разработчика.
import { version } from '../../package.json';
import { db } from '../../src/content';
import { DAY } from '../../src/engine/core/calendar';
import { fingerprint } from '../../src/engine/core/hash';
import { apply } from '../../src/engine/engine';
import { check } from '../../src/engine/invariants';
import { range, runSeed } from '../../src/engine/plan/run';
import { forecast } from '../../src/engine/plan/schedule';
import { fromSave } from '../../src/engine/save';
import type { Command, PlantState, Task } from '../../src/engine/types';
import { startWeek } from './first-week';

interface Interval { stage: string; from: number; to: number }
interface Pair { original: Interval[]; shifted: Interval[] }

// Интервал до первой стадии отсчитываем от общего снимка. Далее — от конца предыдущей.
export function compareTiming(stages: string[], plan: Pair, run: Pair, start: number) {
  for (const rows of [plan.original, plan.shifted, run.original, run.shifted]) {
    if (!stages.length || rows.length !== stages.length || rows.some((r, i) =>
      r.stage !== stages[i] || r.from < (i ? rows[i - 1].to : start) || r.to < r.from)) return null;
  }
  const change = ({ original: a, shifted: b }: Pair, i: number) => {
    const prior = i ? b[i - 1].to - a[i - 1].to : 0;
    const begin = b[i].from - a[i].from;
    const end = b[i].to - a[i].to;
    return { gap: begin - prior, work: end - begin, end };
  };
  const rows = stages.map((stage, i) => {
    const expected = change(plan, i);
    const observed = change(run, i);
    return { stage, expected, observed, gapError: observed.gap - expected.gap, workError: observed.work - expected.work };
  });
  const last = rows[rows.length - 1];
  const error = last.observed.end - last.expected.end;
  if (rows.reduce((sum, r) => sum + r.gapError + r.workError, 0) !== error) throw new Error('timing');
  return { predicted: last.expected.end, observed: last.observed.end, error, rows };
}

type Job = Pick<Task, 'kind' | 'batch' | 'room' | 'created' | 'people'> & {
  id: string; from: number; to: number; waits: { from: number; why: Task['why'] }[];
};

// Снимаем переходы после событий, не меняя очереди, времени, приоритетов или исполнителей.
function execute(s: PlantState, shift: Extract<Command, {kind: 'shift'}> | null, seed: number | null, target: string, days: number) {
  const p = seed === null ? s : runSeed(db, s, [], { seeds: 1, days: 0, twin: true }, seed);
  if (shift && apply(db, p, shift).some(n => n.kind === 'refused')) throw new Error('shift');
  const jobs = new Map<string, Job>();
  const waits = new Map<string, Job['waits']>();
  const kits: { batch: string; pack: boolean; from: number; to: number }[] = [];
  let active: typeof kits[number] | undefined;
  const batch = p.batches[target];
  const n = db.recipes[batch.recipe].stages.length;
  const capture = () => {
    if (batch.records.length === n) return true;
    const holder = Object.values(p.batches).find(b => b.status === 'kitting' || b.pack?.state === 'kitting');
    if (active && active.batch !== holder?.id) {
      active.to = p.t;
      active = undefined;
    }
    if (holder && !active) {
      active = { batch: holder.id, pack: holder.status === 'packing', from: p.t, to: p.t };
      kits.push(active);
    }
    for (const t of Object.values(p.tasks)) {
      if (jobs.has(t.id)) continue;
      const history = waits.get(t.id) ?? [];
      if (t.why && history.at(-1)?.why !== t.why) {
        history.push({ from: t.since!, why: t.why });
        waits.set(t.id, history);
      }
      if (t.times) jobs.set(t.id, { id: t.id, kind: t.kind, batch: t.batch, room: t.room, created: t.created,
        people: [...t.people], from: t.times[0], to: t.times[4], waits: history });
    }
    return true;
  };
  capture();
  apply(db, p, { kind: 'advance', seconds: days * DAY }, capture);
  const errors = check(db, p);
  if (errors.length) throw new Error(errors.join('\n'));
  const records = batch.records.map(r => ({ stage: r.stage, from: r.start, to: r.end }));
  const until = records.at(-1)?.to ?? p.t;
  const from = batch.notBefore;
  const rooms = new Set(batch.records.map(r => r.room));
  const relevant = [...jobs.values()].filter(j => j.to >= from && j.from < until &&
    (j.batch === target || (shift && j.batch === shift.batch) || (j.room && rooms.has(j.room))));
  return { records, issued: batch.issued, kits: kits.filter(k => k.to >= from && k.from < until), jobs: relevant };
}

export function delayStudy(seeds = [0, 1, 2]) {
  const { json, point } = startWeek().toLetter(false);
  const s = fromSave(db, json);
  const days = 5;
  const target = 'B8';
  const stages = db.recipes[s.batches[target].recipe].stages.map(st => st.id);
  const change = { batch: 'B7', notBefore: s.batches.B7.notBefore + DAY };
  const shift = { kind: 'shift', ...change, by: 'player' } satisfies Command;
  const bars = (edited: boolean) => forecast(db, s, edited ? [change] : [], [], [], s.t + days * DAY).bars
    .filter(b => b.batch === target && b.kind === 'stage')
    .map(b => ({ stage: b.stage!, from: b.from, to: b.to }));
  const plan = { original: bars(false), shifted: bars(true) };
  const pair = (seed: number | null) => {
    const original = execute(fromSave(db, json), null, seed, target, days);
    const shifted = execute(fromSave(db, json), shift, seed, target, days);
    const timing = compareTiming(stages, plan, { original: original.records, shifted: shifted.records }, s.t);
    return { seed, timing, original, shifted };
  };
  const game = pair(null);
  const twins = seeds.map(pair);
  const values = twins.flatMap(r => r.timing ? [r.timing.observed] : []);
  const estimate = values.length === seeds.length ? range(values) ?? null : null;
  return { version, scenario: s.scenario, seed: s.seed, point, start: s.t, days, shift, target, plan, game, twins,
    range: estimate, unchanged: fingerprint(s) === point };
}

if (import.meta.main) console.log(JSON.stringify(delayStudy(), null, 2));
