import { version } from '../../package.json';
import { compareFlow, type FlowInput } from '../../src/engine/plan/flow';
import { netSales, type SalesPlan } from '../../src/engine/plan/sales';

// Три условных шестичасовых смены, окна отгрузки 2, 3 и 4 приходятся на их концы.
export const plan: SalesPlan = {
  salesVersion: 'flow-1',
  items: ['A', 'B'].map(sku => ({ sku, staff: [true, true, true], cost: [40, 40, 40] })),
  demand: [
    { id: 'A1', kind: 'contract', sku: 'A', quantity: 1, price: 90, due: 2 },
    { id: 'B1', kind: 'contract', sku: 'B', quantity: 1, price: 100, due: 3 },
    { id: 'A2', kind: 'forecast', sku: 'A', quantity: 2, price: [90, 90, 90], due: 4 },
    { id: 'B2', kind: 'contract', sku: 'B', quantity: 1, price: 100, due: 4 },
    { id: 'A3', kind: 'contract', sku: 'A', quantity: 1, price: 90, due: 4, forecast: 'A2' },
  ],
  supply: [], machine: [true, true, true], material: [5, 5, 5],
};

const hours = 6;
const free = (on: (h: number) => boolean) => Array.from({ length: 3 * hours }, (_, h) => on(h));
const demand = netSales(plan);
export const input: FlowInput = {
  hours, line: free(() => true), format: 'A', setupCost: 8, holdingCost: 1,
  crew: [
    { id: 'P1', role: 'operator', formats: ['A', 'B'], free: free(h => h < 6 || h >= 12) },
    { id: 'P2', role: 'operator', formats: ['A', 'B'], free: free(h => h >= 6 && h < 12) },
    { id: 'S1', role: 'setter', formats: ['A', 'B'], free: free(h => h === 2 || h === 3) },
    { id: 'S2', role: 'setter', formats: ['A', 'B'], free: free(h => [6, 7, 9].includes(h)) },
    { id: 'S3', role: 'setter', formats: ['A', 'B'], free: free(h => [12, 13, 15].includes(h)) },
  ],
  jobs: demand.lines.flatMap((l, i) => {
    const d = plan.demand[i];
    const item = plan.items.find(x => x.sku === d.sku)!;
    return Array.from({ length: l.need }, (_, k) => ({
      id: l.id + '#' + (l.quantity - l.need + k + 1), sale: l.id, format: l.sku, firm: l.firm,
      due: (l.due - 1) * hours, ready: 0, work: 2, price: d.kind === 'contract' ? d.price : d.price[l.due - 2],
      cost: item.cost[0], shelf: l.firm ? 18 : 7,
    }));
  }),
};

if (import.meta.main) console.log(JSON.stringify({ version, plan, demand, input, ...compareFlow(input) }, null, 2));
