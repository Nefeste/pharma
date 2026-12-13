import { expect, test } from 'bun:test';
import { netSales, planSales, type SalesPlan } from '../../src/engine/plan/sales';
import { sales, salesStudy } from '../bench/sales';

test('договор поглощает прогноз, запас и начатое задание расходуются по одному разу', () => {
  const before = structuredClone(sales);
  const { initial, outage, late, conflict } = salesStudy();
  expect(sales).toEqual(before);
  expect(initial.absorption).toEqual([{ contract: 'CA', forecast: 'FA', quantity: 3 }]);
  expect(initial.lines.map(l => l.need)).toEqual([1, 1, 1]);
  expect(initial.remaining.map(r => r.quantity)).toEqual([0, 0]);
  expect(initial.jobs.map(j => [j.id, j.sale])).toEqual([['FA#4', 'FA'], ['CA#3', 'CA'], ['FB#1', 'FB']]);
  expect(initial.baseline.margin).toBe(65);
  expect(initial.best?.order).toEqual(['CA#3', null, 'FB#1']);
  expect(initial.best?.margin).toBe(80);
  expect(initial.best?.otif).toEqual({ complete: 1, total: 1 });
  expect(initial.best?.sales.map(l => l.delivered)).toEqual([0, 3, 1]);
  if (outage.status === 'limit' || conflict.status === 'limit') throw new Error('limit');
  expect(outage.best?.order).toEqual([null, 'CA#3', 'FB#1']);
  expect(outage.best?.margin).toBe(75);
  expect(conflict.status).toBe('conflict');
  expect(conflict.best).toBeNull();
  expect(conflict.alternatives[0].sales[1].missing).toBe(1);
  expect(conflict.alternatives[0].otif).toEqual({ complete: 0, total: 1 });
  expect(conflict.alternatives[0].lines[1].obstacles[2].reasons).toContain('deadline');
  expect(late).toMatchObject({ status: 'limit', required: 4, maxJobs: 3 });
  expect(late.lines.map(l => l.need)).toEqual([1, 2, 1]);
  expect(late.remaining.find(r => r.id === 'W1')?.quantity).toBe(1);
});

test('объём нескольких заказов выше прогноза, OTIF по целым строкам договоров', () => {
  const [f, c] = sales.demand;
  const p = { ...sales, demand: [f, c, { ...c, id: 'CA2', quantity: 2 }] };
  const result = planSales(p);
  expect(result.absorption.map(a => a.quantity)).toEqual([3, 1]);
  expect(result.lines.map(l => l.need)).toEqual([0, 1, 2]);
  if (result.status !== 'conflict') throw new Error('conflict');
  expect(result.alternatives.every(a => a.otif?.total === 2 && a.otif.complete === 1)).toBe(true);
});

test('поздний выпуск покрывает договор, ранний запас остаётся ранней продаже', () => {
  const [f, c] = sales.demand;
  if (c.kind !== 'contract') throw new Error('contract');
  const p: SalesPlan = { ...sales, demand: [{ ...f, due: 2, quantity: 1 },
    { ...c, quantity: 1, forecast: undefined }] };
  expect(netSales(p).lines.map(l => l.sources[0].id)).toEqual(['S1', 'W1']);
  const empty = planSales({ ...p, demand: [p.demand[0]] });
  if (empty.status !== 'planned') throw new Error('empty');
  expect(empty.best?.otif).toBeNull();
  expect(empty.best?.margin).toBe(0);
});

test('ошибочная привязка, объём и двойной учёт поступления отвергаются', () => {
  const [f, c] = sales.demand;
  expect(() => netSales({ ...sales, demand: [c] })).toThrow('forecast');
  expect(() => netSales({ ...sales, demand: [{ ...f, due: 4 }, c] })).toThrow('forecast');
  expect(() => netSales({ ...sales, demand: [{ ...f, sku: 'Б' }, c] })).toThrow('forecast');
  expect(() => netSales({ ...sales, demand: [{ ...f, quantity: 0.5 }] })).toThrow('quantity');
  expect(() => netSales({ ...sales, supply: [...sales.supply, sales.supply[0]] })).toThrow('line');
});
