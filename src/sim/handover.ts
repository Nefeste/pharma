// Только наблюдения и участники. Даже для уже проверенного результата
// журналу передачи не нужны числа испытаний или скрытые причины.
import type { ContentDb } from '../content/types';
import { batchNo } from '../engine/batchno';
import { DAY, momentOf } from '../engine/core/calendar';
import { nextReview } from '../engine/handover';
import { ventilationWatts } from '../engine/cash';
import { signal } from '../engine/environment';
import { planOf } from '../engine/plant';
import { knows, needOf, rowsOf } from '../engine/quals';
import { takesAt } from '../engine/staff';
import { reviewPool } from '../engine/tasks';
import { codeOfRev } from '../engine/train';
import type { PlantState } from '../engine/types';

function who(s: PlantState, id?: string) {
  const p = id && (s.people[id] ?? s.hiring.former[id]);
  return p ? { id, tab: p.tab, role: p.role, current: !!s.people[id] } : undefined;
}

function batch(s: PlantState, id?: string) {
  const b = id && s.batches[id];
  return b ? { n: Number(b.id.slice(1)), code: batchNo(b.code) } : undefined;
}

export function reviews(db: ContentDb, s: PlantState, batchId?: string) {
  const tasks = new Map(Object.values(s.tasks).filter(t => t.kind === 'review').map(t => [t.test, t]));
  return Object.values(s.tests).flatMap(q => {
    const pass = q.transfer;
    if (!pass && q.state !== 'review') return [];
    if (!batchId && q.done !== undefined && q.done < s.t - DAY) return [];
    const lot = s.lots[s.samples[q.sample]?.lot];
    if (!lot || (batchId && lot.batch !== batchId)) return [];
    const t = tasks.get(q.id);
    const measured = pass?.measured ?? t?.created;
    if (measured === undefined) return [];
    const open = t?.state === 'open';
    const pool = open ? reviewPool(db, s, t) : undefined;
    const accepted = pass?.accepted ?? t?.times?.[0];
    return [{ id: q.id, method: q.method, lot: [lot.code.y, lot.code.m, lot.code.n] as const,
      batch: batch(s, lot.batch), measured, author: who(s, q.by), accepted, done: q.done,
      checker: who(s, q.checker ?? t?.people[0]), wait: (accepted ?? s.t) - measured,
      passed: pass?.at, by: pass?.by, until: pass?.until ?? (open ? nextReview(db, s, t) : undefined),
      pool: pool && { on: pool.on, qualified: pool.qualified, why: pool.why,
        ready: pool.ready.map(p => who(s, p.id)!) } }];
  }).sort((a, b) => Number(a.done !== undefined) - Number(b.done !== undefined) || a.measured - b.measured);
}

export function qualifications(db: ContentDb, s: PlantState) {
  const day = momentOf(s.start, s.t).day;
  const ahead = db.scenarios[s.scenario].training.ahead;
  const tasks = Object.values(s.tasks);
  return Object.values(s.people).flatMap(p => rowsOf(db, p).flatMap(code => {
    const rec = p.train[code];
    if (!rec || rec.until > day + ahead || !knows(db, p, code, day)) return [];
    const study = tasks.find(t => t.trainee === p.id && t.doc && codeOfRev(db, t.doc) === code);
    const related = tasks.filter(t => !t.not?.includes(p.id) && (t.people.includes(p.id) ||
      (t.state === 'open' && t.roles.includes(p.role))) && needOf(db, s, t).includes(code));
    return [{ person: who(s, p.id)!, code, until: rec.until, left: rec.until - day,
      on: takesAt(db, s, p, s.t), busy: !!p.task, study: study?.kind, active: study?.state === 'busy',
      jobs: [...new Set(related.map(t => t.kind))] }];
  })).sort((a, b) => a.until - b.until || a.person.tab - b.person.tab);
}

export function roomLog(db: ContentDb, s: PlantState, room: string) {
  const r = s.rooms[room];
  if (!r) return;
  const readings = r.readings ?? [];
  const plant = planOf(db, s.plan).plant;
  const i = plant.rooms.findIndex(x => x.id === room);
  const c = r.climate;
  return { i, id: room, type: r.type, phase: r.phase,
    climate: c && { trend: c.trend, eco: !!c.eco, saving: Math.floor(ventilationWatts(plant, plant.rooms[i]) / 4),
      hold: c.hold && { at: c.hold.at, dev: c.hold.dev && Number(c.hold.dev.slice(1)),
        due: s.plan.lines.map(l => s.lines[l.id]?.environment).find(e => e?.room === room && e.at === c.hold?.at)?.choice?.due ?? c.hold.due } },
    changes: (r.changes ?? []).map(c => ({ at: c.at, phase: c.phase, batch: batch(s, c.batch) })).reverse(),
    readings: readings.map((e, i) => ({ at: e.at, phase: e.phase, job: e.job, sample: e.sample,
      state: signal(e, readings[i - 1]), batch: batch(s, e.batch), operator: who(s, e.operator) })).reverse() };
}
