// Итог остановки. Для сравнения берём целые часы той же смены без часа отказа и пуска.
import type { ContentDb } from '../content/types';
import { batchNo } from '../engine/batchno';
import { HOUR } from '../engine/core/calendar';
import { planOf } from '../engine/plant';
import { activeStop } from '../engine/stops';
import type { PlantState } from '../engine/types';
import { hourPlan } from './floor';

function pace(s: PlantState, line: string, at: number, resumed?: number) {
  const shift = s.shiftTasks.slice().reverse().find(x => x.line === line && x.from <= at && at < (x.to ?? x.ends ?? 0));
  if (!shift?.hours || !shift.ends) return {};
  const plans = hourPlan(shift.plan, Math.max(1, Math.round((shift.ends - shift.from) / HOUR)));
  const hours = shift.hours.map((fact, i) => ({ from: shift.from + i * HOUR, fact, plan: plans[i] }));
  return {
    before: hours.slice().reverse().find(h => h.from + HOUR <= at),
    after: resumed === undefined ? undefined : hours.find(h => h.from >= resumed),
    total: shift.to === undefined ? undefined : { fact: shift.fact, plan: shift.plan },
  };
}

export function stopRows(db: ContentDb, s: PlantState, since: number, until = s.t + 1) {
  const lines = planOf(db, s.plan).plant.lines;
  return s.maintLog.flatMap(e => {
    const r = e.stop;
    if (!r || e.t >= until || !e.batch) return [];
    const b = s.batches[e.batch];
    if (!b?.pack) return [];
    const n = lines.findIndex(l => l.id === b.pack!.line);
    const k = lines[n]?.machines.findIndex(m => m.id === e.machine);
    if (k === undefined || k < 0) return [];
    const done = r.resumed ?? (r.stopped === undefined ? r.repaired : b.pack.end);
    if (done !== undefined && done < since) return [];
    const key = { at: e.t, machine: e.machine, part: e.part };
    const live = activeStop(s, key);
    const task = live?.task;
    const orders = r.orders.flatMap(x => {
      const o = s.orders[x.id];
      return o ? [{ n: Number(o.id.slice(1)), short: x.short, due: o.due, status: o.status }] : [];
    });
    return [{ key, n, k, type: lines[n].machines[k].type, bn: Number(b.id.slice(1)), code: batchNo(b.code),
      active: !!live, choice: r.choice, stopped: r.stopped, resumed: r.resumed, repaired: r.repaired,
      ended: b.pack.end, spare: r.spare, started: r.started ?? task?.times?.[0],
      queued: task?.state === 'open', wait: task?.why, orders, pace: pace(s, b.pack.line, e.t, r.resumed) }];
  }).reverse();
}

export type StopRow = ReturnType<typeof stopRows>[number];
