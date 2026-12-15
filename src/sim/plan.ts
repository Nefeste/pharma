// Расписание (docs/specs/2026-10-panels.md, 3д): Гант и призрак — виды для окна из прогона расписания движка
// (src/engine/plan/schedule.ts) и записей. Прошлое — как было: стадии серий из их записей, задания упаковки от взятия до
// конца, последняя уборка помещения — по его учёту. С части 5 — черновик (docs/specs/2026-10-plan-run.md): план — каким он
// станет, если черновик утвердить, а прежние полосы сдвинутых серий — рядом; с 0.0.39 — и полосы его новых заданий.
// Без истины: прогон и записи — сроки, учёт и задачи; истинных свойств и причин тут нет. С Б6е — край замороженного
// горизонта и цена черновика, если он правит план в горизонте: те же два прогона, что у полос.
import type { ContentDb } from '../content/types';
import { batchNo } from '../engine/batchno';
import { DAY, daysFromCivil, HOUR } from '../engine/core/calendar';
import { observe } from '../engine/plan/execution';
import { validRecovery } from '../engine/plan/recoveryDraft';
import { editInFrozen, frozenEdge, priceOf } from '../engine/plan/price';
import { frozenOf } from '../engine/planner';
import { MES, roomWork, washWork } from '../engine/mes';
import { type Bar, type Change, type Fresh, forecast, freshBatches, type RouteChange, type Why } from '../engine/plan/schedule';
import { unitsFor } from '../engine/route';
import { roomDown } from '../engine/site/down';
import { planOf } from '../engine/plant';
import { shiftEndAt } from '../engine/staff';
import type { Batch, BatchStatus, EditPrice, PlantState, RecoveryPlan } from '../engine/types';
import { type DailyMark, dailyMarks } from './daily';
import { type ForecastView, forecastView } from './forecast';
import type { Signal } from './disruption';
import { combinedView, type RecoveryView, recoveryView } from './recovery';
import { type Jobs, jobsOf } from './jobs';
import { type LaunchView, launchView } from './launch';
import { type AssetInfo, assetInfo } from './places';

export interface GanttQuery {
  view: 'gantt';
  /** окно времени, игровые секунды */
  from: number;
  to: number;
  /** черновик (часть 5): новые сроки «не раньше» заданий — ещё не команды */
  draft?: Change[];
  /** новые задания черновика (0.0.39): срочные задания — ещё не команды */
  fresh?: Fresh[];
  /** задания, которые черновик отменяет (Б6а) — ещё не команды */
  drop?: string[];
  /** маршрут черновика (Б7г): единицы стадий — ещё не команды */
  routes?: RouteChange[];
  /** вкладка «План запуска» открыта (Б6б): собрать и его */
  launch?: true;
  combo?: RecoveryPlan;
  savedPlans?: RecoveryPlan[];
  /** Восстановление. Пустая строка — первый доступный кандидат. */
  recovery?: string;
  signal?: Signal;
  /** вкладка «Прогноз» открыта (Б6в): собрать и его; ключ «прогноза против факта» — позиция или продукт */
  forecast?: { key?: string };
}

export interface GhostQuery {
  view: 'ghost';
  batch: string;
  /** срок «не раньше», куда тянут */
  notBefore: number;
  /** черновик — призрак считает его вместе с тем, что тянут */
  draft?: Change[];
  fresh?: Fresh[];
  drop?: string[];
}

/** Выбор единицы стадии (Б7г): номер стадии в карте и единица главного класса в каждом помещении, где она стоит. */
export interface RouteOpt {
  k: number;
  rooms: Record<string, string>;
}

/** Строка Ганта: комплектовка у шлюза, помещение производства (тип — для названия), упаковочная линия. */
export interface GanttRow {
  id: string;
  kind: 'kit' | 'room' | 'line';
  type?: string;
}

/** Серия для подписи: номер серии строкой, если уже выдан (с комплектовки: короткий, со смешивания — полный), иначе — номер задания. */
export interface BatchLabel {
  code?: string;
  n: number;
  status: BatchStatus;
  notBefore: number;
  /** новое задание черновика (0.0.39): в учёте завода его ещё нет — и досье нет */
  fresh?: true;
}

export interface GanttView {
  view: 'gantt';
  from: number;
  to: number;
  now: number;
  rows: GanttRow[];
  /** полосы, которые задевают окно */
  bars: Bar[];
  batches: Record<string, BatchLabel>;
  why: Record<string, Why[]>;
  /** можно тянуть: задания, ещё не начавшие комплектовку, у которых есть полосы */
  movable: string[];
  /** задания без полос: не хватает материала, а заказа нет */
  stuck: string[];
  /** часы окна, когда аппаратчиков нет в смене */
  off: [number, number][];
  /** серии, чьи полосы по плану с черновиком встанут иначе, чем по утверждённому плану, и их прежние полосы в окне */
  moved: string[];
  was: Bar[];
  /** задания черновика, которые тянуть уже нельзя: начали комплектовку или их нет — окно убирает их из черновика */
  gone: string[];
  /** правки маршрута черновика (Б7г), которых больше нет: стадия началась — `задание:стадия` */
  routeGone: string[];
  /** выбор единиц (Б7г): у серии — по номеру стадии единица в каждом помещении, где её можно поставить */
  routable: Record<string, Record<string, RouteOpt>>;
  /** активы полос визитов и причин (Б3в): название класса, номер, работа — для слов */
  assets: Record<string, AssetInfo>;
  /** задания на серию и заказы без покрытия (Б6а) — по прогону с черновиком */
  jobs: Jobs;
  executions?: ReturnType<typeof executionViews>;
  eligible?: string[];
  combined?: ReturnType<typeof combinedView>;
  recovery?: RecoveryView;
  /** план запуска (Б6б) — с черновиком; только когда открыта его вкладка */
  launch?: LaunchView;
  /** прогноз продаж (Б6в) — только когда открыта его вкладка и у сценария есть прогноз */
  forecast?: ForecastView;
  /** отметки полос (Б6б): строки заданий на сутки — комплектовки, стадии, упаковка — с итогом */
  daily: DailyMark[];
  /**
   * замороженный горизонт (Б6е): край — мгновение 00:00 первого дня за горизонтом и рабочих дней политики; у черновика,
   * который правит план в горизонте, — цена: прогон с ним против прогона без него
   */
  frozen: { edge: number; days: number };
  price?: EditPrice;
}

export interface GhostView {
  view: 'ghost';
  batch: string;
  notBefore: number;
  /** полосы задания с новым сроком: комплектовка, стадии, уборки после них */
  bars: Bar[];
  why: Why[];
  /** другие серии, чьи полосы встанут иначе */
  moved: string[];
  batches: Record<string, BatchLabel>;
  /** тянуть нельзя: задания нет или комплектовка началась */
  refused?: 'noBatch' | 'started';
}

/** Строки: комплектовка; помещения плана, где идут стадии карт, — по порядку плана; линии плана. */
export function rowsOf(db: ContentDb, s: PlantState): GanttRow[] {
  const plan = planOf(db, s.plan);
  const used = new Set(Object.values(db.recipes).flatMap(r => r.stages.map(st => st.room)));
  return [
    { id: 'kit', kind: 'kit' },
    ...plan.plant.rooms.filter(r => used.has(r.type)).map((r): GanttRow => ({ id: r.id, kind: 'room', type: r.type })),
    ...plan.plant.lines.map((l): GanttRow => ({ id: l.id, kind: 'line' })),
  ];
}

/**
 * Прошлое: стадии из записей; задание упаковки — наладка от взятия линией до первой таблетки и упаковка до конца (идущее —
 * до сейчас); последняя уборка помещения — по его учёту: чисто или занято с `since`, генеральная — если чисто для любого
 * продукта. Раньше неё уборок учёт не хранит.
 */
export function pastBars(db: ContentDb, s: PlantState): Bar[] {
  const bars: Bar[] = [];
  for (const b of Object.values(s.batches)) {
    for (const r of b.records) bars.push({ row: r.room, kind: 'stage', batch: b.id, stage: r.stage, from: r.start, to: r.end, when: 'past' });
    const job = b.pack;
    if (job?.taken === undefined) continue;
    bars.push({ row: job.line, kind: 'setup', batch: b.id, from: job.taken, to: job.start ?? s.t, when: job.start !== undefined ? 'past' : 'now' });
    if (job.start !== undefined) bars.push({ row: job.line, kind: 'pack', batch: b.id, from: job.start, to: job.end ?? s.t, when: job.end !== undefined ? 'past' : 'now' });
  }
  // уборка помещения линии — на строке линии (Б1е)
  const lines = planOf(db, s.plan).plant.lines;
  const rowOf = (roomId: string) => lines.find(l => l.room === roomId)?.id ?? roomId;
  for (const r of Object.values(s.rooms)) {
    if ((r.status !== 'clean' && r.status !== 'busy') || r.product === undefined) continue;
    const major = r.cleanFor === undefined;
    // мойка оборудования, потом уборка помещения (Б4в) — вплотную: ожидания между ними учёт не хранит
    const room = roomWork(db, s, r.id, major);
    const wash = washWork(db, s, r.id, major);
    const m = major ? { major: true as const } : {};
    if (wash > 0) bars.push({ row: rowOf(r.id), kind: 'clean', from: r.since - room - wash, to: r.since - room, when: 'past', ...m });
    if (room > 0) bars.push({ row: rowOf(r.id), kind: 'roomClean', from: r.since - room, to: r.since, when: 'past', ...m });
  }
  return bars;
}

/** Часы окна, когда ни у кого из аппаратчиков нет смены, — слитыми отрезками. */
export function offOf(db: ContentDb, s: PlantState, from: number, to: number): [number, number][] {
  const roles: readonly string[] = MES.operators;
  const people = Object.values(s.people).filter(p => roles.includes(p.role));
  const out: [number, number][] = [];
  for (let t = Math.floor(from / HOUR) * HOUR; t < to; t += HOUR) {
    if (people.some(p => shiftEndAt(db, s, p, t) !== undefined)) continue;
    const last = out[out.length - 1];
    if (last && last[1] === t) last[1] = t + HOUR;
    else out.push([t, t + HOUR]);
  }
  return out;
}

/** Подписи серий, о которых говорят полосы и причины, — и серий в итоге прогона плана (planHost.ts). */
export function labels(s: PlantState, ids: Iterable<string>, fresh: readonly Batch[] = []): Record<string, BatchLabel> {
  const out: Record<string, BatchLabel> = {};
  for (const id of ids) {
    const b = s.batches[id] ?? fresh.find(x => x.id === id);
    if (!b || out[id]) continue;
    out[id] = { ...(b.code.n > 0 ? { code: batchNo(b.code) } : {}), n: Number(id.slice(1)), status: b.status, notBefore: b.notBefore, ...(s.batches[id] ? {} : { fresh: true as const }) };
  }
  return out;
}

/** Серии, о которых говорит причина. */
const whyBatch = (w: Why): string | undefined => ('batch' in w ? w.batch : undefined);

const movable = (s: PlantState, id: string) => s.batches[id]?.status === 'waiting' || s.batches[id]?.status === 'reserved';

/** Полосы серии по плану — для сравнения прогонов. */
const planOfBatch = (bars: Bar[], id: string) => JSON.stringify(bars.filter(b => b.batch === id && b.when === 'plan'));

/** Серии, чьи полосы по плану у двух прогонов разные; кроме `skip`. */
function movedOf(a: Bar[], b: Bar[], skip?: string): string[] {
  const ids = new Set([...a, ...b].flatMap(x => (x.batch && x.batch !== skip ? [x.batch] : [])));
  return [...ids].filter(id => planOfBatch(a, id) !== planOfBatch(b, id)).sort((x, y) => Number(x.slice(1)) - Number(y.slice(1)));
}

/**
 * Стадии серии, которым можно выбрать единицу (Б7г): ещё не начались, к ним полупродукт не везут, единиц главного класса
 * больше одной; у стадии — номер в карте и единица в каждом помещении — по помещению строки расписания.
 */
function routable(db: ContentDb, s: PlantState, id: string): Record<string, RouteOpt> | undefined {
  const b = s.batches[id];
  if (!b || ['cancelled', 'bulk', 'packing', 'fg', 'released', 'rejected'].includes(b.status)) return undefined;
  const going = Object.values(s.tasks).some(t => t.batch === b.id && (t.kind === 'stage' || t.kind === 'carry')) || b.run !== undefined;
  const out: Record<string, RouteOpt> = {};
  db.recipes[b.recipe].stages.forEach((st, k) => {
    if (k < b.stage || (k === b.stage && going) || (k === 0 && b.status === 'kitting')) return;
    const units = unitsFor(db, s, st).filter(e => !roomDown(db, s, e.room));
    if (units.length < 2) return;
    const rooms: Record<string, string> = {};
    for (const e of units) rooms[e.room] ??= e.id;
    out[st.id] = { k, rooms };
  });
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Выбор единиц у серий окна (Б7г): по номеру стадии — единица помещения; серии без выбора — нет. */
function routableAll(db: ContentDb, s: PlantState, ids: Iterable<string>): Record<string, Record<string, RouteOpt>> {
  const out: Record<string, Record<string, RouteOpt>> = {};
  for (const id of ids) {
    const r = routable(db, s, id);
    if (r) out[id] = r;
  }
  return out;
}

function executionViews(db: ContentDb, s: PlantState) {
  return (s.planning.executions ?? []).map(({ closed, ...e }) => {
    const { prediction, ...record } = e;
    return { ...record, prediction, facts: closed ?? observe(db, s, e), final: !!closed };
  });
}

export function ganttView(db: ContentDb, s: PlantState, q: GanttQuery): GanttView {
  const base = forecast(db, s);
  const draft = q.draft ?? [];
  const fresh = q.fresh ?? [];
  const drop = q.drop ?? [];
  const ok = (x: RouteChange) => Object.values(routable(db, s, x.batch) ?? {}).some(o => o.k === x.stage);
  const routes = (q.routes ?? []).filter(ok);
  const changed = draft.length + fresh.length + drop.length + routes.length > 0;
  const f = changed ? forecast(db, s, draft, fresh, drop, undefined, routes) : base;
  const inWindow = (b: Bar) => b.to > q.from && b.from < q.to && b.to > b.from;
  const bars = [...pastBars(db, s), ...f.bars].filter(inWindow);
  // новые задания черновика — среди сдвинутых: у них полосы по плану есть только с черновиком
  const moved = changed ? movedOf(base.bars, f.bars) : [];
  const was = base.bars.filter(b => b.batch !== undefined && moved.includes(b.batch) && b.when === 'plan' && inWindow(b));
  const ids = new Set<string>([...bars.flatMap(b => (b.batch ? [b.batch] : [])), ...f.stuck]);
  const assets: Record<string, AssetInfo> = {};
  const seen = (id: string | undefined) => {
    if (id && !assets[id]) {
      const a = assetInfo(db, s, id);
      if (a) assets[id] = a;
    }
  };
  for (const b of bars) seen(b.asset);
  const jobs = jobsOf(db, s, f);
  const single = draft.length === 1 && !fresh.length && !drop.length && !routes.length;
  const recovery = !q.combo && q.recovery !== undefined && (!changed || single)
    ? recoveryView(db, s, base, changed ? jobsOf(db, s, base) : jobs, q.recovery,
      single ? { change: draft[0], plan: f, jobs } : undefined, q.signal)
    : undefined;
  const launch = q.launch ? launchView(db, s, draft, fresh, drop) : undefined;
  const fc = q.forecast ? forecastView(db, s, q.forecast.key) : undefined;
  if (launch) {
    for (const v of launch.visits) seen(v.asset);
    for (const j of launch.jobs) ids.add(j.batch);
  }
  for (const [id, list] of Object.entries(f.why)) {
    ids.add(id);
    for (const w of list) {
      const x = whyBatch(w);
      if (x) ids.add(x);
      if ('asset' in w) seen(w.asset);
    }
  }
  return {
    view: 'gantt',
    from: q.from,
    to: q.to,
    now: s.t,
    rows: rowsOf(db, s),
    bars,
    batches: labels(s, ids, freshBatches(db, s, fresh)),
    why: f.why,
    movable: [...new Set(f.bars.filter(b => b.kind === 'kit' && b.batch && movable(s, b.batch)).map(b => b.batch!))],
    stuck: f.stuck,
    off: offOf(db, s, q.from, Math.min(q.to, q.from + 31 * 24 * HOUR)),
    moved,
    was,
    gone: [...draft.filter(c => !movable(s, c.batch)).map(c => c.batch), ...drop.filter(id => !movable(s, id))],
    routeGone: (q.routes ?? []).filter(x => !ok(x)).map(x => `${x.batch}:${x.stage}`),
    routable: routableAll(db, s, ids),
    assets,
    jobs,
    ...(q.recovery !== undefined && !q.combo && s.planning.executions ? { executions: executionViews(db, s) } : {}),
    ...(q.savedPlans ? { eligible: q.savedPlans.filter(p => validRecovery(db, s, p)).map(p => JSON.stringify(p)) } : {}),
    ...(q.combo && !changed ? { combined: combinedView(db, s, base, jobs, q.combo) } : {}),
    ...(recovery ? { recovery } : {}),
    ...(launch ? { launch } : {}),
    ...(fc ? { forecast: fc } : {}),
    daily: dailyMarks(db, s, q.from, q.to),
    frozen: { edge: (frozenEdge(db, s) - daysFromCivil(s.start)) * DAY, days: frozenOf(db, s) },
    ...(changed && editInFrozen(db, s, { changes: draft, fresh, drop }) ? { price: priceOf(db, s, base, f, { changes: draft, fresh, drop }) } : {}),
  };
}

/**
 * Призрак: прогон с черновиком и новым сроком у одного задания — его полосы (с уборками после стадий) и причины, почему не
 * раньше; какие другие серии встанут иначе, чем по черновику. Состояние не меняется: команды — только когда игрок
 * утвердит черновик.
 */
export function ghostView(db: ContentDb, s: PlantState, q: GhostQuery): GhostView {
  const empty = { view: 'ghost' as const, batch: q.batch, notBefore: q.notBefore, bars: [], why: [], moved: [], batches: {} };
  if (!s.batches[q.batch]) return { ...empty, refused: 'noBatch' };
  if (!movable(s, q.batch)) return { ...empty, refused: 'started' };
  const rest = (q.draft ?? []).filter(c => c.batch !== q.batch);
  const fresh = q.fresh ?? [];
  const drop = q.drop ?? [];
  const base = forecast(db, s, rest, fresh, drop);
  const f = forecast(db, s, [...rest, { batch: q.batch, notBefore: q.notBefore }], fresh, drop);
  const moved = movedOf(base.bars, f.bars, q.batch);
  const why = f.why[q.batch] ?? [];
  const ids = new Set<string>([q.batch, ...moved, ...why.flatMap(w => (whyBatch(w) ? [whyBatch(w)!] : []))]);
  return { view: 'ghost', batch: q.batch, notBefore: q.notBefore, bars: f.bars.filter(b => b.batch === q.batch), why, moved, batches: labels(s, ids, freshBatches(db, s, fresh)) };
}
