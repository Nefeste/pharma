// Планёрка и касса (docs/specs/2026-10-panels.md, 3в): виды для панелей — чистые функции из состояния, как склад и карточка
// (views.ts). Планёрка говорит о вчерашних календарных сутках — потери, смены и OEE движок ведёт по ним, — о событиях за
// 24 часа до неё и о том, что ждёт сейчас. Данные — без слов и без истины: время машин, счётчики линии, ожидания задач,
// записи отклонений, журнал оборудования, решения, заказы и проводки — то, что завод мог узнать.
import { stepsOf } from '../engine/equip';
import type { ContentDb, Dept, DevClass, Id, OvertimeMode, ParamUnit, SeatId } from '../content/types';
import { batchNo } from '../engine/batchno';
import { DAY, momentOf } from '../engine/core/calendar';
import { dueOf } from '../engine/devclass';
import { inForce } from '../engine/docs';
import { MORNING } from '../engine/engine';
import { HEAD_SEAT } from '../engine/journal';
import { meetingRooms } from './environment';
import { stopRows } from './stops';
import { decisionTrail } from './trail';
import { labOrder } from './lab';
import { memoAt } from '../engine/memos';
import { cleanBatch, closedAt, closedShifts, kpiCtx, type KpiPeriod, kpiPick, oeeOf, rejectedAt, sincePeriod } from '../engine/kpi';
import { AREA, type Oee, oee, rhythm, shiftsOfDay, type Switches, switchesOf } from '../engine/lean';
import { orderRisks, type OrderRisk } from '../engine/market';
import { forecast } from '../engine/plan/schedule';
import { planOf } from '../engine/plant';
import { devsOf, openDevs } from '../engine/qa';
import { unitsOfLot } from '../engine/stock';
import type { AssetFamily, Batch, CashItem, DayLoss, DeptMode, Deviation, Head, LineDay, MachineTimes, PathStep, PlantState, TaskKind, WageParts, WaitCause } from '../engine/types';
import { type BossRow, bossMeeting } from './bosses';
import { type CapaRow, capaRow } from './devs';
import { type PeopleMeeting, peopleMeeting } from './hire';
import { type LeaveMeeting, leaveMeeting } from './leave';
import { type HoursMeeting, hoursMeeting } from './hours';
import { type DailyMeeting, dailyMeeting } from './daily';
import { jobsOf } from './jobs';
import { type HeadDay, headDays, type JournalRow, memoDays, openAsks } from './journal';
import { type MonthClose, monthClose } from './kpi';
import { type FcMeeting, fcMeeting } from './forecast';
import { type EditsMeeting, editsMeeting } from './edits';
import { type MrpMeeting, mrpMeeting } from './mrp';
import { type ProjectRow, projectRow } from './portfolio';
import { type SopMeeting, sopMeeting } from './sop';
import { type PartnerSum, partnerSum } from './partners';
import { type TrainSum, trainSum } from './people';
import { type AssetSum, assetSum } from './places';
import type { Thing } from './views';
import { type RejectSum, rejectSum } from './waste';

/**
 * Планёрка в 08:00 суток `day` (номер дня от 1970-01-01). `since` — мгновение завода, с которого окно ведёт эту игру: с
 * ним планёрка несёт итог игры (`session`).
 */
export interface MorningQuery {
  view: 'morning';
  day: number;
  since?: number;
}

export interface CashQuery {
  view: 'cash';
  page: number;
}

/** Касса верхней полосы. */
export interface TopQuery {
  view: 'top';
}

type Code = [number, number, number];
const code = (c: { y: number; m: number; n: number }): Code => [c.y, c.m, c.n];
const num = (id: string) => Number(id.slice(1));

// ---------------------------------------------------------------- вчера

/** Составляющая потерь ключевой машины: авария, наладка, микроостановки, ожидание соседей, медленнее номинала, брак. */
export type LineLoss = 'fail' | 'setup' | 'micro' | 'wait' | 'speed' | 'quality';

/** Сутки линии на планёрке: номер линии по плану; ключевая машина, OEE, главная потеря; при ожидании — сосед. */
/**
 * OEE ключевой машины в видах: без времени работы нет производительности, без выпуска — качества — их нет и в виде, как
 * у окна «Показатели» (`oeePartsOf`): делить не на что, и окно пишет прочерк, а не ноль (ISO 22400-2, табл. 10–11).
 */
export interface LineOee {
  a: number;
  p?: number;
  q?: number;
  oee: number;
}

export interface LineSum {
  line: number;
  key?: number;
  oee?: LineOee;
  loss?: { what: LineLoss; sec: number };
  neighbour?: { k: number; what: 'fail' | 'micro'; sec: number };
}

/**
 * Главная потеря суток: ожидание задач отдела по причине — с Б1л без «нет смены» и с местом, где этого ждали больше
 * всего, — потеря линии, перевозки техники, пешие переходы.
 */
export type MainLoss =
  | { k: 'wait'; dept: Dept; cause: WaitCause; sec: number; spot?: string }
  | ({ k: 'line'; sec: number } & Required<Pick<LineSum, 'line' | 'key' | 'loss'>> & Pick<LineSum, 'neighbour'>)
  | { k: 'move'; sec: number; cm: number; empty: number }
  | { k: 'walk'; sec: number; cm: number };

export interface ShiftRow {
  line: string;
  shift: Id;
  plan: number;
  fact?: number;
}

// ---------------------------------------------------------------- с прошлой планёрки и сейчас

export interface DevRow {
  t: number;
  /** номер отклонения (Б1г): строка ведёт к его карточке */
  dev: number;
  kind: Deviation['kind'];
  lot?: Code;
  /** номер серии строкой (src/engine/batchno.ts) */
  batch?: string;
  material?: Id;
  /** расследование отклонения (часть 4): к его доске ведёт строка */
  inv?: string;
  /** класс сейчас (Б5е) */
  cls: DevClass;
}

export interface DecisionRow {
  t: number;
  lot: Code;
  material: Id;
  status: 'released' | 'rejected';
  batch?: string;
}

export interface MaintRow {
  t: number;
  thing?: Thing;
  type: Id;
  part: string;
  what: 'failure' | 'repair' | 'replace';
  wear: number;
}

export interface LabNow {
  queued: number;
  prep: number;
  run: number;
  review: number;
  /** заняты: вид прибора */
  busy: Id[];
  /** самая старая открытая задача лаборатории и чего она ждёт */
  oldest?: { task: TaskKind; since: number; wait?: WaitCause };
}

/** Нехватка материала заданиям одного вида: сколько заданий, всего не хватает; до комплектации у серии ещё нет номера. */
export interface ShortRow {
  /** задания на упаковку — не на серию */
  pack: boolean;
  material: Id;
  orders: number;
  qty: number;
  /** ближайший заказ поставщику с этим материалом */
  po?: { id: string; eta: number };
}

export interface BrokenRow {
  thing?: Thing;
  type: Id;
  part: string;
  since: number;
  /** ремонт идёт; ждёт людей; ждёт запчасть */
  repair: 'busy' | 'open' | 'spare';
}

export function repairState(s: PlantState, taskId?: string): BrokenRow['repair'] {
  const task = taskId ? s.tasks[taskId] : undefined;
  return task ? (task.state === 'busy' ? 'busy' : 'open') : 'spare';
}

/** Заказ под угрозой — по правилу движка (`orderRisks`, market.ts): его же разбирает тревога часа (Б2а). */
export type RiskRow = OrderRisk;

/**
 * Неоценённое отклонение (Б1г): номер, вид, серия, когда открыто и срок расследования; оценка идёт; расследование,
 * которое его решает.
 */
export interface PendingDev {
  dev: number;
  kind: Deviation['kind'];
  batch?: string;
  /** номер серии `B<n>` — к её досье (Б1д) */
  bn?: number;
  opened: number;
  due: number;
  assessing?: true;
  inv?: string;
  /** класс (Б5е) и срок прошёл */
  cls: DevClass;
  late?: true;
}

/**
 * CAPA на планёрке (Б5е): назначенные и ещё не выполненные; выполненные и назначенные за сутки до планёрки; проверки
 * эффективности — сделанные за сутки и те, что придутся на семь суток после неё.
 */
export interface CapaMeeting {
  open: CapaRow[];
  day: CapaRow[];
  checks: CapaRow[];
  soon: CapaRow[];
}

/**
 * Удержанная серия (Б1г): уполномоченное лицо держит её ГП; позиция; первая паллета — к решению по серии; неоценённые
 * отклонения и с оценкой «отклонить серию» — номерами.
 */
export interface HeldRow {
  code: string;
  /** номер серии `B<n>` — к её досье (Б1д) */
  bn: number;
  sku: Id;
  unit?: number;
  open: number[];
  reject: number[];
}

export interface MorningView {
  environment: ReturnType<typeof meetingRooms>;
  stops: ReturnType<typeof stopRows>;
  trail?: ReturnType<typeof decisionTrail>;
  view: 'morning';
  day: number;
  /** вчера завода ещё не было: первая планёрка игры */
  first?: true;
  shifts: ShiftRow[];
  rhythm?: number;
  lines: LineSum[];
  main?: MainLoss;
  /** вчера (Б2г): уборки помещений — генеральные и малые — и переналадки линий, сколько и их работа */
  cleans?: DayLoss['cleans'];
  changes?: DayLoss['changes'];
  deviations: DevRow[];
  decisions: DecisionRow[];
  maint: MaintRow[];
  shipments: { t: number; customer: Id; cases: number }[];
  closed: { t: number; customer: Id; status: 'short' | 'late'; missing: number }[];
  lab: LabNow;
  short: ShortRow[];
  broken: BrokenRow[];
  risk: RiskRow[];
  /**
   * заказы без покрытия (Б6а): сколько открытых заказов покупателей к сроку не покроет ГП — свободная и та, что по
   * прогону расписания выйдет в оборот, — и сколько ящиков не хватит (src/sim/jobs.ts); все покрыты — нет
   */
  uncovered?: { orders: number; cases: number };
  /**
   * сменно-суточные задания (Б6б): вчерашнее, закрытое в 08:00 дня планёрки, — по отделам с итогом и тем, кого ждали, —
   * и поставленное тогда же (src/sim/daily.ts)
   */
  daily: DailyMeeting;
  /** что ждёт решения (Б1г): неоценённые отклонения и удержанные серии */
  pending: PendingDev[];
  held: HeldRow[];
  /** политики отделов (Б4а): «Сверхурочные» — для решения у потери «нет часов» (Б1г) */
  policy: Record<Dept, OvertimeMode>;
  /** допуски сейчас (Б3б): кто потеряет допуск в срок предупреждения и кто уже не допущен */
  training: TrainSum;
  /** калибровка и квалификация (Б3в): визиты подрядчика сегодня, что кончится в срок предупреждения, что просрочено */
  assets: AssetSum;
  /** поставщики (Б3г): оценки и аудиты в срок предупреждения, приостановленные пары, договоры, недобор */
  partners: PartnerSum;
  /** рабочее время (Б4а): сверхурочные вчера, кто ближе к пределу года, праздники и короткие дни недели */
  hours: HoursMeeting;
  /** люди (Б4в): кто выходит и уходит за 7 суток, заявления за сутки, испытания к концу, новые кандидаты */
  people: PeopleMeeting;
  /** отпуска (Б4г): кто в отпуске, уходит и выходит; черновик графика до утверждения; у сценария без отпусков — нет */
  leave?: LeaveMeeting;
  /**
   * касса: остаток, за сутки до планёрки, ближайший счёт; стройка (Б7б) — потрачено на неё за те же сутки с НДС, со
   * сносом и отменой; не строили — нет
   */
  cash: { balance: number; day: number; next?: { due: number; item: CashItem; sum: number }; build?: number };
  /** оборудование (Б7в): единицы на пути — класс, шаг, день из скольких, обещанный день поставки; нет — пусто */
  units: { id: string; type: Id; step: PathStep; day: number; days: number; due?: number }[];
  /** ваше место (3е): итог каждого взятого места за время на нём */
  seats: SeatSum[];
  /** уставки не по цели (Б1ж): какие и с какого мгновения */
  modes: ModeRow[];
  /** решения за сутки (Б5а): строка на руководителя — сколько, какие, у заказов поставщикам — предоплата */
  heads: HeadDay[];
  /** предложения (Б5б) и вопросы «Просят решить» (Б5д): открытые, новые сверху — с причиной и вариантами у поста */
  asks: JournalRow[];
  /** записки и вопросы за сутки (Б5д): ответы на записки и вопросы, решённые без игрока */
  memos: JournalRow[];
  /** CAPA (Б5е): назначенные, за сутки и проверки эффективности; нет ни одной CAPA — нет */
  capa?: CapaMeeting;
  /** итог игры (обёртка): что завод сделал с мгновения `since` запроса; меньше суток игры — нет */
  session?: SessionSum;
  /** хроника (Б10): записей за сутки до этой планёрки */
  chron: number;
  /** отклонённое (Б1з): места зоны, ждущие места, вывоз, вывозы с прошлой планёрки; у сценария без подрядчика — нет */
  rejects?: RejectSum;
  /** итоги месяца (Б5ж): на первой планёрке месяца — что сдвинулось сильнее всего против месяца до него */
  month?: MonthClose;
  /** прогноз продаж (Б6в): в первые сутки после закрытия месяца — заказано и прогнозы на него, прогноз нынешнего */
  forecast?: FcMeeting;
  /** совещание S&OP (Б6г): в день совещания — его час; план, утверждённый за сутки, — итог; ни того ни другого — нет */
  sop?: SopMeeting;
  /** материалы (Б6д): плановые заказы с датой сегодня и раньше, заказы в пути, которые опоздают; нечего — нет */
  materials?: MrpMeeting;
  /** правки плана (Б6е): события коммерции и правки в замороженном горизонте с ценой за 24 часа; ничего — нет */
  edits?: EditsMeeting;
  /** проекты (Б7д): идущие и введённые за сутки — этап и чего ждёт; этап сменился за 24 часа — в `fresh`; нечего — нет */
  projects?: { rows: ProjectRow[]; fresh: string[] };
  /** руководители (Б5в): где сегодня решает не руководитель — «и. о.» с его навыком, или некому; все на месте — пусто */
  bosses: BossRow[];
}

/**
 * Уставка не по цели (Б1ж): режим стадии карты — карта в силе, стадия и единица режима — или скорость блистерной
 * позиции; уставка и цель — в единицах движка (скорость блистерной — блистеров в минуту); с какого мгновения.
 */
export interface ModeRow {
  recipe?: Id;
  stage?: string;
  unit?: ParamUnit;
  sku?: Id;
  param: string;
  v: number;
  target: number;
  from: number;
}

/** Уставки не по цели — по ключам уставок завода, в редакциях, которые действуют сегодня; по порядку задания. */
export function modeRows(db: ContentDb, s: PlantState): ModeRow[] {
  const day = momentOf(s.start, s.t).day;
  const rows: ModeRow[] = [];
  for (const [key, sp] of Object.entries(s.setpoints)) {
    const [code, stage, param] = key.split('/');
    if (param !== undefined) {
      const r = Object.values(db.recipes).find(x => x.doc.code === code);
      const id = r && inForce(db, 'recipes', r.id, day);
      const p = id ? db.recipes[id].stages.find(st => st.id === stage)?.params.find(x => x.id === param) : undefined;
      if (id && p) rows.push({ recipe: id, stage, unit: p.unit, param, v: sp.v, target: p.target, from: sp.from });
    } else {
      const k = Object.values(db.skus).find(x => x.doc.code === code);
      const id = k && inForce(db, 'skus', k.id, day);
      if (id) rows.push({ sku: id, param: 'speed', v: sp.v, target: db.skus[id].speed.target, from: sp.from });
    }
  }
  return rows.sort((a, b) => a.from - b.from);
}

const LOAD: (keyof MachineTimes)[] = ['run', 'slow', 'micro', 'fail', 'wait', 'setup'];
const ORDER: LineLoss[] = ['fail', 'setup', 'micro', 'wait', 'speed', 'quality'];

/** Машина по имени в плане — вещь для карточки: машина линии или оборудование участка. */
function thingOf(db: ContentDb, s: PlantState, id: string): { thing?: Thing; type: Id } {
  const plan = planOf(db, s.plan);
  for (const [line, l] of plan.plant.lines.entries()) {
    const k = l.machines.findIndex(m => m.id === id);
    if (k >= 0) return { thing: { kind: 'machine', line, k }, type: l.machines[k].type };
  }
  const i = plan.plant.equipment.findIndex(e => e.id === id);
  return i >= 0 ? { thing: { kind: 'equipment', i }, type: plan.plant.equipment[i].type } : { type: id };
}

/**
 * Сутки линии: ключевая машина — с наименьшим выпуском по номиналу за загрузку (`10-domain.md`, §6: КПД линии относят к
 * ключевой машине); её OEE и главная составляющая потерь в секундах. Медленнее номинала и брак — в секундах при среднем
 * номинале суток. Если главная — ожидание соседей, рядом — сосед, который стоял дольше всех.
 */
export function lineSum(n: number, ld: LineDay | undefined): LineSum {
  if (!ld) return { line: n };
  let key = 0;
  ld.ideal.forEach((v, i) => {
    if (v < ld.ideal[key]) key = i;
  });
  const t = ld.times[key];
  const o = oee({ ideal: ld.ideal[key], run: ld.run[key], out: t.out }, ld.good);
  if (!o) return { line: n };
  const load = LOAD.reduce((x, k) => x + t[k], 0);
  const nu = ld.ideal[key] / load;
  const sec: Record<LineLoss, number> = {
    fail: t.fail,
    setup: t.setup,
    micro: t.micro,
    wait: t.wait,
    speed: Math.max(0, Math.round(t.slow - t.slowOut / nu)),
    quality: Math.max(0, Math.round((t.out - ld.good) / nu)),
  };
  const what = ORDER.reduce((a, b) => (sec[b] > sec[a] ? b : a));
  const shown: LineOee = { a: o.a, ...(ld.run[key] > 0 ? { p: o.p } : {}), ...(t.out > 0 ? { q: o.q } : {}), oee: o.oee };
  const out: LineSum = { line: n, key, oee: shown, ...(sec[what] > 0 ? { loss: { what, sec: sec[what] } } : {}) };
  if (what === 'wait' && sec.wait > 0) {
    let best: LineSum['neighbour'];
    ld.times.forEach((m, k) => {
      if (k === key) return;
      for (const w of ['fail', 'micro'] as const) if (m[w] > 0 && (!best || m[w] > best.sec)) best = { k, what: w, sec: m[w] };
    });
    if (best) out.neighbour = best;
  }
  return out;
}

/**
 * Главная потеря суток: больше всего секунд — ожидание задач отдела по причине, потеря линии, перевозки, переходы. С Б1л
 * ожидание, пока людей роли нет в смене, — не главная потеря: это устройство смен, а не потеря дня; у ожидания — место,
 * где задачи отдела ждали этого больше всего, при равных — первое по имени.
 */
export function mainLoss(d: DayLoss | undefined, lines: LineSum[]): MainLoss | undefined {
  if (!d) return undefined;
  const all: MainLoss[] = [];
  const spots = Object.keys(d.spots ?? {}).sort();
  for (const [dept, causes] of Object.entries(d.wait))
    for (const [cause, sec] of Object.entries(causes ?? {})) {
      if (cause === 'shift') continue;
      let spot: string | undefined;
      let most = 0;
      for (const k of spots) {
        const x = d.spots[k].wait?.[dept as Dept]?.[cause as WaitCause] ?? 0;
        if (x > most) {
          most = x;
          spot = k;
        }
      }
      all.push({ k: 'wait', dept: dept as Dept, cause: cause as WaitCause, sec: sec ?? 0, ...(spot ? { spot } : {}) });
    }
  for (const l of lines) if (l.loss && l.key !== undefined) all.push({ k: 'line', sec: l.loss.sec, line: l.line, key: l.key, loss: l.loss, ...(l.neighbour ? { neighbour: l.neighbour } : {}) });
  const mv = Object.values(d.move);
  all.push({ k: 'move', sec: mv.reduce((n, x) => n + (x?.sec ?? 0), 0), cm: mv.reduce((n, x) => n + (x ? x.loaded + x.empty : 0), 0), empty: mv.reduce((n, x) => n + (x?.empty ?? 0), 0) });
  const wk = Object.values(d.walk);
  all.push({ k: 'walk', sec: wk.reduce((n, x) => n + (x?.sec ?? 0), 0), cm: wk.reduce((n, x) => n + (x?.cm ?? 0), 0) });
  const best = all.reduce<MainLoss | undefined>((a, b) => (b.sec > (a?.sec ?? 0) ? b : a), undefined);
  return best;
}

/** Изменение кассы за 24 часа до `t`: проводки идут по времени — с конца, пока не старше суток. */
function dayChange(s: PlantState, t: number, item?: CashItem): number {
  const l = s.cash.ledger;
  let n = 0;
  for (let i = l.length - 1; i >= 0 && l[i].t > t - DAY; i--) if (l[i].t <= t && (item === undefined || l[i].item === item)) n += l[i].sum;
  return n;
}

/** Стройка за сутки до планёрки (Б7б): потрачено с НДС, со сносом и отменой; стройки за сутки не было — ничего. */
function buildDay(s: PlantState): { build?: number } {
  if (!s.build) return {};
  const n = -dayChange(s, s.t, 'build');
  return s.cash.ledger.some(e => e.item === 'build' && e.t > s.t - DAY && e.t <= s.t) ? { build: n } : {};
}

/** Планёрка суток `day`: вчера — календарные сутки; события — за 24 часа до 08:00; сейчас — эта минута. */
export function morningView(db: ContentDb, s: PlantState, q: MorningQuery): MorningView {
  const plan = planOf(db, s.plan);
  const day0 = momentOf(s.start, 0).day;
  const at = (q.day - day0) * DAY + MORNING;
  const from = at - DAY;
  const inW = (t: number) => t >= from && t < at;
  const yest = s.losses.find(d => d.day === q.day - 1);
  // вчера
  const tasks = shiftsOfDay(s, q.day - 1);
  const lines = plan.plant.lines.map((l, n) => lineSum(n, yest?.lines[l.id]));
  const r = rhythm(tasks);
  // с прошлой планёрки
  const deviations: DevRow[] = Object.values(s.deviations)
    .filter(d => inW(d.opened))
    .map(d => ({
      t: d.opened,
      dev: num(d.id),
      kind: d.kind,
      ...(d.lot && s.lots[d.lot] ? { lot: code(s.lots[d.lot].code), material: s.lots[d.lot].material } : {}),
      ...(d.batch && s.batches[d.batch] ? { batch: batchNo(s.batches[d.batch].code) } : {}),
      ...(d.inv ? { inv: d.inv } : {}),
      cls: d.cls,
    }));
  const decisions: DecisionRow[] = Object.values(s.lots)
    .filter(l => l.supplier !== 'start' && (l.status === 'released' || l.status === 'rejected') && l.since !== undefined && inW(l.since))
    .map(l => ({
      t: l.since!,
      lot: code(l.code),
      material: l.material,
      status: l.status as 'released' | 'rejected',
      ...(l.batch && s.batches[l.batch] ? { batch: batchNo(s.batches[l.batch].code) } : {}),
    }))
    .sort((a, b) => a.t - b.t);
  const maint: MaintRow[] = s.maintLog.filter(e => inW(e.t)).map(e => ({ t: e.t, ...thingOf(db, s, e.machine), part: e.part, what: e.what, wear: e.wear }));
  const shipments = Object.values(s.shipments)
    .filter(h => inW(h.t))
    .map(h => ({ t: h.t, customer: h.customer, cases: h.cases.length }));
  const closed = Object.values(s.orders)
    .filter(o => o.status === 'short' || o.status === 'late')
    .map(o => ({ o, t: o.shipment && s.shipments[o.shipment] ? s.shipments[o.shipment].t : o.due }))
    .filter(x => inW(x.t))
    .map(({ o, t }) => ({ t, customer: o.customer, status: o.status as 'short' | 'late', missing: o.lines.reduce((n, l) => n + l.cases - l.shipped, 0) }));
  // сейчас
  const tests = Object.values(s.tests);
  const count = (st: string) => tests.filter(x => x.state === st).length;
  const labTasks = Object.values(s.tasks)
    .filter(t => t.state === 'open' && AREA[t.kind] === 'qc')
    .sort((a, b) => a.created - b.created || num(a.id) - num(b.id));
  const lab: LabNow = {
    queued: count('queued'),
    prep: count('prep'),
    run: count('run'),
    review: count('review'),
    busy: Object.values(s.instruments)
      .filter(i => i.test)
      .map(i => i.type),
    ...(labTasks[0] ? { oldest: { task: labTasks[0].kind, since: labTasks[0].created, ...(labTasks[0].why ? { wait: labTasks[0].why } : {}) } } : {}),
  };
  const poOf = (material: Id) =>
    Object.values(s.pos)
      .filter(p => p.status === 'ordered' && p.lines.some(l => l.material === material))
      .sort((a, b) => a.eta - b.eta)[0];
  const byKey = new Map<string, ShortRow>();
  for (const b of Object.values(s.batches)) {
    const rows = [...(b.status === 'waiting' ? (b.short ?? []).map(x => ({ ...x, pack: false })) : []), ...(b.pack?.state === 'waiting' ? (b.pack.short ?? []).map(x => ({ ...x, pack: true })) : [])];
    for (const x of rows) {
      const key = `${x.pack}/${x.material}`;
      const row = byKey.get(key);
      if (row) {
        row.orders++;
        row.qty += x.qty;
        continue;
      }
      const po = poOf(x.material);
      byKey.set(key, { pack: x.pack, material: x.material, orders: 1, qty: x.qty, ...(po ? { po: { id: po.id, eta: po.eta } } : {}) });
    }
  }
  const short = [...byKey.values()];
  const broken: BrokenRow[] = Object.values(s.parts)
    .filter(p => p.state === 'failed')
    .map(p => ({ ...thingOf(db, s, p.machine), part: p.type, since: p.failed ?? s.t, repair: repairState(s, p.task) }));
  const next = s.cash.dues.filter(d => d.sum < 0).sort((a, b) => a.due - b.due)[0];
  const rejects = rejectSum(db, s, from, at);
  const month = monthClose(s, at);
  const fc = fcMeeting(db, s, at);
  const sop = sopMeeting(db, s, at);
  const materials = mrpMeeting(db, s);
  const edits = editsMeeting(db, s, from, at);
  const unc = jobsOf(db, s, forecast(db, s)).uncovered;
  const projects = Object.values(s.portfolio?.projects ?? {}).filter(p => (p.stage !== 'done' && p.stage !== 'stopped') || p.since >= from);
  return {
    view: 'morning',
    day: q.day,
    environment: meetingRooms(s, at),
    stops: stopRows(db, s, from, at),
    trail: decisionTrail(db, s),
    ...(q.day - 1 < day0 ? { first: true as const } : {}),
    shifts: tasks.map(t => ({ line: t.line, shift: t.shift, plan: t.plan, ...(t.fact !== undefined ? { fact: t.fact } : {}) })),
    ...(r !== undefined ? { rhythm: r } : {}),
    lines,
    ...(yest ? { main: mainLoss(yest, lines), cleans: yest.cleans, changes: yest.changes } : {}),
    deviations,
    decisions,
    maint,
    shipments,
    closed,
    lab,
    short,
    broken,
    risk: orderRisks(db, s),
    ...(unc.length > 0 ? { uncovered: { orders: new Set(unc.map(u => u.order)).size, cases: unc.reduce((a, u) => a + u.short, 0) } } : {}),
    daily: dailyMeeting(db, s, at),
    ...pendingOf(db, s),
    policy: { ...s.policy },
    training: trainSum(db, s),
    assets: assetSum(db, s),
    partners: partnerSum(db, s),
    hours: hoursMeeting(db, s),
    people: peopleMeeting(s),
    ...leaveOf(db, s),
    cash: { balance: s.cash.balance, day: dayChange(s, s.t), ...(next ? { next: { due: next.due, item: next.item, sum: next.sum } } : {}), ...buildDay(s) },
    units: Object.values(s.assets).flatMap(a => (a.path ? [{ id: a.id, type: a.type, step: a.path.step, day: a.path.day, days: stepsOf(db, a.type, !!a.path.move).find(x => x.step === a.path!.step)?.days ?? 0, ...(a.path.due !== undefined ? { due: a.path.due } : {}) }] : [])),
    seats: seatSums(db, s),
    modes: modeRows(db, s),
    heads: headDays(s, from, at),
    asks: openAsks(db, s),
    memos: memoDays(db, s, from, at),
    ...capaOf(db, s, from, at),
    ...(q.since !== undefined && at - q.since >= DAY ? { session: sessionSum(s, q.since, at) } : {}),
    chron: s.story.chronicle.filter(e => e.t >= at - DAY && e.t < at).length,
    ...(rejects ? { rejects } : {}),
    ...(month ? { month } : {}),
    ...(fc ? { forecast: fc } : {}),
    ...(sop ? { sop } : {}),
    ...(materials ? { materials } : {}),
    ...(edits ? { edits } : {}),
    ...(projects.length > 0 ? { projects: { rows: projects.map(p => projectRow(db, s, p.id)!), fresh: projects.filter(p => p.since >= from).map(p => p.id) } } : {}),
    bosses: bossMeeting(db, s),
  };
}

// ---------------------------------------------------------------- итог игры

/**
 * Итог игры (обёртка, docs/specs/2026-10-vertical-slice.md, «Итог игры»): что завод сделал с мгновения `from` до планёрки
 * `to` — по записям серий, заказов, отклонений, расследований и кассы, как итог места.
 */
export interface SessionSum {
  from: number;
  to: number;
  /** серии: балк готов, упаковка кончилась, выпущено и отклонено уполномоченным лицом или лабораторией */
  bulk: number;
  packed: number;
  released: number;
  rejected: number;
  /** пачек упаковано — без брака камеры — у заданий, которые кончились */
  packs: number;
  /** заказы покупателей, закрытые за игру, и из них отгруженные в срок и полностью */
  closed: number;
  onTime: number;
  /** отклонения, открытые за игру, и сколько из них ещё открыто; расследований закрыто */
  deviations: number;
  open: number;
  concluded: number;
  /** касса сейчас и её изменение за игру */
  balance: number;
  change: number;
}

export function sessionSum(s: PlantState, from: number, to: number): SessionSum {
  const inW = (t: number | undefined) => t !== undefined && t >= from && t < to;
  const batches = Object.values(s.batches);
  const packed = batches.filter(b => b.pack?.state === 'done' && inW(b.pack.end));
  const closed = Object.values(s.orders)
    .filter(o => o.status !== 'open')
    .filter(o => inW(o.shipment && s.shipments[o.shipment] ? s.shipments[o.shipment].t : o.due));
  const devs = Object.values(s.deviations).filter(d => inW(d.opened));
  return {
    from,
    to,
    bulk: batches.filter(b => b.bulk !== undefined && inW(s.lots[b.bulk]?.received)).length,
    packed: packed.length,
    released: batches.filter(b => b.status === 'released' && inW(b.released)).length,
    rejected: batches.filter(b => inW(rejectedAt(s, b))).length,
    packs: packed.reduce((n, b) => n + (b.pack!.cartons ?? 0) - (b.pack!.cartonRejects ?? 0), 0),
    closed: closed.length,
    onTime: closed.filter(o => o.status === 'shipped').length,
    deviations: devs.length,
    open: devs.filter(d => d.status === 'open').length,
    concluded: Object.values(s.investigations).filter(i => i.status === 'closed' && inW(i.conclusion?.t)).length,
    balance: s.cash.balance,
    change: s.cash.ledger.reduce((n, e) => n + (inW(e.t) ? e.sum : 0), 0),
  };
}

/** CAPA на планёрке (Б5е): по номеру; CAPA ещё нет — блока нет. */
function capaOf(db: ContentDb, s: PlantState, from: number, at: number): { capa?: CapaMeeting } {
  const all = Object.values(s.capas);
  if (all.length === 0) return {};
  const rows = all.map(c => ({ c, r: capaRow(db, s, c) }));
  const inW = (t: number | undefined) => t !== undefined && t >= from && t < at;
  return {
    capa: {
      open: rows.filter(x => x.c.done === undefined).map(x => x.r),
      day: rows.filter(x => inW(x.c.t) || inW(x.c.done)).map(x => x.r),
      checks: rows.filter(x => inW(x.c.check?.t)).map(x => x.r),
      soon: rows.filter(x => !x.c.check && x.r.checkAt !== undefined && x.r.checkAt >= at && x.r.checkAt < at + 7 * DAY).map(x => x.r),
    },
  };
}

/** Что ждёт решения (Б1г): неоценённые отклонения — старшие первыми; удержанные серии — по номеру задания. */
function leaveOf(db: ContentDb, s: PlantState): { leave?: LeaveMeeting } {
  const l = leaveMeeting(db, s);
  return l ? { leave: l } : {};
}

function pendingOf(db: ContentDb, s: PlantState): { pending: PendingDev[]; held: HeldRow[] } {
  const pending: PendingDev[] = Object.values(s.deviations)
    .filter(d => d.status === 'open')
    .sort((a, b) => a.opened - b.opened || num(a.id) - num(b.id))
    .map(d => {
      const b = d.batch ? s.batches[d.batch] : undefined;
      const inv = d.inv ?? (b ? Object.values(s.investigations).find(i => i.batch === b.id && i.status === 'open')?.id : undefined);
      return {
        dev: num(d.id),
        kind: d.kind,
        ...(b ? { batch: batchNo(b.code), bn: num(b.id) } : {}),
        opened: d.opened,
        due: dueOf(db, s, d),
        ...(d.assess?.task !== undefined ? { assessing: true as const } : {}),
        ...(inv ? { inv } : {}),
        cls: d.cls,
        ...(d.late ? { late: true as const } : {}),
      };
    });
  const held: HeldRow[] = Object.values(s.batches)
    .filter(b => b.held && b.status === 'fg' && b.pack?.fg)
    .sort((a, b) => num(a.id) - num(b.id))
    .map(b => {
      const first = unitsOfLot(s, b.pack!.fg!).sort((x, y) => num(x.id) - num(y.id))[0];
      return {
        code: batchNo(b.code),
        bn: num(b.id),
        sku: b.pack!.sku,
        ...(first ? { unit: num(first.id) } : {}),
        open: openDevs(s, b).map(d => num(d.id)),
        reject: devsOf(s, b)
          .filter(d => d.assess?.verdict === 'reject')
          .map(d => num(d.id)),
      };
    });
  return { pending, held };
}

// ---------------------------------------------------------------- ваше место (3е)

/**
 * Итог места за время на нём (геймдизайн, §29.2): с какого мгновения игрок держит место и мерило места — показатели окна
 * «Показатели» (Б5ж) теми же функциями движка за время на месте; к ним — записи, из которых число.
 */
export type SeatSum =
  | {
      seat: 'production';
      from: number;
      /** сменные задания, закрытые за время на месте: план и выпуск, пачки; выполнение заданий и ритмичность */
      plan: number;
      fact: number;
      shifts: number;
      shift?: number;
      rhythm?: number;
      lines: { line: number; oee?: Oee }[];
      recleans: number;
      /** генеральные уборки и переналадки линий (Б2г) */
      switches: Switches;
    }
  | {
      seat: 'quality';
      from: number;
      /** отклонений открыто за время на месте и сколько из них ещё открыто */
      deviations: number;
      open: number;
      /** серий выпущено; из них без отклонений и их доля — «верно с первого раза»; медиана от конца упаковки до решения, с */
      released: number;
      first: number;
      rft?: number;
      release?: number;
    }
  | {
      seat: 'director';
      from: number;
      balance: number;
      /** денежный поток от текущих операций за время на месте */
      flow: number;
      /** заказы покупателей, закрытые за время на месте, из них отгруженные в срок и полностью, их доля */
      closed: number;
      onTime: number;
      otif?: number;
      rejected: number;
    }
  | { seat: 'supply' | 'commerce'; from: number };

/**
 * Итог каждого места, которое игрок держит сейчас, — за время на нём. Сутки линии, уборки и переналадки движок ведёт по
 * календарным суткам: сутки, в которые место взяли, — целиком, как у показателей месяца. Остальное — с мгновения, когда
 * взяли.
 */
export function seatSums(db: ContentDb, s: PlantState): SeatSum[] {
  return (s.seats ?? []).filter(x => x.to === undefined).map(x => seatSum(db, s, x.seat, x.from));
}

const inP = (t: number | undefined, p: KpiPeriod): t is number => t !== undefined && t >= p.from && t < p.to;

function seatSum(db: ContentDb, s: PlantState, seat: SeatId, from: number): SeatSum {
  const p = sincePeriod(s, from);
  switch (seat) {
    case 'production': {
      const v = kpiPick(db, s, p, ['shift', 'rhythm']);
      const days = kpiCtx(db, s, p).days;
      const tasks = closedShifts(s, p.from, p.to).filter(t => t.plan > 0 && t.fact !== undefined);
      return {
        seat,
        from,
        plan: tasks.reduce((n, t) => n + t.plan, 0),
        fact: tasks.reduce((n, t) => n + (t.fact ?? 0), 0),
        shifts: tasks.length,
        ...(v.shift !== undefined ? { shift: v.shift } : {}),
        ...(v.rhythm !== undefined ? { rhythm: v.rhythm } : {}),
        lines: oeeOf(db, s, days).map((o, n) => ({ line: n, ...(o ? { oee: o } : {}) })),
        recleans: days.reduce((n, d) => n + d.recleans, 0),
        switches: switchesOf(days),
      };
    }
    case 'quality': {
      const v = kpiPick(db, s, p, ['rft', 'release']);
      const devs = Object.values(s.deviations).filter(d => inP(d.opened, p));
      const rel = Object.values(s.batches).filter(b => b.status === 'released' && inP(b.released, p));
      return {
        seat,
        from,
        deviations: devs.length,
        open: devs.filter(d => d.status === 'open').length,
        released: rel.length,
        first: rel.filter(b => cleanBatch(s, b)).length,
        ...(v.rft !== undefined ? { rft: v.rft } : {}),
        ...(v.release !== undefined ? { release: v.release } : {}),
      };
    }
    case 'director': {
      const v = kpiPick(db, s, p, ['flow', 'otifOrders']);
      const closed = Object.values(s.orders).filter(o => inP(closedAt(s, o), p));
      return {
        seat,
        from,
        balance: s.cash.balance,
        flow: v.flow ?? 0,
        closed: closed.length,
        onTime: closed.filter(o => o.status === 'shipped').length,
        ...(v.otifOrders !== undefined ? { otif: v.otifOrders } : {}),
        rejected: Object.values(s.batches).filter(b => inP(rejectedAt(s, b), p)).length,
      };
    }
    default:
      return { seat, from };
  }
}

// ---------------------------------------------------------------- касса

/** «Почему» проводки и счёта — по ссылке: заказ поставщику, запчасть, отгрузка, половина месяца, месяц, квартал, серия. */
export type CashWhy =
  | { k: 'po'; po: string; supplier: Id }
  | { k: 'spare'; order: string; spare: Id }
  | { k: 'shipment'; customer: Id }
  | { k: 'month'; y: number; m: number; half?: 1 | 2 }
  | { k: 'quarter'; y: number; q: number }
  | { k: 'batch'; code: string }
  /** работа подрядчика (Б3в): актив — род, класс и инвентарный номер */
  | { k: 'asset'; family: AssetFamily; type: Id; inv: number }
  /** аудит изготовителя (Б3г): пара; расчёт по договору — номер и поставщик */
  | { k: 'audit'; supplier: Id; maker: Id }
  | { k: 'contract'; contract: string; supplier: Id }
  /** найм (Б4в): объявление, медосмотр, кадровое агентство или переезд (Б5в); расчёт при увольнении — роль и номер */
  | { k: 'hiring'; what: 'ad' | 'med' | 'agency' | 'move' }
  | { k: 'leave'; role: Id; tab: number }
  /** отпускные (Б4г): роль и табельный номер, дни части с и по */
  | { k: 'vacation'; role: Id; tab: number; from: number; to: number };

export interface CashRow {
  t: number;
  item: CashItem;
  sum: number;
  why?: CashWhy;
  /** у зарплаты (Б4а): оклады, ночные, сверхурочные и работа в выходной */
  parts?: WageParts;
}

export interface CashView {
  view: 'cash';
  balance: number;
  /** предел кредитной линии, копейки */
  limit: number;
  /** за 24 часа */
  day: number;
  /** касса за пределом кредитной линии с этого мгновения; не за пределом — нет */
  below?: number;
  /** счета по сроку: остаток после каждого */
  dues: (CashRow & { after: number })[];
  total: number;
  page: number;
  pages: number;
  /** самая низкая точка календаря, если она ниже нынешнего остатка */
  low?: { t: number; balance: number };
  /** проводки за 24 часа */
  entries: CashRow[];
}

/** Строк календаря на странице. */
export const CASH_PAGE = 50;

function whyOf(s: PlantState, item: CashItem, ref: string | undefined): CashWhy | undefined {
  if (!ref) return undefined;
  if (s.pos[ref]) return { k: 'po', po: ref, supplier: s.pos[ref].supplier };
  if (s.spareOrders[ref]) return { k: 'spare', order: ref, spare: s.spareOrders[ref].spare };
  if (s.shipments[ref]) return { k: 'shipment', customer: s.shipments[ref].customer };
  if (item === 'codes' && s.batches[ref]) return { k: 'batch', code: batchNo(s.batches[ref].code) };
  if (item === 'calqual' && s.assets[ref]) return { k: 'asset', family: s.assets[ref].family, type: s.assets[ref].type, inv: s.assets[ref].inv };
  if (item === 'audit' && s.pairs[ref]) return { k: 'audit', supplier: s.pairs[ref].supplier, maker: s.pairs[ref].maker };
  if (item === 'contract' && s.contracts[ref]) return { k: 'contract', contract: ref, supplier: s.contracts[ref].party };
  // найм и увольнение (Б4в): объявление, медосмотр, агентство, переезд (Б5в); расчёт при увольнении — роль и номер
  const h = /^(ad|med|agency|move)-/.exec(ref);
  if (item === 'hiring' && h) return { k: 'hiring', what: h[1] as 'ad' | 'med' | 'agency' | 'move' };
  const gone = /^leave-(E\d+)$/.exec(ref);
  const who = gone ? (s.hiring.former[gone[1]] ?? s.people[gone[1]]) : undefined;
  if (item === 'settle' && who) return { k: 'leave', role: who.role, tab: who.tab };
  const vac = /^vac-(A\d+)$/.exec(ref);
  if (item === 'vacation' && vac) {
    for (const p of [...Object.values(s.people), ...Object.values(s.hiring.former)]) {
      const a = p.away?.find(x => x.id === vac[1]);
      if (a) return { k: 'vacation', role: p.role, tab: p.tab, from: a.from, to: a.to };
    }
  }
  const q = /^(\d+)-q(\d)$/.exec(ref);
  if (q) return { k: 'quarter', y: Number(q[1]), q: Number(q[2]) };
  const m = /^(\d+)-(\d+)([ab]?)$/.exec(ref);
  if (m) return { k: 'month', y: Number(m[1]), m: Number(m[2]), ...(m[3] ? { half: m[3] === 'a' ? 1 : 2 } : {}) };
  return undefined;
}

const row = (s: PlantState, t: number, item: CashItem, sum: number, ref?: string): CashRow => {
  const why = whyOf(s, item, ref);
  const parts = (item === 'wages' || item === 'settle' || item === 'vacation') && ref ? s.cash.wages[ref] : undefined;
  return { t, item, sum, ...(why ? { why } : {}), ...(parts ? { parts: { ...parts } } : {}) };
};

export function cashView(db: ContentDb, s: PlantState, q: CashQuery): CashView {
  const limit = db.scenarios[s.scenario].credit.limit;
  const c = s.cash;
  // когда касса в последний раз ушла за предел — по проводкам с начала партии
  let bal = c.start;
  let below: number | undefined;
  for (const e of c.ledger) {
    const was = bal;
    bal += e.sum;
    if (was >= -limit && bal < -limit) below = e.t;
    if (bal >= -limit) below = undefined;
  }
  const sorted = [...c.dues].sort((a, b) => a.due - b.due || num(a.id) - num(b.id));
  let after = c.balance;
  let low: CashView['low'];
  const all = sorted.map(d => {
    after += d.sum;
    if (after < (low?.balance ?? c.balance)) low = { t: d.due, balance: after };
    return { ...row(s, d.due, d.item, d.sum, d.ref), after };
  });
  const pages = Math.max(1, Math.ceil(all.length / CASH_PAGE));
  const page = Math.min(Math.max(0, q.page), pages - 1);
  return {
    view: 'cash',
    balance: c.balance,
    limit,
    day: dayChange(s, s.t),
    ...(c.balance < -limit && below !== undefined ? { below } : {}),
    dues: all.slice(page * CASH_PAGE, (page + 1) * CASH_PAGE),
    total: all.length,
    page,
    pages,
    ...(low ? { low } : {}),
    entries: c.ledger.filter(e => e.t > s.t - DAY && e.t <= s.t).map(e => row(s, e.t, e.item, e.sum, e.ref)),
  };
}

export interface TopView {
  view: 'top';
  balance: number;
  day: number;
  /** места игрока сейчас (3е); ещё не выбирал — нет; какие места даёт сценарий */
  seats?: SeatId[];
  offered: SeatId[];
  /** расследований идёт (часть 4) */
  inv: number;
  queue: number;
  /** режимы отделов (Б5б): выбор игрока, который завод помнит, — экран «Кем вы будете» показывает его у мест */
  modes: Partial<Record<Head, DeptMode>>;
  /**
   * служебные записки (Б5д): когда ответит руководитель отдела, чей пост не у игрока, на записку, отправленную сейчас;
   * не ответит за срок окна — нет; директор и места не выбраны — пусто
   */
  memo: Partial<Record<Head, number>>;
}

/** Руководители, которым пишут записки (Б5д). */
const MEMO_HEADS: readonly Head[] = ['plan', 'mes', 'maint', 'qa', 'qc', 'tech', 'supply', 'wms'];

export function topView(db: ContentDb, s: PlantState): TopView {
  const held = s.seats?.filter(x => x.to === undefined).map(x => x.seat);
  const inv = Object.values(s.investigations).filter(i => i.status === 'open').length;
  const memo: Partial<Record<Head, number>> = {};
  if (held && !held.includes('director'))
    for (const h of MEMO_HEADS) {
      if (held.includes(HEAD_SEAT[h])) continue;
      const at = memoAt(db, s, h);
      if (at !== undefined) memo[h] = at;
    }
  return { view: 'top', balance: s.cash.balance, day: dayChange(s, s.t), ...(held ? { seats: held } : {}), offered: db.scenarios[s.scenario].seats, inv, queue: labOrder(db, s).size, modes: { ...s.heads.mode }, memo };
}
