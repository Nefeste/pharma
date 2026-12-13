// Малый пример из docs/specs/2026-12-plan-comparison.md. Завершённое окно 1 вне поиска.
// Одна строка — одна продажа, одна единица материала и одно окно. Индексы 0–2 означают окна 2–4.
type Windows<T> = readonly [T, T, T];
export type Order = Windows<string | null>;
export interface Sale {
  id: string;
  firm?: boolean;
  due?: 2 | 3 | 4;
  staff: Windows<boolean>;
  price: Windows<number>;
  cost: Windows<number>;
}
export interface Section {
  salesVersion: string;
  rows: readonly Sale[];
  machine: Windows<boolean>;
  // Нарастающим итогом, после резервов и выполненного заказа, до новых списаний.
  material: Windows<number>;
}

const slots = [0, 1, 2] as const;
type Reason = 'deadline' | 'machine' | 'staff' | 'material' | 'occupied';
interface Conflict { id: string; window: number; reasons: Reason[] }

function validate(s: Section, order: Order) {
  const ids = new Set(s.rows.map(r => r.id));
  if (!s.salesVersion || ids.has('') || ids.size !== s.rows.length || ids.size > 3) throw new Error('sales');
  if (s.rows.some(r => r.due !== undefined && ![2, 3, 4].includes(r.due))) throw new Error('deadline');
  const jobs = order.filter(id => id !== null);
  if (order.length !== 3 || new Set(jobs).size !== jobs.length || jobs.some(id => !ids.has(id))) throw new Error('order');
  if (s.material.length !== 3 || s.material.some((v, i) => !Number.isSafeInteger(v) || v < (s.material[i - 1] ?? 0))) {
    throw new Error('material');
  }
  for (const a of [s.machine, ...s.rows.map(r => r.staff)]) {
    if (a.length !== 3 || a.some(v => typeof v !== 'boolean')) throw new Error('availability');
  }
  for (const r of s.rows) for (const a of [r.price, r.cost]) {
    if (a.length !== 3 || a.some(v => !Number.isSafeInteger(v) || v < 0 || v > Number.MAX_SAFE_INTEGER / 6)) {
      throw new Error('amount');
    }
  }
}

function blocked(s: Section, row: Sale, i: number, used: number) {
  const reasons: Reason[] = [];
  if (i + 2 > (row.due ?? 4)) reasons.push('deadline');
  if (!s.machine[i]) reasons.push('machine');
  if (!row.staff[i]) reasons.push('staff');
  if (used >= s.material[i]) reasons.push('material');
  return reasons;
}

function conflicts(s: Section, order: Order) {
  const out: Conflict[] = [];
  let used = 0;
  for (const i of slots) {
    const id = order[i];
    if (id === null) continue;
    const reasons = blocked(s, s.rows.find(r => r.id === id)!, i, used++);
    if (reasons.length) out.push({ id, window: i + 2, reasons });
  }
  return out;
}

// Только оценка допустимых вариантов. Дополнительную продажу проверяем и на остаток в следующих окнах.
function evaluate(s: Section, order: Order, base: Order) {
  const lines = s.rows.map(r => {
    const i = order.indexOf(r.id);
    const old = base.indexOf(r.id);
    const price = i < 0 ? 0 : r.price[i];
    const cost = i < 0 ? 0 : r.cost[i];
    const obstacles = i < 0 ? slots.map(k => {
      const reasons = blocked(s, r, k, order.slice(0, k).filter(Boolean).length);
      if (order[k] !== null) reasons.push('occupied');
      else if (!reasons.includes('material') && slots.some(j => j > k &&
        order.slice(0, j + 1).filter(Boolean).length >= s.material[j])) reasons.push('material');
      return { window: k + 2, reasons };
    }) : [];
    return { id: r.id, firm: !!r.firm, from: old < 0 ? null : old + 2, to: i < 0 ? null : i + 2,
      price, cost, margin: price - cost, obstacles };
  });
  const missed = lines.filter(l => l.firm && l.to === null).map(l => l.id);
  const revenue = lines.reduce((v, l) => v + l.price, 0);
  const cost = lines.reduce((v, l) => v + l.cost, 0);
  const changes = lines.filter(l => l.from !== l.to).length;
  const sold = lines.filter(l => l.to !== null).length;
  return { order, lines, missed, changes, revenue, cost, margin: revenue - cost, remaining: s.material[2] - sold };
}

type Result = ReturnType<typeof evaluate>;

// Прежняя очередь после сбоя. Не ускоряем задания и не забираем материал у предшественника.
function carry(s: Section, order: Order): Order {
  const out: [string | null, string | null, string | null] = [null, null, null];
  let next = 0;
  let used = 0;
  for (const i of slots) {
    const id = order[i];
    if (id === null) continue;
    const r = s.rows.find(row => row.id === id)!;
    const at = slots.find(k => k >= i && k >= next && !blocked(s, r, k, used).length);
    if (at === undefined) continue;
    out[at] = id;
    used++;
    next = at + 1;
  }
  return out;
}

export function comparePlans(s: Section, original: Order) {
  validate(s, original);
  const violations = conflicts(s, original);
  const base = carry(s, original);
  const baseline = evaluate(s, base, original);
  const candidates: Result[] = [];
  function visit(i: number, used: number, order: Order) {
    if (i === 3) {
      candidates.push(evaluate(s, order, base));
      return;
    }
    visit(i + 1, used, order);
    for (const row of s.rows) {
      if (order.includes(row.id) || blocked(s, row, i, used).length) continue;
      const next: [string | null, string | null, string | null] = [...order];
      next[i] = row.id;
      visit(i + 1, used + 1, next);
    }
  }
  visit(0, 0, [null, null, null]);
  const feasible = candidates.filter(p => !p.missed.length);
  const ranked = (a: Result, b: Result) => b.margin - a.margin || a.changes - b.changes;
  const best = feasible.sort(ranked)[0] ?? null;
  // При несовместимых обязательствах оставляем по одному варианту на каждый минимальный набор нарушений.
  const alternatives: Result[] = [];
  if (!best) for (const plan of [...candidates].sort((a, b) => a.missed.length - b.missed.length || ranked(a, b))) {
    if (!alternatives.some(a => a.missed.every(id => plan.missed.includes(id)))) alternatives.push(plan);
  }
  const gap = best && !baseline.missed.length ? best.margin - baseline.margin : null;
  return { salesVersion: s.salesVersion, violations, baseline, best, gap, alternatives, candidates, feasible: feasible.length };
}
