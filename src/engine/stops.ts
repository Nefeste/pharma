// Один отказ на линии — одна запись журнала оборудования, в том числе после загрузки.
import type { ContentDb } from '../content/types';
import type { LineWait } from './line';
import { orderRisks } from './market';
import { resort } from './tasks';
import type { Line, Notice, Part, PlantState, StopKey, StopRecord } from './types';

export function stopAt(s: PlantState, key: StopKey) {
  for (let i = s.maintLog.length - 1; i >= 0; i--) {
    const e = s.maintLog[i];
    if (e.t < key.at) break;
    if (e.what === 'failure' && e.t === key.at && e.machine === key.machine && e.part === key.part) return e;
  }
}

export function startStop(db: ContentDb, s: PlantState, pt: Part, batch: string): StopRecord {
  const line = s.lines[pt.line!];
  (line.stops ??= []).push({ machine: pt.machine, part: pt.type, at: s.t });
  const sku = s.batches[batch].pack!.sku;
  const risks = orderRisks(db, s);
  const orders = Object.values(s.orders).filter(o => o.status === 'open' && o.lines.some(l => l.sku === sku))
    .sort((a, b) => a.due - b.due)
    .map(o => ({ id: o.id, short: risks.some(r => r.order === o.id && r.short.includes(sku)) }));
  return { orders };
}

// Выход остановлен из-за отказа, только если последняя машина сама отказала
// или цепочка пустых накопителей ведёт к ней. Остаток в накопителе даёт время.
export function observeStops(s: PlantState, line: Line, waits: (LineWait | undefined)[], notices: Notice[]) {
  const last = line.machines.length - 1;
  let root = last;
  while (waits[root]?.kind === 'feed') root--;
  const machine = line.machines[root];
  const pending: StopKey[] = [];
  for (const key of line.stops!) {
    const e = stopAt(s, key);
    const row = e?.stop;
    if (!row || e.batch !== line.batch) continue;
    if (row.stopped === undefined && machine.id === key.machine && machine.state === 'fail') {
      row.stopped = s.t;
      notices.push({ kind: 'lineFlow', machine: key.machine, at: s.t, resumed: false });
    }
    if (row.repaired !== undefined) {
      if (row.stopped === undefined) continue;
      if (line.machines[last].rate > 0) {
        row.resumed = s.t;
        notices.push({ kind: 'lineFlow', machine: key.machine, at: s.t, resumed: true });
        continue;
      }
    }
    pending.push(key);
  }
  if (pending.length) line.stops = pending;
  else delete line.stops;
}

export function activeStop(s: PlantState, key: StopKey) {
  const pt = s.parts[key.machine + '/' + key.part];
  if (!pt?.line || pt.state !== 'failed' || pt.failed !== key.at) return;
  const stop = stopAt(s, key)?.stop;
  if (!stop) return;
  return { stop, task: pt.task ? s.tasks[pt.task] : undefined };
}

export function chooseStop(s: PlantState, key: StopKey, kind: 'keep' | 'priority' | 'plan', name?: string) {
  const live = activeStop(s, key);
  if (!live || live.stop.choice) return false;
  if (kind === 'priority') {
    const task = live.task;
    if (!task || task.kind !== 'repair' || task.state !== 'open') return false;
    // Очередь открытых работ. Уже занятого слесаря не отзываем.
    task.prio++;
    resort(s);
  }
  live.stop.choice = { kind, at: s.t, ...(name ? { name } : {}) };
  return true;
}
