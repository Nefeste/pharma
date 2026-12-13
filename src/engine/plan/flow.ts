// Малая проба по сменам. Один час на деление, одна линия. Условия в 2026-12-plan-comparison.md.
type Role = 'operator' | 'setter';
type Resource = Role | 'line';
export interface FlowJob {
  id: string;
  sale: string;
  firm: boolean;
  format: string;
  ready: number;
  due: number;
  work: number;
  price: number;
  cost: number;
  shelf: number;
}
export interface FlowInput {
  hours: number;
  line: readonly boolean[];
  format: string;
  crew: readonly { id: string; role: Role; formats: readonly string[]; free: readonly boolean[] }[];
  jobs: readonly FlowJob[];
  setupCost: number;
  holdingCost: number;
}

export interface Slot {
  job: FlowJob;
  from: number;
  start: number;
  to: number;
  operator: string;
  setter?: string;
}
type Wait = 'line' | 'closed' | 'shift' | 'operator' | 'setter' | 'planned';

export function validateFlow(p: FlowInput) {
  const n = p.line.length;
  const amount = (v: number) => Number.isInteger(v) && v >= 0 && v <= 1_000_000_000;
  if (!n || n > 18 || !Number.isInteger(p.hours) || p.hours < 1 || n % p.hours ||
    !p.jobs.length || p.jobs.length > 5 || !p.format || !amount(p.setupCost) || !amount(p.holdingCost)) throw new Error('limits');
  if (new Set(p.crew.map(c => c.id)).size !== p.crew.length || p.crew.some(c => !c.id || c.free.length !== n)) throw new Error('crew');
  if (new Set(p.jobs.map(j => j.id)).size !== p.jobs.length || p.jobs.some(j => !j.id || !j.sale || !j.format ||
    ![j.ready, j.due, j.work, j.shelf, j.price, j.cost].every(amount) || j.work < 1 || j.due > n || j.ready >= j.due)) throw new Error('jobs');
}

const resources: Resource[] = ['line', 'operator', 'setter'];
type Hours = Record<Resource, number>;
const empty = (): Hours => ({ line: 0, operator: 0, setter: 0 });

function capacity(p: FlowInput) {
  const shifts = Array.from({ length: p.line.length / p.hours }, empty);
  for (let h = 0; h < p.line.length; h++) {
    const row = shifts[Math.floor(h / p.hours)];
    if (p.line[h]) row.line++;
    for (const person of p.crew) if (person.free[h]) row[person.role]++;
  }
  return shifts;
}

function load(cap: Hours[], demand: Hours[]) {
  return resources.map(resource => {
    const shifts = cap.map((c, i) => {
      const available = c[resource];
      const required = demand[i][resource];
      return { required, available, excess: Math.max(0, required - available),
        reserve: Math.max(0, available - required), utilization: available ? Math.round(required * 10000 / available) : null };
    });
    const ratios = shifts.flatMap(s => s.utilization === null ? [] : [s.utilization]);
    return { resource, shifts, spread: ratios.length >= 2 ? Math.max(...ratios) - Math.min(...ratios) : null };
  });
}

function add(row: Hours, job: FlowJob, setup: number) {
  row.line += setup + job.work;
  row.operator += job.work;
  row.setter += setup;
}

// Без очереди: заказ требует всю работу в смену готовности. Это проверка нагрузки, не обещание выпуска.
function requested(p: FlowInput, cap: Hours[]) {
  const demand = cap.map(empty);
  let format = p.format;
  for (const j of p.jobs) {
    add(demand[Math.floor(j.ready / p.hours)], j, Number(j.format !== format));
    format = j.format;
  }
  return load(cap, demand);
}

// Сотрудник должен быть доступен весь интервал. Линия одна, следующее назначение начинается
// только после конца текущего. При нескольких равноценных людях берём первого в списке.
export function placeFlow(p: FlowInput, job: FlowJob, from: number, format: string): Slot | Wait {
  const start = from + Number(format !== job.format);
  const to = start + job.work;
  if (to > (Math.floor(from / p.hours) + 1) * p.hours) return 'shift';
  for (let h = from; h < to; h++) if (!p.line[h]) return 'closed';
  const person = (role: Role, a: number, b: number) => p.crew.find(c =>
    c.role === role && c.formats.includes(job.format) && c.free.slice(a, b).every(Boolean))?.id;
  const setter = start > from ? person('setter', from, start) : undefined;
  if (start > from && !setter) return 'setter';
  const operator = person('operator', start, to);
  if (!operator) return 'operator';
  return { job, from, start, to, setter, operator };
}

export function flowOutcome(j: FlowJob, to: number) {
  const status = to > j.due ? 'late' : to + j.shelf < j.due ? 'expired' : 'sold';
  const stockHours = Math.min(j.shelf, Math.max(0, j.due - to));
  return { status, stockHours, revenue: status === 'sold' ? j.price : 0 };
}

function score(p: FlowInput, cap: Hours[], slots: Slot[]) {
  const demand = cap.map(empty);
  const missed = new Set<string>();
  let revenue = 0, cost = 0, setups = 0, stockHours = 0, expired = 0, late = 0;
  for (const { job: j, from, start, to } of slots) {
    add(demand[Math.floor(from / p.hours)], j, start - from);
    setups += start - from;
    cost += j.cost;
    const row = flowOutcome(j, to);
    stockHours += row.stockHours;
    revenue += row.revenue;
    if (row.status === 'sold') continue;
    if (row.status === 'late') late++;
    else expired++;
    if (j.firm) missed.add(j.sale);
  }
  const setupCost = setups * p.setupCost;
  const holding = stockHours * p.holdingCost;
  const usage = load(cap, demand);
  return { revenue, cost, setups, setupCost, stockHours, holding, expired, late, missed: [...missed],
    net: revenue - cost - setupCost - holding, usage, spread: usage[0].spread };
}

type Candidate = ReturnType<typeof score> & { slots: Slot[] };

function explain(p: FlowInput, candidate: Candidate | null) {
  if (!candidate) return null;
  const { slots, ...summary } = candidate;
  const waits: Record<Wait, number> = { line: 0, closed: 0, shift: 0, operator: 0, setter: 0, planned: 0 };
  const details = slots.map(({ job: j, ...s }) => {
    const reasons: Partial<Record<Wait, number>> = {};
    let format = slots.filter(prev => prev.to <= j.ready).at(-1)?.job.format ?? p.format;
    for (let h = j.ready; h < s.from; h++) {
      const busy = slots.find(other => other.from <= h && h < other.to);
      if (busy) format = busy.job.format;
      const slot = busy ? 'line' : placeFlow(p, j, h, format);
      const reason = typeof slot === 'string' ? slot : 'planned';
      waits[reason]++;
      reasons[reason] = (reasons[reason] ?? 0) + 1;
    }
    const row = flowOutcome(j, s.to);
    const setupCost = (s.start - s.from) * p.setupCost;
    const holding = row.stockHours * p.holdingCost;
    return { id: j.id, sale: j.sale, ...s, ...row, reasons, cost: j.cost, setupCost, holding,
      net: row.revenue - j.cost - setupCost - holding };
  });
  const contracts = new Set(p.jobs.filter(j => j.firm).map(j => j.sale)).size;
  return { ...summary, waits, details, otif: contracts ? { total: contracts, complete: contracts - summary.missed.length } : null };
}

/** Все последовательности и моменты запуска на малой сетке. Невыполнимые договоры не снимаем. */
export function compareFlow(p: FlowInput) {
  validateFlow(p);
  const cap = capacity(p);
  const stack: Slot[] = [];
  let fifo: Candidate | null = null, fixed: Candidate | null = null;
  let grouped: Candidate | null = null, level: Candidate | null = null, best: Candidate | null = null;
  let checked = 0, feasible = 0;
  const visit = (from: number, format: string, used: number) => {
    if (stack.length === p.jobs.length) {
      checked++;
      const s = score(p, cap, stack);
      const save = () => ({ ...s, slots: stack.slice() });
      const inOrder = stack.every((v, i) => v.job === p.jobs[i]);
      if (!fifo && inOrder) fifo = save();
      if (s.missed.length) return;
      feasible++;
      if (inOrder && (!fixed || s.net > fixed.net)) fixed = save();
      if (!best || s.net > best.net) best = save();
      if (!grouped || s.setups < grouped.setups || (s.setups === grouped.setups && s.net > grouped.net)) grouped = save();
      if (!level || (s.spread ?? 0) < (level.spread ?? 0) || (s.spread === level.spread && s.net > level.net)) level = save();
      return;
    }
    const remaining = p.jobs.reduce((v, j, i) => v + (used & (1 << i) ? 0 : j.work), 0);
    for (let i = 0; i < p.jobs.length; i++) {
      if (used & (1 << i)) continue;
      const job = p.jobs[i];
      for (let h = Math.max(from, job.ready); h <= p.line.length - remaining; h++) {
        const slot = placeFlow(p, job, h, format);
        if (typeof slot === 'string') continue;
        stack.push(slot);
        visit(slot.to, job.format, used | (1 << i));
        stack.pop();
      }
    }
  };
  visit(0, p.format, 0);
  return { checked, feasible, requested: requested(p, cap), fifo: explain(p, fifo), fixed: explain(p, fixed),
    grouped: explain(p, grouped),
    level: explain(p, level), best: explain(p, best) };
}
