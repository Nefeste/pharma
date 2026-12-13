import { version } from '../../package.json';
import { comparePlans, type Order, type Section } from '../../src/engine/plan/comparison';

// Цены и переменные затраты известны при принятии решения. Общий заказ уже исполнен.
export const section: Section = {
  salesVersion: 'example-1',
  rows: [
    { id: 'А', staff: [true, true, true], price: [90, 55, 55], cost: [40, 45, 45] },
    { id: 'Б', staff: [false, false, true], price: [100, 100, 100], cost: [40, 40, 40] },
    { id: 'В', staff: [true, true, false], price: [80, 80, 80], cost: [50, 50, 50] },
  ],
  machine: [true, true, true],
  material: [2, 2, 2],
};

export const original: Order = ['В', 'А', null];
export const outage: Section = { ...section, machine: [false, true, true] };

export function lateA(price: number, cost: number): Section {
  const [a, b, c] = outage.rows;
  return { ...outage, salesVersion: 'late-' + price + '-' + cost,
    rows: [{ ...a, price: [90, price, price], cost: [40, cost, cost] }, b, c] };
}

const label = (order: Order) => order.map(id => id ?? '–').join('');

// Часы машины на остатке горизонта. Первое, уже отработанное окно сюда не входит.
// Простои внутри смены могут мешать работе и при нулевом суммарном перегрузе.
function machineLoad(input: Section, order: Order) {
  const shifts = [[0], [1, 2]].map(indices => {
    const available = indices.filter(i => input.machine[i]).length;
    const required = indices.filter(i => order[i] !== null).length;
    return { required, available, excess: Math.max(0, required - available),
      percent: available ? required * 100 / available : null };
  });
  const [a, b] = shifts.map(s => s.percent);
  return { shifts, spread: a === null || b === null ? null : Math.abs(a - b) };
}

export function experiment() {
  const [a, b, c] = section.rows;
  const initial = comparePlans(section, original).best!;
  function scenario(input: Section, order: Order = initial.order) {
    const { candidates, ...out } = comparePlans(input, order);
    const { baseline, best } = out;
    const delta = best?.lines.map((row, i) => {
      const old = baseline.lines[i];
      return { id: row.id, revenue: row.price - old.price, cost: row.cost - old.cost, margin: row.margin - old.margin };
    });
    const machine = { before: machineLoad(input, order), carried: machineLoad(input, baseline.order),
      proposed: best && machineLoad(input, best.order) };
    return { input, order, ...out, delta, machine, schedules: candidates.map(p => ({
      order: label(p.order), margin: p.margin, missed: p.missed,
    })) };
  }
  function recover(input: Section) {
    const result = scenario(input);
    return { ...result, lossBefore: initial.margin - result.baseline.margin,
      recovered: result.gap, lossAfter: result.best && initial.margin - result.best.margin };
  }
  return {
    version, initial: scenario(section, original),
    outage: recover(outage),
    delayed: recover({ ...section, material: [0, 1, 2] }),
    absent: recover({ ...section, rows: [a, { ...b, staff: [false, false, false] }, c] }),
    extra: scenario({ ...section, material: [3, 3, 3] }, original),
    firm: scenario({ ...outage, salesVersion: 'firm-A', rows: [{ ...a, firm: true }, b, c] }),
    conflict: scenario({ ...outage, salesVersion: 'firm-all', rows: section.rows.map(r => ({ ...r, firm: true })) }),
    threshold: [[74, 45], [75, 45], [76, 45], [75, 46], [75, 44]].map(([price, cost]) => {
      const best = comparePlans(lateA(price, cost), initial.order).best!;
      return { price, cost, order: label(best.order), margin: best.margin, changes: best.changes };
    }),
  };
}

if (import.meta.main) console.log(JSON.stringify(experiment(), null, 2));
