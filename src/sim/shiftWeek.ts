// Семь календарных дней. Смены относятся ко дню закрытия, серии — ко дню выпуска всего завода.
import { lineSum } from './report';
import type { ContentDb } from '../content/types';
import { batchNo } from '../engine/batchno';
import { DAY, HOUR, momentOf } from '../engine/core/calendar';
import { share, cleanBatch } from '../engine/kpi';
import { coversOn } from '../engine/leave';
import { crews } from '../engine/line';
import { planOf } from '../engine/plant';
import { lacking, needFor } from '../engine/quals';
import { canTake, shiftEnd } from '../engine/staff';
import type { Line, PlantState, ShiftTask } from '../engine/types';

export interface ShiftWeekQuery { view: 'shiftWeek'; line: number }
export type ShiftWeekView = ReturnType<typeof shiftWeekView>;

function staffing(db: ContentDb, s: PlantState, line: Line, day: number) {
  const need = needFor(db, 'crew', { machines: line.machines.map(m => m.type) });
  const cover = coversOn(s, day);
  return crews(db, line).map(({ role, n }) => {
    const people = Object.values(s.people).flatMap(p => {
      if (p.role !== role && !cover.get(p.id)?.includes(role)) return [];
      const task = p.task ? s.tasks[p.task] : undefined;
      const assigned = task?.kind === 'crew' && task.line === line.id && task.roles[0] === role;
      const on = shiftEnd(db, s, p) !== undefined;
      if (!on && !assigned) return [];
      const miss = lacking(db, p, need, day);
      const until = !miss && need.length ? Math.min(...need.map(code => p.train[code].until)) : undefined;
      return [{ n: Number(p.id.slice(1)), tab: p.tab, on, miss, until, work: task?.kind,
        free: !miss && canTake(db, s, p), assigned, here: assigned && !!task.times && task.times[1] <= s.t }];
    });
    // Один заместитель может подходить нескольким ролям. Итого по ролям не суммируем.
    return { role, need: n, people, on: people.filter(p => p.on).length,
      qualified: people.filter(p => p.on && !p.miss).length, free: people.filter(p => p.free).length,
      here: people.filter(p => p.here).length, assigned: people.filter(p => p.assigned).length };
  });
}

function closed(t: ShiftTask, to: number, fact: number) {
  return { shift: t.shift, from: t.from, to, plan: t.plan, fact, hours: t.hours?.slice(),
    rate: to > t.from ? Math.round(fact * HOUR / (to - t.from)) : undefined,
    attainment: share(fact, t.plan), coverage: t.crew && share(t.crew.here, t.crew.need),
    crew: t.crew && { ...t.crew } };
}

export function shiftWeekView(db: ContentDb, s: PlantState, q: ShiftWeekQuery) {
  const lines = planOf(db, s.plan).plant.lines;
  const line = s.lines[lines[q.line]?.id];
  const today = momentOf(s.start, s.t);
  const first = s.t - today.sec - 6 * DAY;
  const shifts: ReturnType<typeof closed>[] = [];
  const live: { shift: string; from: number; plan: number; fact: number }[] = [];
  if (line) for (const t of s.shiftTasks) {
    if (t.line !== line.id || t.from > s.t) continue;
    if (t.to === undefined) {
      live.push({ shift: t.shift, from: t.from, plan: t.plan, fact: line.packs + line.made - t.start });
    } else if (t.to >= first && t.to <= s.t && t.fact !== undefined) shifts.push(closed(t, t.to, t.fact));
  }
  shifts.sort((a, b) => a.to - b.to || a.from - b.from);
  const samples = Array.from({ length: 7 }, () => [] as { bn: number; code: string; clean: boolean }[]);
  for (const b of Object.values(s.batches)) {
    if (b.status !== 'released' || b.released === undefined || b.released < first || b.released > s.t) continue;
    samples[Math.floor((b.released - first) / DAY)].push({ bn: Number(b.id.slice(1)), code: batchNo(b.code), clean: cleanBatch(s, b) });
  }
  const days = samples.map((batches, i) => {
    const clean = batches.filter(b => b.clean).length;
    const loss = s.losses.find(d => d.day === today.day - 6 + i);
    const oee = line && lineSum(q.line, loss?.lines[line.id]).oee;
    return { from: first + i * DAY, oee, batches, clean, rft: share(clean, batches.length) };
  });
  const clean = days.reduce((n, d) => n + d.clean, 0);
  const count = days.reduce((n, d) => n + d.batches.length, 0);
  return { view: 'shiftWeek' as const, at: s.t, line: q.line, lines: lines.length,
    shifts, live, crew: line ? staffing(db, s, line, today.day) : [], days, clean, count, rft: share(clean, count) };
}
