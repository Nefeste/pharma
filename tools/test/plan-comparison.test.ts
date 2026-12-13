import { expect, test } from 'bun:test';
import { comparePlans } from '../../src/engine/plan/comparison';
import { experiment, original, outage, section } from '../bench/plan-comparison';

// Независимый перебор из спецификации. Нет общих цен, фильтра допустимости и подсчёта дохода с модулем.
function reference(down: boolean) {
  const plans: Record<string, number> = {};
  for (const x of down ? ['–'] : ['–', 'А', 'В'])
    for (const y of ['–', 'А', 'В'])
      for (const z of ['–', 'А', 'Б']) {
        const jobs = [x, y, z].filter(j => j !== '–');
        if (jobs.length > 2 || new Set(jobs).size !== jobs.length) continue;
        plans[x + y + z] = (x === 'А' ? 50 : x === 'В' ? 30 : 0)
          + (y === 'А' ? 10 : y === 'В' ? 30 : 0) + (z === 'А' ? 10 : z === 'Б' ? 60 : 0);
      }
  return plans;
}

test('совпадает каждое расписание и его доход, включая простои', () => {
  const { initial, outage } = experiment();
  for (const [down, result] of [[false, initial], [true, outage]] as const) {
    expect(result.schedules.length).toBe(down ? 8 : 15);
    expect(Object.fromEntries(result.schedules.map(p => [p.order, p.margin]))).toEqual(reference(down));
    expect(result.best?.margin).toBe(Math.max(...Object.values(reference(down))));
    expect(result.best?.remaining).toBe(0);
    expect(result.delta!.reduce((v, l) => v + l.margin, 0)).toBe(result.gap!);
  }
  expect(initial.baseline.margin).toBe(40);
  expect(initial.gap).toBe(70);
  expect(initial.best?.order).toEqual(['А', null, 'Б']);
  expect(initial.delta?.map(l => l.margin)).toEqual([40, 60, -30]);
  expect(outage.violations).toEqual([{ id: 'А', window: 2, reasons: ['machine'] }]);
  expect(outage.machine.before.shifts[0]).toEqual({ required: 1, available: 0, excess: 1, percent: null });
  expect(outage.machine.proposed?.shifts.map(s => s.excess)).toEqual([0, 0]);
  expect(outage.machine.proposed?.spread).toBeNull();
  expect(initial.machine.proposed?.spread).toBe(50);
  expect(outage.baseline.order).toEqual([null, 'А', 'Б']);
  expect(outage.best?.order).toEqual([null, 'В', 'Б']);
  expect([outage.lossBefore, outage.recovered, outage.lossAfter]).toEqual([40, 20, 20]);
});

test('поступления не списывают раньше срока, смену и материал нельзя использовать дважды', () => {
  const { delayed, absent, extra, initial } = experiment();
  expect(delayed.violations[0].reasons).toEqual(['material']);
  expect(delayed.best?.margin).toBe(90);
  expect(absent.violations).toEqual([{ id: 'Б', window: 4, reasons: ['staff'] }]);
  expect(absent.best?.margin).toBe(80);
  expect(absent.best?.lines[1].obstacles.every(o => o.reasons.includes('staff'))).toBe(true);
  expect(initial.best?.lines[2].obstacles[1].reasons).toEqual(['material']);
  expect(extra.best?.order).toEqual(['А', 'В', 'Б']);
  expect(extra.best?.margin).toBe(140);
  const none = comparePlans({ ...section, machine: [false, false, false] }, original);
  expect(none.feasible).toBe(1);
  expect(none.best?.remaining).toBe(2);
});

test('порог по цене и затратам, при равенстве сохраняется очерёдность', () => {
  const { threshold } = experiment();
  expect(threshold.map(p => p.order)).toEqual(['–ВБ', '–АБ', '–АБ', '–ВБ', '–АБ']);
  expect(threshold[1].changes).toBe(0);
  expect(threshold[1].margin).toBe(90);
});

test('обязательства выше дохода, при конфликте варианты без автоматического отказа', () => {
  const { firm, conflict } = experiment();
  expect(firm.best?.margin).toBe(70);
  expect(firm.best?.order).toEqual([null, 'А', 'Б']);
  expect(conflict.best).toBeNull();
  expect(conflict.gap).toBeNull();
  expect(conflict.alternatives.map(p => p.missed.join('')).sort()).toEqual(['А', 'Б', 'В']);
  const [a, b, c] = section.rows;
  const loss = comparePlans({ ...outage, rows: [{ ...a, firm: true, price: [0, 0, 0] }, b, c] }, [null, null, 'Б']);
  expect(loss.best?.margin).toBe(15);
  expect(loss.gap).toBeNull();
});

test('повтор, неизменность снимка, отказ от ошибочного ввода', () => {
  const before = structuredClone({ section, original });
  expect(experiment()).toEqual(experiment());
  expect({ section, original }).toEqual(before);
  expect(() => comparePlans(section, ['А', 'А', null])).toThrow('order');
  expect(() => comparePlans(section, ['?', null, null])).toThrow('order');
  expect(() => comparePlans({ ...section, material: [1, 0, 2] }, original)).toThrow('material');
  expect(() => comparePlans({ ...section, rows: [section.rows[0], section.rows[0]] }, original)).toThrow('sales');
});
