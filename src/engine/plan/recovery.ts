// Три ветви от одного утверждённого плана. Только малый участок, шаг в один час.
import { type FlowInput, type FlowJob, type Slot, flowOutcome, placeFlow, validateFlow } from './flow';

interface Receipt { id: string; format: string; at: number; units: number }
interface Launch { id: string; from: number }
export interface Snapshot {
  salesVersion: string;
  input: FlowInput;
  receipts: readonly Receipt[];
  approved: readonly Launch[];
  now: number;
  frozenUntil: number;
  editCost: number;
}
export type Incident =
  | { kind: 'absence'; person: string; from: number; to: number }
  | { kind: 'outage'; from: number; to: number }
  | { kind: 'delay'; receipt: string; until: number };

function disrupt(s: Snapshot, event: Incident) {
  const p = s.input;
  const receipts = s.receipts;
  if (event.kind === 'delay') {
    const r = receipts.find(x => x.id === event.receipt);
    if (!r || r.at < s.now || !Number.isSafeInteger(event.until) || event.until <= r.at) throw new Error('receipt');
    return { ...s, receipts: receipts.map(x => x === r ? { ...x, at: event.until } : x) };
  }
  if (!Number.isSafeInteger(event.from) || event.from < s.now || !Number.isSafeInteger(event.to) ||
      event.to <= event.from || event.from >= p.line.length) throw new Error('interval');
  const close = (a: readonly boolean[]) => a.map((v, i) => v && (i < event.from || i >= event.to));
  if (event.kind === 'outage') return { ...s, input: { ...p, line: close(p.line) } };
  if (!p.crew.some(c => c.id === event.person)) throw new Error('person');
  const crew = p.crew.map(c => c.id === event.person ? { ...c, free: close(c.free) } : c);
  return { ...s, input: { ...p, crew } };
}

function balance(s: Snapshot, slots: Slot[], format: string, at: number) {
  const arrived = s.receipts.reduce((v, r) => v + (r.format === format && r.at <= at ? r.units : 0), 0);
  return arrived - slots.filter(x => x.job.format === format && x.from <= at).length;
}

function attempt(s: Snapshot, slots: Slot[], j: FlowJob, from: number) {
  const last = slots.at(-1);
  if (from < (last?.to ?? 0)) return 'line';
  if (from < j.ready) return 'ready';
  if (from >= s.input.line.length) return 'horizon';
  if (balance(s, slots, j.format, from) < 1) return 'material';
  return placeFlow(s.input, j, from, last?.job.format ?? s.input.format);
}

// Начатое переносим вместе с исполнителями. Подмена человека посреди работы не поддерживается.
function original(s: Snapshot) {
  const p = s.input;
  validateFlow(p);
  if (!s.salesVersion || !Number.isInteger(s.now) || s.now < 0 || s.now >= p.line.length ||
      !Number.isInteger(s.frozenUntil) || s.frozenUntil < s.now || s.frozenUntil > p.line.length ||
      !Number.isInteger(s.editCost) || s.editCost < 0 || s.editCost > 1_000_000_000) throw new Error('snapshot');
  if (new Set(s.receipts.map(r => r.id)).size !== s.receipts.length || s.receipts.some(r =>
    !r.id || !r.format || !Number.isSafeInteger(r.at) || r.at < 0 || !Number.isInteger(r.units) ||
    r.units <= 0 || r.units > 1_000_000_000)) throw new Error('receipts');
  const jobs = new Map(p.jobs.map(j => [j.id, j]));
  const slots: Slot[] = [];
  for (const a of s.approved) {
    const j = jobs.get(a.id);
    if (!j || !Number.isInteger(a.from)) throw new Error('approved');
    const x = attempt(s, slots, j, a.from);
    if (typeof x === 'string' || flowOutcome(j, x.to).status !== 'sold') throw new Error('approved');
    slots.push(x);
    jobs.delete(j.id);
  }
  if (jobs.size) throw new Error('approved');
  return slots;
}

function same(a?: Slot, b?: Slot) {
  return a?.from === b?.from && a?.start === b?.start && a?.operator === b?.operator && a?.setter === b?.setter;
}

function execute(s: Snapshot, approved: Slot[], locked: Slot[]) {
  const slots = locked.slice();
  const conflicts = [];
  for (const old of approved.slice(locked.length)) {
    const reason = attempt(s, slots, old.job, old.from);
    let found: Slot | undefined;
    for (let h = old.from; h < s.input.line.length; h++) {
      const x = attempt(s, slots, old.job, h);
      if (typeof x !== 'string') {
        found = x;
        break;
      }
    }
    if (typeof reason === 'string' || !same(reason, old)) {
      conflicts.push({ id: old.job.id, sale: old.job.sale, at: old.from,
        reason: typeof reason === 'string' ? reason : 'replacement', next: found?.from ?? null, end: found?.to ?? null });
    }
    if (!found) break;
    slots.push(found);
  }
  return { slots, conflicts };
}

const launch = (x: Slot) => ({ id: x.job.id, from: x.from });

function evaluate(s: Snapshot, approved: Slot[], slots: Slot[], forced?: Slot[]) {
  const p = s.input;
  const lines = approved.map(old => {
    const j = old.job;
    const x = slots.find(a => a.job === j);
    const before = forced?.find(a => a.job === j);
    const edit = !!forced && !same(x, before) && !same(x, old);
    const frozen = edit && Math.min(old.from, x?.from ?? Infinity) < s.frozenUntil;
    const row = x ? flowOutcome(j, x.to) : { status: 'pending', revenue: 0, stockHours: 0 };
    const cost = x ? j.cost : 0;
    const setup = x?.setter ? p.setupCost : 0;
    const margin = row.revenue - cost - setup;
    const holding = row.stockHours * p.holdingCost;
    const fee = frozen ? s.editCost : 0;
    return { id: j.id, sale: j.sale, firm: j.firm, due: j.due, planned: old.from,
      from: x?.from ?? null, start: x?.start ?? null, to: x?.to ?? null, setter: x?.setter, operator: x?.operator,
      moved: !same(old, x), edit, frozen, ...row, cost, setup, margin, holding, fee, net: margin - holding - fee };
  });
  const contracts = new Set(lines.filter(l => l.firm).map(l => l.sale));
  const missing = lines.filter(l => l.firm && l.status !== 'sold');
  const missed = [...new Set(missing.map(l => l.sale))].sort();
  const total = (field: 'revenue' | 'cost' | 'setup' | 'margin' | 'holding' | 'fee' | 'net') =>
    lines.reduce((sum, l) => sum + l[field], 0);
  return { launches: slots.map(launch), lines, missed, shortage: missing.length,
    otif: contracts.size ? { complete: contracts.size - missed.length, total: contracts.size } : null,
    edits: lines.filter(l => l.edit).length, revenue: total('revenue'), cost: total('cost'), setup: total('setup'),
    margin: total('margin'), holding: total('holding'), fee: total('fee'), net: total('net') };
}

type Plan = ReturnType<typeof evaluate>;

function describe(s: Snapshot, approved: Slot[], plan: Plan) {
  const p = s.input;
  const shifts: { shift: number; overdue: string[]; behind: string[] }[] = [];
  for (let shift = Math.floor(s.now / p.hours) + 1; shift * p.hours <= p.line.length; shift++) {
    const end = shift * p.hours;
    const overdue = plan.lines.filter(l => l.firm && l.due <= end && l.status !== 'sold').map(l => l.id);
    const behind = approved.filter((a, i) => a.to <= end && (plan.lines[i].to ?? Infinity) > end).map(a => a.job.id);
    shifts.push({ shift, overdue, behind });
  }
  const clear = shifts.find((_, i) => shifts.slice(i).every(x => !x.overdue.length))?.shift ?? null;
  const stock = [...new Set(s.receipts.map(r => r.format))].map(format => {
    const received = s.receipts.reduce((v, r) => v + (r.format === format && r.at < p.line.length ? r.units : 0), 0);
    const used = approved.filter((a, i) => a.job.format === format && plan.lines[i].from !== null).length;
    return { format, received, used, left: received - used };
  });
  return { ...plan, shifts, clear, stock };
}

function difference(base: Plan, forced: Plan, next: Plan) {
  const delta = (a: number, b: number, c: number) => ({ loss: a - b, recovered: c - b, residual: a - c });
  return { ...delta(base.net, forced.net, next.net), deltas: base.lines.map((l, i) => ({
    id: l.id, sale: l.sale, ...delta(l.net, forced.lines[i].net, next.lines[i].net),
  })) };
}

/** Пустой хвост тоже вариант. Все отложенные строки остаются в отчёте, включая нарушения договора. */
export function reviewRecovery(snapshot: Snapshot, event: Incident) {
  const approved = original(snapshot);
  const s = disrupt(snapshot, event);
  const locked = approved.filter(x => x.from < snapshot.now);
  for (const x of locked) {
    if (x.to <= s.now || event.kind === 'delay' || event.from >= x.to) continue;
    if (event.kind === 'outage' || (x.operator === event.person && event.to > x.start) ||
        (x.setter === event.person && event.from < x.start)) throw new Error('interrupted');
  }
  const execution = execute(s, approved, locked);
  const baseline = describe(snapshot, approved, evaluate(snapshot, approved, approved));
  const forced = describe(s, approved, evaluate(s, approved, execution.slots));
  const pending = approved.slice(locked.length);
  const stack = locked.slice();
  const earliest = new Map(locked.map(x => [x.job.id, x.to]));
  const best = new Map<string, Plan>();
  let checked = 0, feasible = 0;
  let misses = Infinity, shortage = Infinity;
  const visit = (from: number, used: number) => {
    const plan = evaluate(s, approved, stack, execution.slots);
    checked++;
    const count = plan.missed.length;
    if (!count) feasible++;
    if (count < misses || (count === misses && plan.shortage < shortage)) {
      misses = count;
      shortage = plan.shortage;
      best.clear();
    }
    if (count === misses && plan.shortage === shortage) {
      const key = JSON.stringify(plan.missed);
      const prev = best.get(key);
      if (!prev || plan.net > prev.net || (plan.net === prev.net && plan.edits < prev.edits)) best.set(key, plan);
    }
    for (let i = 0; i < pending.length; i++) {
      if (used & (1 << i)) continue;
      const j = pending[i].job;
      for (let h = Math.max(j.ready, from); h + j.work <= s.input.line.length; h++) {
        const x = attempt(s, stack, j, h);
        if (typeof x === 'string') continue;
        if (x.to < (earliest.get(j.id) ?? Infinity)) earliest.set(j.id, x.to);
        stack.push(x);
        visit(x.to, used | (1 << i));
        stack.pop();
      }
    }
  };
  visit(Math.max(s.now, locked.at(-1)?.to ?? 0), 0);
  const choices = [...best.values()].map(plan => ({ ...describe(s, approved, plan), ...difference(baseline, forced, plan) }));
  const history = { launches: locked.map(launch), spent: locked.reduce((v, x) =>
    v + x.job.cost + (x.setter ? s.input.setupCost : 0), 0), consumed: locked.map(x => x.job.format) };
  // Для каждой строки отдельно. Эти минимумы не обязаны достигаться одновременно.
  const bounds = approved.map(({ job }) => ({ id: job.id, sale: job.sale, due: job.due, end: earliest.get(job.id) ?? null }));
  return { salesVersion: s.salesVersion, event, history, checked, feasible, baseline, forced, bounds, conflicts: execution.conflicts, choices };
}

// Отказ сохраняет утверждённые даты, а не их прогноз после сбоя.
export function decideRecovery(review: ReturnType<typeof reviewRecovery>, choice: number | null) {
  const selected = choice === null ? review.baseline : review.choices[choice];
  if (!selected) throw new Error('choice');
  return { salesVersion: review.salesVersion, launches: selected.launches,
    deferred: selected.lines.filter(l => l.status === 'pending').map(l => l.id) };
}
