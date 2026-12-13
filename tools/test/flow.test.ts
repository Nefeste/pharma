import { expect, test } from 'bun:test';
import { compareFlow, type FlowInput } from '../../src/engine/plan/flow';
import { input } from '../bench/flow';

test('спрос один, графики разные. Часы людей и линии сходятся по каждому заданию', () => {
  const copy = structuredClone(input);
  const r = compareFlow(input);
  expect(input).toEqual(copy);
  expect(compareFlow(input)).toEqual(r);
  expect([r.checked, r.feasible]).toEqual([7992, 1800]);
  expect(r.requested.map(row => row.shifts[0].excess)).toEqual([8, 4, 2]);
  expect(r.fifo?.usage[0].shifts.map(s => s.required)).toEqual([5, 6, 3]);
  expect(r.level?.usage[0].shifts.map(s => s.required)).toEqual([4, 3, 5]);
  expect(r.fixed!.details.map(d => d.id)).toEqual(input.jobs.map(j => j.id));
  expect(r.fixed!.setups).toBe(r.fifo!.setups);
  expect(r.fixed!.net - r.fifo!.net).toBe(105);
  expect(r.best!.net - r.fixed!.net).toBe(18);
  for (const plan of [r.fifo!, r.fixed!, r.grouped!, r.level!, r.best!]) {
    expect(plan.otif).toEqual({ total: 4, complete: 4 });
    expect(plan.usage.flatMap(u => u.shifts).every(s => s.excess === 0)).toBe(true);
    expect(plan.details.map(d => d.id).sort()).toEqual(input.jobs.map(j => j.id).sort());
    const taken = new Set<string>();
    let hours = 0;
    for (const d of plan.details) {
      const job = input.jobs.find(j => j.id === d.id)!;
      const wait = Object.values(d.reasons).reduce((sum, n) => sum + n, 0);
      expect(wait).toBe(d.from - job.ready);
      hours += wait;
      for (let h = d.from; h < d.to; h++) {
        const worker = input.crew.find(p => p.id === (h < d.start ? d.setter : d.operator))!;
        expect(worker.free[h] && worker.formats.includes(job.format) && input.line[h]).toBe(true);
        expect(taken.has(worker.id + '/' + h)).toBe(false);
        taken.add(worker.id + '/' + h);
      }
    }
    expect(hours).toBe(Object.values(plan.waits).reduce((sum, n) => sum + n, 0));
    for (const field of ['net', 'revenue', 'cost', 'stockHours', 'holding', 'setupCost'] as const) {
      expect(plan.details.reduce((sum, d) => sum + d[field], 0)).toBe(plan[field]);
    }
    expect(plan.cost).toBe(200);
    expect(plan.net).toBe(plan.revenue - plan.cost - plan.setups * input.setupCost - plan.stockHours * input.holdingCost);
  }
  expect([r.fifo, r.grouped, r.level, r.best].map(p => [p!.setups, p!.expired, p!.net])).toEqual([
    [4, 1, 121], [1, 1, 156], [2, 0, 237], [2, 0, 244],
  ]);
});

test('смена без мощности, другой наряд, отсутствие допуска и граница годности', () => {
  const job = { ...input.jobs[0], ready: 0, due: 12, shelf: 2 };
  const small: FlowInput = {
    ...input, jobs: [job], line: input.line.map((_, h) => h >= 6),
    crew: input.crew.map(c => ({ ...c, free: c.free.map((on, h) => on && h !== 6 && h !== 7) })),
  };
  const r = compareFlow(small);
  expect(r.requested[0].shifts[0]).toMatchObject({ required: 2, available: 0, excess: 2, utilization: null });
  expect(r.fifo!.details[0]).toMatchObject({ from: 8, to: 10, operator: 'P2', status: 'sold' });
  expect(r.fifo!.waits.operator).toBe(2);
  expect(r.fifo!.waits.planned).toBe(0);
  const no = compareFlow({ ...small, crew: small.crew.map(c => ({ ...c, formats: [] })) });
  expect(no.checked).toBe(0);
  expect(no.best).toBeNull();
  const late = compareFlow({ ...small, jobs: [{ ...job, due: 9 }] });
  expect(late.fifo!.missed).toEqual([job.sale]);
  expect(late.best).toBeNull();
  expect(() => compareFlow({ ...small, crew: [...small.crew, small.crew[0]] })).toThrow('crew');
});

test('на двух работах сверяем число расписаний вручную, простой не списывается', () => {
  const a = { ...input.jobs[0], work: 2, due: 6 };
  const b = { ...a, id: 'other', sale: 'other' };
  const short = { ...input, jobs: [a, b], line: input.line.slice(0, 6), crew: input.crew.map(c => ({ ...c, free: c.free.slice(0, 6) })) };
  const r = compareFlow(short);
  // Три промежутка для двух пустых часов — шесть вариантов на каждый порядок.
  expect(r.checked).toBe(12);
  expect(r.best?.usage[0].shifts[0].reserve).toBe(2);
  expect(r.best?.usage[0].spread).toBeNull();
  expect(r.best?.net).toBe(180 - 80 - 2);
});

test('частичная отгрузка не закрывает договор, затраты списаны один раз', () => {
  const a = { ...input.jobs[0], due: 2 };
  const b = { ...a, id: 'part2' };
  const r = compareFlow({ ...input, jobs: [a, b] });
  expect(r.fifo?.otif).toEqual({ complete: 0, total: 1 });
  expect(r.fifo?.details[1]).toMatchObject({ status: 'late', revenue: 0, net: -40, stockHours: 0 });
  expect(r.fifo?.net).toBe(10);
  expect(r.feasible).toBe(0);
  expect(r.level).toBeNull();
});
