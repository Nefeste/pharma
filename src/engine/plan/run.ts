// Прогон плана (docs/specs/2026-10-plan-run.md; docs/02-architecture.md, §11): тот же движок считает завод вперёд на
// горизонт на нескольких зёрнах — копия состояния, двойник без истины (twin.ts), команды варианта, ход времени, итог.
// Состояние не меняется. Два варианта на одном зерне видят одни и те же поломки и заказы: разница — только от плана.
import type { ContentDb, Id } from '../../content/types';
import { DAY, momentOf } from '../core/calendar';
import { P_ONE } from '../core/rng';
import { apply } from '../engine';
import { MODED, modeOf } from '../heads';
import { kpiPick, kpiSnapshot, otIn, shipmentMargins, sincePeriod } from '../kpi';
import { oee, type Switches, switchesOf } from '../lean';
import { planOf } from '../plant';
import type { Command, HeadsState, LineDay, PlantState } from '../types';
import { blind } from './twin';

export interface RunOpts {
  /** горизонт, сутки, и число зёрен */
  days: number;
  seeds: number;
  /** двойник без истины (в игре — всегда); без него зерно 0 — сам завод, как обычный ход времени (проверка движка) */
  twin?: boolean;
}

/** Итог одного зерна. */
export interface SeedOut {
  seed: number;
  /**
   * заказы покупателей со сроком в горизонте: отгружен в срок и полностью или нет; ящиков не хватило; был ли он к
   * снимку — заказы, которые покупатели сделают во время прогона, на каждом зерне свои
   */
  orders: { order: string; customer: Id; due: number; ok: boolean; missing: number; known: boolean }[];
  /** серии, ещё не решённые к снимку: когда балк, когда упакована, когда выпущена или отклонена — если в горизонте */
  batches: { batch: string; bulk?: number; packed?: number; released?: number; rejected?: true }[];
  cash: number;
  /** Маржинальный доход отгрузок по правилам показателя продаж, копейки. */
  margin?: number;
  sales?: ReturnType<typeof shipmentMargins>;
  /** OEE линий за горизонт — ключевой машины, доли 1/10 000 */
  lines: { line: string; oee?: number }[];
  /** доля горизонта под стадиями — по помещениям, под упаковкой — по линиям, доли 1/10 000 */
  busy: { row: string; share: number }[];
  /** генеральные уборки помещений и переналадки линий, кончившиеся в горизонте (Б2г): сколько и их работа, с */
  switches: Switches;
  /**
   * в конце горизонта (Б5г): разрешённой ГП на складе, пачек, и запас материалов по цене партии, копейки; сверхурочные,
   * кончившиеся в горизонте, с — как срез суток показателей (kpi.ts)
   */
  fg: number;
  stock: number;
  ot: number;
  /** серий, выпущенных в горизонте (Б5г): и тех, которых к снимку ещё не было */
  released: number;
}

/** Сутки линии за горизонт — суммой; OEE ключевой машины (с наименьшим выпуском по номиналу). */
function horizonOee(days: LineDay[]): number | undefined {
  if (days.length === 0) return undefined;
  const ideal = days[0].ideal.map((_, i) => days.reduce((n, d) => n + (d.ideal[i] ?? 0), 0));
  let key = 0;
  ideal.forEach((v, i) => {
    if (v < ideal[key]) key = i;
  });
  const o = oee(
    { ideal: ideal[key], run: days.reduce((n, d) => n + (d.run[key] ?? 0), 0), out: days.reduce((n, d) => n + (d.times[key]?.out ?? 0), 0) },
    days.reduce((n, d) => n + d.good, 0),
  );
  return o?.oee;
}

/** Доля отрезка [from, to) под отрезками `spans`, доли 1/10 000. */
function share(spans: [number, number][], from: number, to: number): number {
  let sum = 0;
  for (const [a, b] of spans) sum += Math.max(0, Math.min(b, to) - Math.max(a, from));
  return Math.floor((sum * P_ONE) / (to - from));
}

/**
 * Итог зерна на копии `c` после хода времени с `from` по `to`; `open` — серии, ещё не решённые к снимку; `known` — заказы
 * снимка; `before` — уборки и переналадки суток снимка до него: их в горизонт не считать.
 */
function measure(db: ContentDb, c: PlantState, from: number, to: number, seed: number, open: string[], known: Set<string>, before: Switches): SeedOut {
  const plan = planOf(db, c.plan);
  const orders = Object.values(c.orders)
    .filter(o => o.due >= from && o.due < to)
    .map(o => ({ order: o.id, customer: o.customer, due: o.due, ok: o.status === 'shipped', missing: o.lines.reduce((n, l) => n + l.cases - l.shipped, 0), known: known.has(o.id) }));
  const batches = open.map(id => {
    const b = c.batches[id];
    const last = b.records.length === db.recipes[b.recipe].stages.length ? b.records[b.records.length - 1].end : undefined;
    return {
      batch: id,
      ...(last !== undefined && last >= from ? { bulk: last } : {}),
      ...(b.pack?.end !== undefined && b.pack.end >= from ? { packed: b.pack.end } : {}),
      ...(b.released !== undefined && b.released >= from ? { released: b.released } : {}),
      ...(b.status === 'rejected' ? { rejected: true as const } : {}),
    };
  });
  const d0 = momentOf(c.start, from).day;
  const d1 = momentOf(c.start, to).day;
  const days = c.losses.filter(d => d.day >= d0 && d.day <= d1);
  const stageSpans = new Map<string, [number, number][]>();
  const packSpans = new Map<string, [number, number][]>();
  for (const b of Object.values(c.batches)) {
    for (const r of b.records) stageSpans.set(r.room, [...(stageSpans.get(r.room) ?? []), [r.start, r.end]]);
    if (b.pack?.start !== undefined) packSpans.set(b.pack.line, [...(packSpans.get(b.pack.line) ?? []), [b.pack.start, b.pack.end ?? to]]);
  }
  // помещения стадий — все помещения их типов (Б7г): второе помещение вида — своей загрузкой
  const types = new Set(Object.values(db.recipes).flatMap(r => r.stages.map(st => st.room)));
  const rooms = new Set(plan.plant.rooms.filter(r => types.has(r.type)).map(r => r.id));
  const all = switchesOf(days);
  const snap = kpiSnapshot(db, c);
  const { margin } = kpiPick(db, c, sincePeriod(c, from), ['margin']);
  return {
    seed,
    orders,
    batches,
    cash: c.cash.balance,
    ...(margin !== undefined ? { margin } : {}),
    ...(c.planning.executions?.length ? { sales: shipmentMargins(db, c, from, to) } : {}),
    lines: plan.plant.lines.map(l => {
      const o = horizonOee(days.flatMap(d => (d.lines[l.id] ? [d.lines[l.id]] : [])));
      return { line: l.id, ...(o !== undefined ? { oee: o } : {}) };
    }),
    busy: [
      ...plan.plant.rooms.filter(r => rooms.has(r.id)).map(r => ({ row: r.id, share: share(stageSpans.get(r.id) ?? [], from, to) })),
      ...plan.plant.lines.map(l => ({ row: l.id, share: share(packSpans.get(l.id) ?? [], from, to) })),
    ],
    switches: { major: all.major - before.major, majorSec: all.majorSec - before.majorSec, changes: all.changes - before.changes, changeSec: all.changeSec - before.changeSec },
    fg: snap.fg,
    stock: snap.stock,
    ot: otIn(c, from, to),
    released: Object.values(c.batches).filter(b => b.released !== undefined && b.released >= from && b.released < to).length,
  };
}

/**
 * Режимы отделов копии (Б5б): «советует» — как «сам», прогон отвечает, что будет, если игрок принимает предложения;
 * «вручную» — как есть: без команд варианта отдел молчит. Предложений в копии нет.
 */
export function runHeads(s: PlantState): HeadsState {
  const mode: HeadsState['mode'] = { ...s.heads.mode };
  for (const h of MODED) if (modeOf(s, h) === 'advise') mode[h] = 'auto';
  // записки без ответа (Б5д) — руководитель ответит в копии в свой час; о чём уже спрашивали — не спросит снова
  // заместители, «Некому решить» и отработанные правила (Б5в; с Б7б — в `heads`) — как у завода
  const { deputies, noOne, ruled } = s.heads;
  return {
    mode,
    open: {},
    no: {},
    ...(s.heads.memos ? { memos: [...s.heads.memos] } : {}),
    ...(s.heads.asked ? { asked: { ...s.heads.asked } } : {}),
    ...(deputies ? { deputies: { ...deputies } } : {}),
    ...(noOne ? { noOne: { ...noOne } } : {}),
    ...(ruled ? { ruled: { ...ruled } } : {}),
  };
}

/** Зерно `k` варианта: копия состояния, двойник (если не выключен), команды варианта по порядку, ход времени на горизонт. */
export function runSeed(db: ContentDb, s: PlantState, variant: Command[], o: RunOpts, k: number): PlantState {
  // копия — без журнала решений (Б5а), закрытых месяцев показателей (Б5ж) и сменно-суточных заданий (Б6б): будущему
  // они не нужны, правила их не читают; режимы отделов — «советует» как «сам» (Б5б). Записки без ответа (Б5д)
  // остаются: руководитель ответит на них в свой час; на вопросы «Просят решить» в копии никто не ответит —
  // руководитель решит, как сейчас; «Веду сам» — ведёт ООК, как «советует» — как «сам»
  const memos = s.journal.filter(r => r.memo && !r.memo.end);
  // план здания на месте не меняется (Б7а): копия делит его с заводом, и разбор плана (`planOf`) не считается на каждое зерно
  const { daily: _daily, executions: _executions, ...planning } = s.planning;
  // стройку прогон не повторяет (Б7б): шаги отмены — без копии, перестраиваемое и сносимое — как у завода
  const build = s.build ? { build: { ...s.build, undo: [] } } : {};
  const c: PlantState = {
    ...structuredClone({ ...s, plan: undefined, journal: memos, story: { chronicle: [] }, heads: runHeads(s), kpi: { ...s.kpi, months: [] }, planning, ...build }),
    plan: s.plan,
  };
  for (const inv of Object.values(c.investigations)) delete inv.lead;
  if (o.twin !== false) blind(db, c, k);
  for (const cmd of variant) apply(db, c, cmd);
  apply(db, c, { kind: 'advance', seconds: o.days * DAY });
  return c;
}

/** Прогон варианта: итог каждого зерна; `seed` — после каждого зерна (ход прогона, Б5г). Состояние `s` не меняется. */
export function runPlan(db: ContentDb, s: PlantState, variant: Command[], o: RunOpts, seed?: (k: number) => void): SeedOut[] {
  const open = Object.values(s.batches)
    .filter(b => b.status !== 'released' && b.status !== 'rejected' && b.status !== 'cancelled')
    .map(b => b.id);
  const known = new Set(Object.keys(s.orders));
  const day = momentOf(s.start, s.t).day;
  const before = switchesOf(s.losses.filter(d => d.day === day));
  const out: SeedOut[] = [];
  for (let k = 0; k < o.seeds; k++) {
    const c = runSeed(db, s, variant, o, k);
    const to = c.t;
    out.push(measure(db, c, to - o.days * DAY, to, k, open, known, before));
    seed?.(k);
  }
  return out;
}

/** Наименьшее, медиана, наибольшее. */
export type Range = [number, number, number];

/** Наименьшее, медиана (нижняя из двух средних) и наибольшее; пусто — нет. */
export function range(xs: number[]): Range | undefined {
  if (xs.length === 0) return undefined;
  const v = [...xs].sort((a, b) => a - b);
  return [v[0], v[Math.floor((v.length - 1) / 2)], v[v.length - 1]];
}

/** На одном снимке и горизонте. Медиана разностей по одним и тем же зёрнам сохраняет связь вариантов.
 * Задание, ушедшее за горизонт, нельзя просто выкинуть из оценки задержки. */
export function pairedDelay(batch: string, original: readonly Pick<SeedOut, 'seed' | 'batches'>[], shifted: readonly Pick<SeedOut, 'seed' | 'batches'>[]) {
  const ends = (runs: typeof original) => {
    const bySeed = new Map<number, number | undefined>();
    for (const run of runs) {
      if (bySeed.has(run.seed)) throw new Error('duplicate seed');
      bySeed.set(run.seed, run.batches.find(b => b.batch === batch)?.bulk);
    }
    return bySeed;
  };
  const a = ends(original);
  const b = ends(shifted);
  const missing: number[] = [];
  const pairs: { seed: number; delay: number }[] = [];
  for (const seed of [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y)) {
    const from = a.get(seed);
    const to = b.get(seed);
    if (from === undefined || to === undefined) missing.push(seed);
    else pairs.push({ seed, delay: to - from });
  }
  return { batch, pairs, missing, range: missing.length ? null : range(pairs.map(p => p.delay)) ?? null };
}

type Outcome = Pick<SeedOut, 'seed' | 'orders' | 'cash' | 'margin' | 'ot'>;

/** Эффект правки. Одинаковое число срывов может скрыть обмен одного заказа на другой. */
export function pairedImpact(before: readonly Outcome[], after: readonly Outcome[]) {
  const other = new Map(after.map(x => [x.seed, x]));
  if (!before.length || other.size !== after.length || before.length !== after.length ||
      new Set(before.map(x => x.seed)).size !== before.length) return undefined;
  const orders = before[0].orders.filter(o => o.known).map(o => ({
    order: o.order, customer: o.customer, due: o.due, saved: 0, lost: 0,
  }));
  const cash: number[] = [], margin: number[] = [], overtime: number[] = [];
  for (const a of before) {
    const b = other.get(a.seed);
    if (!b) return undefined;
    cash.push(b.cash - a.cash);
    overtime.push(b.ot - a.ot);
    if (a.margin !== undefined && b.margin !== undefined) margin.push(b.margin - a.margin);
    const left = a.orders.filter(o => o.known);
    const right = b.orders.filter(o => o.known);
    if (left.length !== orders.length || right.length !== orders.length) return undefined;
    for (const row of orders) {
      const x = left.find(o => o.order === row.order);
      const y = right.find(o => o.order === row.order);
      if (!x || !y || x.due !== row.due || y.due !== row.due) return undefined;
      if (!x.ok && y.ok) row.saved++;
      if (x.ok && !y.ok) row.lost++;
    }
  }
  return { orders, cash: range(cash)!, overtime: range(overtime)!,
    margin: margin.length === before.length ? range(margin) : undefined };
}

/** Сравнение двух вариантов. Итог каждого из них сам по себе остаётся тем же. */
export type PlanImpact = NonNullable<ReturnType<typeof pairedImpact>> & { delays: Record<string, Range | null> };

/** Итог варианта по зёрнам. */
export interface RunSum {
  seeds: number;
  days: number;
  /** заказы снимка со сроком в горизонте: в скольких зёрнах сорвётся; по сроку */
  orders: { order: string; customer: Id; due: number; fails: number; missing: number }[];
  /** заказы, которые покупатели сделают во время прогона, со сроком в горизонте: сколько и сколько сорвётся — по зёрнам */
  later: { placed: Range; failed: Range };
  /** серии: балк, упаковка, выпуск — по зёрнам, где это случилось в горизонте, и в скольких зёрнах; отклонена — в скольких */
  batches: { batch: string; bulk?: Range; bulkIn: number; packed?: Range; released?: Range; releasedIn: number; rejected: number }[];
  cash: Range;
  lines: { line: string; oee?: Range }[];
  /** узкое место — строка с наибольшей медианой доли горизонта под работой */
  busy: { row: string; share: Range }[];
  /** генеральные уборки и переналадки в горизонте (Б2г): сколько и их работа, с, — по зёрнам */
  switches: Record<keyof Switches, Range>;
  /** в конце горизонта (Б5г): разрешённой ГП, пачек, запас материалов, копейки; сверхурочные в горизонте, с — по зёрнам */
  fg: Range;
  stock: Range;
  ot: Range;
  /**
   * по зёрнам (Б5г): заказов со сроком в горизонте, которые сорвутся, — и снимка, и новых; недопоставленных ящиков; серий,
   * выпущенных в горизонте
   */
  failed: Range;
  short: Range;
  released: Range;
}

export function summarize(outs: SeedOut[], days: number): RunSum {
  const first = outs[0];
  // заказ снимка есть на каждом зерне: его срок в горизонте от зерна не зависит
  const orders = (first?.orders ?? [])
    .filter(x => x.known)
    .map(({ order, customer, due }) => {
      const rows = outs.map(o => o.orders.find(x => x.order === order)!);
      return { order, customer, due, fails: rows.filter(x => !x.ok).length, missing: Math.max(...rows.map(x => x.missing)) };
    })
    .sort((a, b) => a.due - b.due || Number(a.order.slice(1)) - Number(b.order.slice(1)));
  const later = {
    placed: range(outs.map(o => o.orders.filter(x => !x.known).length)) ?? [0, 0, 0],
    failed: range(outs.map(o => o.orders.filter(x => !x.known && !x.ok).length)) ?? [0, 0, 0],
  };
  const batches = (first?.batches ?? []).map(({ batch }) => {
    const rows = outs.map(o => o.batches.find(x => x.batch === batch)!);
    const bulk = rows.flatMap(x => (x.bulk !== undefined ? [x.bulk] : []));
    const packed = rows.flatMap(x => (x.packed !== undefined ? [x.packed] : []));
    const released = rows.flatMap(x => (x.released !== undefined ? [x.released] : []));
    const r = { bulk: range(bulk), packed: range(packed), released: range(released) };
    return {
      batch,
      ...(r.bulk ? { bulk: r.bulk } : {}),
      bulkIn: bulk.length,
      ...(r.packed ? { packed: r.packed } : {}),
      ...(r.released ? { released: r.released } : {}),
      releasedIn: released.length,
      rejected: rows.filter(x => x.rejected).length,
    };
  });
  return {
    seeds: outs.length,
    days,
    orders,
    later,
    batches,
    cash: range(outs.map(o => o.cash)) ?? [0, 0, 0],
    lines: (first?.lines ?? []).map(({ line }) => {
      const r = range(outs.flatMap(o => o.lines.filter(x => x.line === line && x.oee !== undefined).map(x => x.oee!)));
      return { line, ...(r ? { oee: r } : {}) };
    }),
    busy: (first?.busy ?? []).map(({ row }) => ({ row, share: range(outs.map(o => o.busy.find(x => x.row === row)!.share))! })),
    switches: {
      major: range(outs.map(o => o.switches.major)) ?? [0, 0, 0],
      majorSec: range(outs.map(o => o.switches.majorSec)) ?? [0, 0, 0],
      changes: range(outs.map(o => o.switches.changes)) ?? [0, 0, 0],
      changeSec: range(outs.map(o => o.switches.changeSec)) ?? [0, 0, 0],
    },
    fg: range(outs.map(o => o.fg)) ?? [0, 0, 0],
    stock: range(outs.map(o => o.stock)) ?? [0, 0, 0],
    ot: range(outs.map(o => o.ot)) ?? [0, 0, 0],
    failed: range(outs.map(o => o.orders.filter(x => !x.ok).length)) ?? [0, 0, 0],
    short: range(outs.map(o => o.orders.reduce((n, x) => n + x.missing, 0))) ?? [0, 0, 0],
    released: range(outs.map(o => o.released)) ?? [0, 0, 0],
  };
}
