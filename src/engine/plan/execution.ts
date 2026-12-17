// Разбор утверждённой очереди. В прогнозе только сведения на час утверждения,
// в исполнении только записи завода. Двойник не восстанавливает прошлое.
import type { ContentDb } from '../../content/types';
import { DAY, momentOf } from '../core/calendar';
import { otIn, shipmentMargins } from '../kpi';
import { admitted, matrixOf } from '../quals';
import { pendingOf, scheduleOn } from '../shifts';
import { PLAN_DAYS } from '../types';
import type { Command, StopKey, PlantState, RecoveryMeasure, RecoveryPlan, StageRecord, WaitCause } from '../types';
import { quickRecovery } from './recoveryDraft';
import type { PlanImpact, Range, RunSum } from './run';
import { type Forecast, forecast } from './schedule';

export interface Prediction {
  key: string;
  days: number;
  seeds: number;
  cash: Range;
  margin?: Range;
  sales?: ReturnType<typeof shipmentMargins>;
  released: Range;
  ot: Range;
  orders: RunSum['orders'];
  bulk: Record<string, Range>;
  effect: Omit<PlanImpact, 'delays'>;
}

type Stage = { stage: string; from: number; to: number };
type Wait = { why: WaitCause; from: number; to: number };
type Tracked = { batch: string; previous?: number; stages: Stage[]; wait?: Wait };
export interface Execution {
  stop?: StopKey;
  name?: string;
  plan: RecoveryPlan;
  until: number;
  prediction?: Prediction;
  fee: number;
  jobs: Tracked[];
  orders: { order: string; due: number }[];
  closed?: ReturnType<typeof observe>;
}

function scheduleOf(f: Forecast, batch: string): Stage[] {
  return f.bars.filter(b => b.kind === 'stage' && b.batch === batch && b.when === 'plan')
    .map(b => ({ stage: b.stage!, from: b.from, to: b.to }));
}

export function beginExecution(db: ContentDb, s: PlantState, cmd: Extract<Command, { kind: 'recoverPlan' }>) {
  const { plan, name, prediction } = cmd;
  const until = s.t + PLAN_DAYS * DAY;
  const previous = forecast(db, s);
  const quick = quickRecovery(db, s, plan);
  const jobs: Tracked[] = [];
  for (const b of Object.values(s.batches)) {
    if (b.status !== 'reserved' && b.status !== 'waiting') continue;
    const old = scheduleOf(previous, b.id);
    const stages = scheduleOf(quick, b.id);
    const count = db.recipes[b.recipe].stages.length;
    if (!plan.shifts.some(r => r.batch === b.id) && !old.length && !stages.length) continue;
    jobs.push({ batch: b.id, previous: old.length === count ? old.at(-1)?.to : undefined,
      stages: stages.length === count ? stages : [] });
  }
  const orders = Object.values(s.orders).filter(o => o.due >= s.t && o.due < until)
    .map(o => ({ order: o.id, due: o.due }));
  const log = s.planning.executions ??= [];
  if (log[0] && !log[0].closed) log[0].closed = observe(db, s, log[0]);
  log.unshift({ plan: structuredClone(plan), name, until, jobs, orders, ...(cmd.stop ? { stop: { ...cmd.stop } } : {}),
    fee: plan.fast.reduce((sum, x) => sum + x.fee, 0),
    prediction: prediction?.key === JSON.stringify(plan) && prediction.days === PLAN_DAYS
      ? structuredClone(prediction) : undefined });
  if (log.length > 3) log.pop();
}

function outcome(db: ContentDb, s: PlantState, m: RecoveryMeasure, from: number) {
  const day = momentOf(s.start, s.t).day;
  switch (m.kind) {
    case 'overtime': return s.policy[m.dept] === m.mode ? 'inForce' : 'changed';
    case 'maintain': {
      const id = m.machine + '/' + m.part;
      const part = s.parts[id];
      if (s.maintLog.some(r => r.t >= from && r.machine === m.machine && r.part === m.part && r.what === 'replace' && (r.from ?? r.t) >= from)) return 'done';
      if (part?.state === 'failed') return 'failed';
      return part?.plan === 'player' || part?.task && s.tasks[part.task]?.planned ? 'pending' : 'changed';
    }
    case 'also':
    case 'roster': {
      const p = s.people[m.person];
      if (!p || p.tab !== m.tab) return 'unavailable';
      if (m.kind === 'also') {
        if (!p.also?.includes(m.role)) return 'changed';
        return admitted(db, p, matrixOf(db, m.role), day) ? 'qualified' : 'training';
      }
      if (day >= m.from) return scheduleOn(p, day) === m.shift ? 'inForce' : 'changed';
      const transfer = pendingOf(s, p);
      return transfer?.shift === m.shift && transfer.from === m.from ? 'scheduled' : 'changed';
    }
  }
}

// Первая стадия отсчитывается от снимка, остальные — от конца предыдущей.
// Разность интервалов и разность длительностей в сумме дают ошибку окончания.
function jobFact(db: ContentDb, s: PlantState, job: Tracked, from: number) {
  const b = s.batches[job.batch];
  const rows: { stage: string; gap: number; work: number; stops?: StageRecord['stops'] }[] = [];
  let actual = from;
  let planned = from;
  for (const st of job.stages) {
    const r: StageRecord | undefined = b?.records[rows.length];
    if (!r || st.stage !== r.stage || r.end > s.t || r.start < actual || st.from < planned) break;
    const gap = (r.start - actual) - (st.from - planned);
    const work = (r.end - r.start) - (st.to - st.from);
    const stops = r.stops?.map(x => ({ part: x.part, from: x.from, to: x.to }));
    rows.push({ stage: st.stage, gap, work, stops });
    actual = r.end;
    planned = st.to;
  }
  const end = b && b.records.length === db.recipes[b.recipe].stages.length ? b.records.at(-1)?.end : undefined;
  return { rows, end, status: b?.status, notBefore: b?.notBefore };
}

export function observe(db: ContentDb, s: PlantState, e: Execution) {
  const from = e.plan.at;
  const at = s.t;
  const sales = shipmentMargins(db, s, from, at);
  const margin = sales && Object.values(sales).reduce((n, r) => n + r.value, 0);
  return {
    at, cash: s.cash.balance, sales, margin, ot: otIn(s, from, at),
    released: Object.values(s.batches).filter(b => b.released !== undefined && b.released >= from && b.released < at).length,
    orders: e.orders.map(o => s.orders[o.order]?.status),
    deliveries: e.plan.fast.map(x => ({ came: s.pos[x.po]?.came, status: s.pos[x.po]?.status })),
    measures: (e.plan.measures ?? []).map(m => outcome(db, s, m, from)),
    jobs: e.jobs.map(job => jobFact(db, s, job, from)),
  };
}

// Закрываем после последнего события на границе, до первого за ней. При длинной
// промотке часы самого завода и порядок событий остаются прежними.
export function closeExecution(db: ContentDb, s: PlantState, e: Execution) {
  e.closed = observe(db, { ...s, t: e.until }, e);
}
