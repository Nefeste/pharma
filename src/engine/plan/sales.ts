// От версии продаж к малому участку (docs/specs/2026-12-plan-comparison.md).
// Объём в целых единицах. Дата поступления — первое окно, к которому выпуск уже разрешён.
import { comparePlans, type Order, type Sale, type Section } from './comparison';

type Item = Pick<Sale, 'staff' | 'cost'> & { sku: string };
type Demand = { id: string; sku: string; quantity: number; due: 2 | 3 | 4 } & (
  | { kind: 'forecast'; price: Sale['price'] }
  | { kind: 'contract'; price: number; forecast?: string }
);
type Supply = { id: string; sku: string; quantity: number } & (
  | { kind: 'stock' } | { kind: 'started'; available: 2 | 3 | 4 }
);
export type SalesPlan = Omit<Section, 'rows'> & {
  items: readonly Item[];
  demand: readonly Demand[];
  supply: readonly Supply[];
};

function validate(p: SalesPlan) {
  const items = new Set(p.items.map(i => i.sku));
  if (!p.salesVersion || items.size !== p.items.length || items.has('')) throw new Error('items');
  for (const list of [p.demand, p.supply]) {
    const ids = new Set<string>();
    for (const r of list) {
      if (!r.id || ids.has(r.id) || !items.has(r.sku)) throw new Error('line');
      ids.add(r.id);
      if (!Number.isSafeInteger(r.quantity) || r.quantity < 1) throw new Error('quantity');
      const at = r.kind === 'stock' ? 2 : r.kind === 'started' ? r.available : r.due;
      if (![2, 3, 4].includes(at)) throw new Error('window');
    }
  }
}

export function netSales(p: SalesPlan) {
  validate(p);
  const lines = p.demand.map(d => ({ id: d.id, sku: d.sku, due: d.due, firm: d.kind === 'contract',
    quantity: d.quantity, absorbed: 0, need: d.quantity, sources: [] as { id: string; quantity: number }[] }));
  const absorption: { contract: string; forecast: string; quantity: number }[] = [];
  for (const d of p.demand) {
    if (d.kind !== 'contract' || d.forecast === undefined) continue;
    const f = lines.find(l => l.id === d.forecast);
    if (!f || f.firm || f.sku !== d.sku || f.due !== d.due) throw new Error('forecast');
    const quantity = Math.min(d.quantity, f.need);
    f.absorbed += quantity;
    f.need -= quantity;
    absorption.push({ contract: d.id, forecast: f.id, quantity });
  }

  // Последнее пригодное поступление оставляет ранний запас для более раннего спроса.
  const remaining = p.supply.map(r => ({ id: r.id, sku: r.sku, quantity: r.quantity,
    at: r.kind === 'stock' ? 1 : r.available })).sort((a, b) => b.at - a.at);
  const priority = [...lines].sort((a, b) => Number(b.firm) - Number(a.firm) || a.due - b.due);
  for (const l of priority) for (const r of remaining) {
    if (!l.need) break;
    if (!r.quantity || r.sku !== l.sku || r.at > l.due) continue;
    const quantity = Math.min(l.need, r.quantity);
    l.sources.push({ id: r.id, quantity });
    l.need -= quantity;
    r.quantity -= quantity;
  }
  return { lines, remaining, absorption };
}

export function planSales(p: SalesPlan, original: Order = [null, null, null]) {
  const net = netSales(p);
  const common = { salesVersion: p.salesVersion, ...net };
  const required = net.lines.reduce((v, l) => v + l.need, 0);
  if (!Number.isSafeInteger(required)) throw new Error('quantity');
  if (required > 3) return { ...common, status: 'limit' as const, required, maxJobs: 3 };

  const jobs = net.lines.flatMap((l, i) => {
    const d = p.demand[i];
    const item = p.items.find(r => r.sku === d.sku)!;
    const price: Sale['price'] = d.kind === 'contract' ? [d.price, d.price, d.price] : d.price;
    return Array.from({ length: l.need }, (_, k) => ({
      id: d.id + '#' + (d.quantity - l.need + k + 1), sale: d.id, sku: l.sku, due: d.due,
      firm: l.firm, price, cost: item.cost, staff: item.staff,
    }));
  });
  const result = comparePlans({ salesVersion: p.salesVersion, rows: jobs, material: p.material, machine: p.machine }, original);
  function summarize(plan: typeof result.baseline) {
    const lines = net.lines.map(l => {
      const scheduled = plan.lines.filter((row, i) => jobs[i].sale === l.id && row.to !== null);
      const missing = l.need - scheduled.length;
      return { id: l.id, firm: l.firm, due: l.due, missing, delivered: l.quantity - l.absorbed - missing,
        margin: scheduled.reduce((v, r) => v + r.margin, 0) };
    });
    const contracts = lines.filter(l => l.firm);
    const otif = contracts.length ? { complete: contracts.filter(l => !l.missing).length, total: contracts.length } : null;
    return { ...plan, sales: lines, otif };
  }
  return { ...common, jobs, status: result.best ? 'planned' as const : 'conflict' as const,
    violations: result.violations, feasible: result.feasible, gap: result.gap, baseline: summarize(result.baseline),
    best: result.best && summarize(result.best), alternatives: result.alternatives.map(summarize) };
}
