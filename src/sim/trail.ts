// Планёрка. Распоряжение и его исполнение могут разделять несколько смен.
// Восстанавливаем последовательность по журналу, включая записи в одну секунду.
import type { ContentDb } from '../content/types';
import { batchNo } from '../engine/batchno';
import { DAY, momentOf } from '../engine/core/calendar';
import { goalValue } from '../engine/goals';
import type { PlantState } from '../engine/types';
import { labOrder } from './lab';

interface Step {
  t: number;
  player: boolean;
  decision: 'hold' | 'release' | 'reject';
}

function series(s: PlantState, since: number) {
  const records = new Map<string, Step[]>();
  for (const { by, d, t } of s.journal) {
    if (d.kind !== 'batch' || (by !== 'player' && by !== 'qp')) continue;
    const steps = records.get(d.batch) ?? [];
    steps.push({ t, player: by === 'player', decision: d.decision });
    records.set(d.batch, steps);
  }
  // Серия из письма остаётся видна и при решении довериться коллеге.
  const letter = s.heads.letters?.find(l => l.id === 'let.c1.release');
  if (letter?.thing && !records.has(letter.thing)) records.set(letter.thing, []);
  return [...records].flatMap(([id, steps]) => {
    const b = s.batches[id];
    const last = steps.at(-1);
    const prompt = letter?.thing === id ? letter.at : undefined;
    if (!b || (prompt === undefined && !steps.some(r => r.player))) return [];
    const at = last?.t ?? prompt!;
    if (at < since && !b.held && !b.decision) return [];
    // Считаем от фактического удержания до решения уполномоченного лица.
    // Повторное распоряжение само по себе серию ещё не освобождает.
    let heldFrom: number | undefined;
    let heldFor = 0;
    for (const row of steps) {
      if (row.player) continue;
      if (row.decision === 'hold') heldFrom ??= row.t;
      else if (heldFrom !== undefined) {
        heldFor += row.t - heldFrom;
        heldFrom = undefined;
      }
    }
    if (heldFrom !== undefined && b.held) heldFor += s.t - heldFrom;
    return [{ at, id: Number(id.slice(1)), code: batchNo(b.code), steps, heldFor,
      pending: !!b.decision || !last, held: !!b.held, prompt }];
  }).sort((a, b) => Number(b.held) - Number(a.held) || b.at - a.at);
}

function priority(db: ContentDb, s: PlantState, since: number) {
  const lots = Object.values(s.lots).filter(l => l.rush);
  if (!lots.length) return [];
  const queue = labOrder(db, s);
  return lots.flatMap(l => {
    const closed = l.status === 'released' || l.status === 'rejected';
    if (closed && (l.since ?? -1) < since || l.status === 'blocked') return [];
    const tests = l.sample ? s.samples[l.sample]?.tests ?? [] : [];
    const pos = queue.get(l.id);
    const b = l.batch && s.batches[l.batch];
    const code: [number, number, number] = [l.code.y, l.code.m, l.code.n];
    return [{ lot: l.id, code, batch: b ? batchNo(b.code) : undefined,
      rank: pos?.rank, wait: pos && s.tasks[pos.task].why,
      done: tests.filter(k => s.tests[k]?.state === 'done').length, total: tests.length,
      outcome: closed ? l.status : undefined, at: closed ? l.since : undefined }];
  });
}

export function decisionTrail(db: ContentDb, s: PlantState) {
  // От понедельника до следующего понедельника включительно.
  const since = s.t - momentOf(s.start, s.t).sec - 7 * DAY;
  const batches = series(s, since);
  const samples = priority(db, s, since);
  const e = s.planning.executions?.[0];
  const plan = e && (!e.closed || e.closed.at >= since) ? {
    at: e.plan.at, name: e.name, until: e.until, fee: e.fee, ...(e.stop ? { stop: e.stop } : {}),
    closed: e.closed && { at: e.closed.at, released: e.closed.released,
      onTime: e.closed.orders.filter(o => o === 'shipped').length, orders: e.orders.length },
  } : undefined;
  if (!plan && !batches.length && !samples.length) return undefined;
  const goal = db.scenarios[s.scenario].goals.find(g => g.kind === 'released');
  const value = goal && goalValue(db, s, goal);
  return { batches, samples, plan, goal: goal && value !== undefined ? { value, target: goal.v } : undefined };
}
