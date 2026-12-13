import { expect, test } from 'bun:test';
import { decideRecovery, reviewRecovery, type Incident, type Snapshot } from '../../src/engine/plan/recovery';
import { events, savedPlan } from '../bench/recovery';

const saved = savedPlan();

// Независимый перебор по четырём часам запуска. Для каждого — отложить или занять один
// из часов 6…16. Проверяем готовые наборы, не вызываем подбор людей и оценку движка.
function reference(kind: Incident['kind']) {
  const times = Array.from({ length: 12 }, (_, i) => i ? i + 5 : -1);
  const normal = [7, 10, 13, 16]; // B1, B2, A2, A3
  const waiting = kind === 'delay' ? [9, 12, 15, -1] : [12, 15, -1, -1];
  const setupBefore = kind === 'delay' ? [1, 0, 1, 0] : [1, 0, 0, 0];
  const setter = kind === 'absence' ? [6, 12, 13, 15] : [6, 7, 9, 12, 13, 15];
  let checked = 0, feasible = 0, complete = 0, net = -Infinity;
  const winners: number[][] = [];
  for (const b1 of times) for (const b2 of times) for (const a2 of times) for (const a3 of times) {
    const runs = [b1, b2, a2, a3];
    const order = [0, 1, 2, 3].filter(i => runs[i] >= 0).sort((a, b) => runs[a] - runs[b]);
    let last = 6, isB = false, served = 1, value = 50;
    const setup = [0, 0, 0, 0];
    let valid = true;
    for (const i of order) {
      const t = runs[i];
      const b = i < 2;
      setup[i] = Number(isB !== b);
      const end = t + 2 + setup[i];
      if (t < last || end > (t < 12 ? 12 : 18) || (setup[i] && !setter.includes(t)) ||
          (kind === 'delay' && b && t < 9) || (kind === 'outage' && t < 11 && end > 8)) {
        valid = false;
        break;
      }
      const until = (i === 0 ? 12 : 18) - end;
      const life = i === 2 ? 7 : 18;
      if (until >= 0 && until <= life) {
        value += b ? 100 : 90;
        if (i !== 2) served++;
      }
      value -= 40 + setup[i] * 8 + Math.max(0, Math.min(life, until));
      last = end;
      isB = b;
    }
    if (!valid) continue;
    for (let i = 0; i < 4; i++) {
      if (runs[i] === normal[i] && setup[i] === [1, 0, 1, 0][i]) continue;
      if (runs[i] === waiting[i] && setup[i] === setupBefore[i]) continue;
      if (normal[i] < 12 || (runs[i] >= 0 && runs[i] < 12)) value -= 3;
    }
    checked++;
    if (served === 4) feasible++;
    if (served > complete || (served === complete && value > net)) {
      complete = served;
      net = value;
      winners.length = 0;
    }
    if (served === complete && value === net) winners.push(runs);
  }
  return { checked, feasible, complete, net, winners };
}

test('три независимых сбоя, один снимок. Лучший итог и число вариантов совпадают с перебором', () => {
  const copy = structuredClone(saved);
  const expected = [
    ['setter', 61, 240, 183, 179, 4],
    ['material', 200, 238, 44, 38, 6],
    ['closed', 61, 180, 183, 119, 64],
  ];
  for (const [i, event] of events.entries()) {
    const r = reviewRecovery(saved, event);
    expect(reviewRecovery(saved, event)).toEqual(r);
    expect(r.baseline.net).toBe(244);
    expect(r.history).toEqual({ launches: saved.approved.slice(0, 1), spent: 40, consumed: ['A'] });
    expect(decideRecovery(r, null)).toEqual({ salesVersion: saved.salesVersion, launches: [...saved.approved], deferred: [] });
    const p = r.choices[0];
    expect(decideRecovery(r, 0).launches).toEqual(p.launches);
    expect(() => decideRecovery(r, 10)).toThrow('choice');
    expect([r.conflicts[0].reason, r.forced.net, p.net, p.loss, p.recovered, p.residual]).toEqual(expected[i]);
    const ref = reference(event.kind);
    expect([r.checked, r.feasible, p.otif?.complete, p.net]).toEqual([ref.checked, ref.feasible, ref.complete, ref.net]);
    expect(ref.winners).toContainEqual(p.lines.slice(1).map(l => l.from ?? -1));
    for (const q of [r.baseline, r.forced, p]) {
      expect(q.lines[0]).toEqual(r.baseline.lines[0]);
      expect(q.lines.reduce((v, l) => v + l.net, 0)).toBe(q.net);
      expect(q.revenue - q.cost - q.setup).toBe(q.margin);
      expect(q.margin - q.holding - q.fee).toBe(q.net);
      expect(q.stock.every(x => x.left >= 0 && x.used + x.left === x.received)).toBe(true);
      expect(q.stock.reduce((n, x) => n + x.used, 0)).toBe(q.launches.length);
    }
    expect(p.loss).toBe(p.recovered + p.residual);
    for (const key of ['loss', 'residual', 'recovered'] as const) {
      expect(p.deltas.reduce((v, l) => v + l[key], 0)).toBe(p[key]);
    }
  }
  expect(saved).toEqual(copy);
});

test('вынужденное ожидание бесплатно, договор важнее дохода, просрочка не исчезает при позднем выпуске', () => {
  const absence = reviewRecovery(saved, events[0]);
  expect(absence.choices[0].lines[1]).toMatchObject({ setter: 'S2', from: 6, start: 7, fee: 3 });
  const delay = reviewRecovery(saved, events[1]);
  expect(delay.choices[0].lines[1]).toMatchObject({ from: 9, to: 12, fee: 0 });
  expect(delay.choices[0].shifts[0]).toMatchObject({ behind: ['B2#1'], overdue: [] });
  expect(delay.choices[0].clear).toBe(2);
  expect(delay.forced.clear).toBeNull();
  const down = reviewRecovery(saved, events[2]);
  expect(down.feasible).toBe(0);
  expect(decideRecovery(down, 0).deferred).toEqual(['B1#1']);
  expect(down.bounds[1]).toMatchObject({ due: 12, end: 15 });
  expect(down.forced.lines[1]).toMatchObject({ status: 'late', cost: 40, revenue: 0 });
  expect(down.choices[0].lines[1]).toMatchObject({ status: 'pending', cost: 0, revenue: 0 });
  expect(down.choices[0].missed).toEqual(['B1']);
  expect(down.choices[0].clear).toBeNull();
  // При цене 42 выгоднее заменить прогноз договором в третьей смене, сохранив итог.
  const expensive = reviewRecovery({ ...saved, editCost: 42 }, events[1]).choices[0];
  expect(expensive).toMatchObject({ fee: 0, recovered: 0, missed: [] });
  expect(expensive.lines[3].status).toBe('pending');
  const costly = reviewRecovery({ ...saved, editCost: 500 }, events[0]);
  expect(costly.choices[0].missed).toEqual([]);
  expect(costly.choices[0].recovered).toBeLessThan(0);
});

test('середина работы закреплена, остановка внутри неё и заднее число отклоняются', () => {
  const active = { ...saved, now: 8 };
  const r = reviewRecovery(active, { kind: 'outage', from: 10, to: 18 });
  expect(r.history.spent).toBe(88);
  expect(r.history.consumed).toEqual(['A', 'B']);
  expect(r.choices[0].launches).toEqual(saved.approved.slice(0, 2));
  expect(r.choices[0].lines[1]).toEqual(r.baseline.lines[1]);
  expect(r.bounds[2].end).toBeNull();
  expect(() => reviewRecovery(active, events[2])).toThrow('interrupted');
  expect(() => reviewRecovery(active, { kind: 'absence', person: 'P2', from: 8, to: 9 })).toThrow('interrupted');
  expect(() => reviewRecovery(active, events[1])).toThrow('receipt');
  expect(() => reviewRecovery(active, events[0])).toThrow('interval');
  expect(() => reviewRecovery({ ...saved, receipts: saved.receipts.slice(0, 1) }, events[0])).toThrow('approved');
});

test('несовместимые обязательства оставляют выбор, одна поставка не покрывает два назначения', () => {
  const jobs = saved.input.jobs.slice(0, 2).map(j => ({ ...j, format: 'A', due: 12 }));
  const s: Snapshot = {
    ...saved, input: { ...saved.input, jobs }, approved: jobs.map((j, i) => ({ id: j.id, from: 6 + i * 2 })),
    receipts: [{ id: 'a', format: 'A', at: 0, units: 1 }, { id: 'b', format: 'A', at: 6, units: 1 }],
  };
  const result = reviewRecovery(s, { kind: 'delay', receipt: 'b', until: 18 });
  expect(result.feasible).toBe(0);
  expect(result.choices.map(c => c.missed[0]).sort()).toEqual(['A1', 'B1']);
  expect(result.choices.every(c => c.stock[0].used === 1 && c.stock[0].left === 0)).toBe(true);
  const single = reviewRecovery({ ...s, input: { ...s.input, jobs: jobs.map(j => ({ ...j, sale: 'all' })) } },
    { kind: 'delay', receipt: 'b', until: 18 });
  expect(single.choices[0].otif).toEqual({ complete: 0, total: 1 });
  expect(single.choices[0].shortage).toBe(1);
});
