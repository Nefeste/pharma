// Смена в «Сейчас». У задания и у потерь линии разные границы учёта.
import type { ContentDb } from '../content/types';
import { DAY } from '../engine/core/calendar';
import { lineWaits } from '../engine/line';
import { qualifications, reviews, roomLog } from './handover';
import { roomEvent } from './environment';
import { stopRows } from './stops';
import { batchNo } from '../engine/batchno';
import { orderRisks } from '../engine/market';
import { planOf } from '../engine/plant';
import type { Batch, PlantState } from '../engine/types';
import { repairState } from './report';
import { floorLines, type FloorBoard } from './floor';

export function paceOf(board: FloorBoard) {
  // Неполный час входит в общий выпуск, но ему ещё рано ставить в пару план часа.
  const hours = board.hours.slice(0, board.now ?? board.hours.length);
  if (!hours.length || !board.plan || hours.some(h => h.fact === undefined)) return undefined;
  const plan = hours.reduce((sum, h) => sum + h.plan, 0);
  const fact = hours.reduce((sum, h) => sum + h.fact!, 0);
  return { count: hours.length, plan, fact, delta: fact - plan };
}

const label = (b: Batch) => ({ bn: Number(b.id.slice(1)), code: batchNo(b.code) });

export function shiftView(db: ContentDb, s: PlantState) {
  const layout = planOf(db, s.plan).plant;
  const batches = Object.values(s.batches);
  const orders = Object.values(s.orders).filter(o => o.status === 'open');
  const risks = orderRisks(db, s);
  const failed = Object.values(s.parts).filter(p => p.state === 'failed');
  const tasks = Object.values(s.tasks);
  const lines = floorLines(db, s).map(({ n, board, sum, machines }) => {
    const line = s.lines[layout.lines[n].id];
    const b = line?.batch ? s.batches[line.batch] : undefined;
    const sku = b?.pack?.sku;
    // Риск относится к позиции заказа. Нельзя приписать его остановке этой машины.
    const demand = sku ? orders.filter(o => o.lines.some(x => x.sku === sku)).map(o => ({
      order: o.id, n: Number(o.id.slice(1)), due: o.due, short: risks.some(r => r.order === o.id && r.short.includes(sku)),
    })).sort((a, b) => a.due - b.due) : [];
    const waits = line ? lineWaits(db, s, line) : [];
    const equipment = machines.map((_, k) => {
      const m = line?.machines[k];
      const fault = failed.find(p => p.machine === m?.id);
      return { type: layout.lines[n].machines[k].type, state: m?.state, wait: waits[k],
        fault: fault && { since: fault.failed, repair: repairState(s, fault.task) } };
    });
    return { n, environment: line && roomEvent(s, line, n), room: roomLog(db, s, layout.lines[n].room), board, pace: board && paceOf(board), sum, equipment, demand,
      batch: b ? label(b) : undefined,
      finished: board ? batches.flatMap(x => {
        const p = x.pack;
        return p && p.line === line?.id && p.end !== undefined && p.end >= board.from &&
          p.end < (board.to ?? board.ends) && p.end <= s.t ? [{ ...label(x), at: p.end }] : [];
      }).sort((a, b) => b.at - a.at) : [] };
  });
  const queue = batches.flatMap(b => {
    if (b.status !== 'fg') return [];
    const task = tasks.find(t => t.batch === b.id && (t.kind === 'fgCheck' || t.kind === 'qpDecide'));
    const step: 'decision' | 'check' | 'held' | 'transfer' | 'pending' = task?.kind === 'qpDecide' ? 'decision' : task?.kind === 'fgCheck' ? 'check'
      : b.held ? 'held' : b.checked === undefined ? 'transfer' : 'pending';
    return [{ ...label(b), step, busy: task?.state === 'busy', wait: task?.why }] as const;
  });
  const rooms = layout.rooms.flatMap(r => {
    const log = s.rooms[r.id]?.phase && roomLog(db, s, r.id);
    return log ? [log] : [];
  });
  return { at: s.t, rooms, lines, queue, reviews: reviews(db, s), due: qualifications(db, s), stops: stopRows(db, s, s.t - DAY) };
}
