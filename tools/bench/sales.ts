import { version } from '../../package.json';
import { planSales, type SalesPlan } from '../../src/engine/plan/sales';
import { section } from './plan-comparison';

const [a, b] = section.rows;
export const sales: SalesPlan = {
  salesVersion: 'sales-1',
  items: [a, b].map(r => ({ sku: r.id, staff: r.staff, cost: r.cost })),
  demand: [
    { id: 'FA', kind: 'forecast', sku: a.id, due: 3, quantity: 4, price: a.price },
    { id: 'CA', kind: 'contract', sku: a.id, due: 3, quantity: 3, price: 60, forecast: 'FA' },
    { id: 'FB', kind: 'forecast', sku: b.id, due: 4, quantity: 1, price: b.price },
  ],
  supply: [
    { id: 'S1', kind: 'stock', sku: a.id, quantity: 1 },
    { id: 'W1', kind: 'started', sku: a.id, quantity: 1, available: 3 },
  ],
  material: section.material,
  machine: section.machine,
};

export function salesStudy() {
  const initial = planSales(sales, ['FA#4', 'CA#3', null]);
  if (initial.status !== 'planned' || !initial.best) throw new Error('initial');
  const order = initial.best.order;
  const outage = planSales({ ...sales, machine: [false, true, true] }, order);
  const late = { ...sales, supply: [sales.supply[0], { ...sales.supply[1], available: 4 as const }] };
  return { version, sales, initial, outage, late: planSales(late), conflict: planSales({ ...sales, machine: [false, false, true] }, order) };
}

if (import.meta.main) console.log(JSON.stringify(salesStudy(), null, 2));
