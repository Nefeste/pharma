// Потери и ритм (docs/specs/2026-10-engine.md, 1ж; геймдизайн, §9.6): счётчики потерь за сутки по видам и участкам,
// время серии по состояниям («чего ждёт серия»), сменное задание линии и коэффициент ритмичности. Причину ожидания
// задачи называет раздатчик (tasks.ts), путь и время — он же; здесь — куда их записать. Модуль не зовёт других модулей
// движка, кроме вопросов о пригодности активов (Б3в): его зовут они.
import type { ContentDb, Dept, Id } from '../content/types';
import { lineUnfit, stageUnfit } from './assets';
import { stageRoom } from './route';
import { DAY, HOUR, momentOf } from './core/calendar';
import { P_ONE } from './core/rng';
import { machineSpeed } from './modes';
import { roomAt } from './places';
import { planOf } from './plant';
import type { PlantPlan } from './plant';
import type { Batch, BatchPhase, DayLoss, Line, LineDay, LossKind, MachineTimes, PackJob, PlantState, Room, RoomPhase, RoomTimes, ShiftTask, SpotLoss, Task, TaskKind, WaitCause } from './types';
import { scheduleOn, spanOn } from './shifts';

/** Участок задачи — отдел, чья это работа; отгрузку делает склад. */
export const AREA: Record<TaskKind, Dept> = {
  unload: 'wms',
  receive: 'wms',
  putaway: 'wms',
  move: 'wms',
  pick: 'wms',
  transfer: 'wms',
  return: 'wms',
  ship: 'wms',
  casePick: 'wms',
  load: 'wms',
  toSampling: 'qc',
  sample: 'qc',
  fromSampling: 'qc',
  handover: 'qc',
  prep: 'qc',
  review: 'qc',
  decide: 'qc',
  stage: 'mes',
  clean: 'mes',
  roomClean: 'mes',
  crew: 'line',
  changeover: 'line',
  clearance: 'line',
  clearCheck: 'line',
  feed: 'line',
  fgCheck: 'qa',
  qpDecide: 'qa',
  repair: 'maint',
  truckCheck: 'wms',
  invStep: 'qa',
  invFix: 'maint',
  // обучение (Б3б) ведёт ООК; путь к посту, где учатся, — на участок того, кто учится (`moved`)
  train: 'qa',
  trainCheck: 'qa',
  // приёмка работы подрядчика (Б3в) — ООК или ОКК; путь к активу — на участок того, кто принимает (`moved`)
  accept: 'qa',
  qualify: 'qa',
  carry: 'mes',
  // проект «Новый продукт» (Б7д): работы ОКК и ООК — у качества
  project: 'qa',
  mount: 'maint',
  vendorReview: 'qa',
  devAssess: 'qa',
  // вывоз отклонённого (Б1з): вынос балка и погрузка — склад, подпись передачи — ОКК
  bulkOut: 'wms',
  wasteLoad: 'wms',
  wasteSign: 'qc',
};

/** Ожидание обучения в задержки не идёт: его ставят заранее, за срок предупреждения, и оно ждёт свободного часа. */
export const PLANNED: ReadonlySet<TaskKind> = new Set(['train', 'trainCheck']);

export function newLoss(day: number): DayLoss {
  return {
    day,
    wait: {},
    move: {},
    walk: {},
    defects: { blisters: 0, cartons: 0, deviations: 0, lots: 0, batches: 0 },
    recleans: 0,
    cleans: { major: 0, majorSec: 0, minor: 0, minorSec: 0 },
    changes: { n: 0, sec: 0 },
    lines: {},
    rooms: {},
    waits: {},
    spots: {},
  };
}

/** Время машины по состояниям — пустое: у задания и у суток линии. */
export const NO_TIMES: MachineTimes = { run: 0, slow: 0, micro: 0, fail: 0, wait: 0, setup: 0, off: 0, out: 0, slowOut: 0 };

/** Сутки линии (3в) в сутках мгновения `t`: время машин, выпуск по номиналу, годные. Первая запись за сутки — с нуля. */
export function lineDay(s: PlantState, line: string, machines: number, t: number): LineDay {
  const d = dayOf(s, momentOf(s.start, t).day);
  d.lines[line] ??= { times: Array.from({ length: machines }, () => ({ ...NO_TIMES })), ideal: Array(machines).fill(0), run: Array(machines).fill(0), good: 0 };
  return d.lines[line];
}

/** Сутки потерь с номером `day`: нынешние — последние; новые сутки — в конец. */
function dayOf(s: PlantState, day: number): DayLoss {
  const last = s.losses[s.losses.length - 1];
  if (last && last.day === day) return last;
  if (!last || last.day < day) {
    const d = newLoss(day);
    s.losses.push(d);
    return d;
  }
  for (let i = s.losses.length - 1; i >= 0; i--) if (s.losses[i].day === day) return s.losses[i];
  return last;
}

const today = (s: PlantState) => dayOf(s, momentOf(s.start, s.t).day);

/** Задача не досталась никому: причина та же — ждёт дальше; другая — прошлый отрезок записан на прошлую причину. */
export function waitNote(db: ContentDb, s: PlantState, t: Task, why: WaitCause) {
  if (t.why === why) return;
  waitEnd(db, s, t);
  t.why = why;
  t.since = s.t;
}

/**
 * Ожидание задачи кончилось — назначена или снята: отрезок — на её участок и причину, в нынешние сутки; с Б1л — и у её
 * места, с её вещью.
 */
export function waitEnd(db: ContentDb, s: PlantState, t: Task) {
  if (!t.why) return;
  addWait(db, s, today(s), t, t.why, s.t - t.since!);
  delete t.why;
  delete t.since;
}

function addWait(db: ContentDb, s: PlantState, d: DayLoss, t: Task, why: WaitCause, sec: number) {
  if (sec <= 0 || PLANNED.has(t.kind)) return;
  // Для разбора оставляем один наблюдаемый отрезок, без суммы одновременных ожиданий.
  const review = s.planning?.executions?.[0];
  if (t.batch && review && !review.closed &&
      (t.kind === 'stage' || t.kind === 'carry' || t.kind === 'pick' || t.kind === 'transfer') &&
      ['waiting', 'reserved', 'kitting', 'process'].includes(s.batches[t.batch]?.status)) {
    const job = review.jobs.find(j => j.batch === t.batch);
    const from = Math.max(review.plan.at, s.t - sec);
    if (job && s.t > from && (!job.wait || s.t - from > job.wait.to - job.wait.from))
      job.wait = { why, from, to: s.t };
  }
  const w = (d.wait[AREA[t.kind]] ??= {});
  w[why] = (w[why] ?? 0) + sec;
  const x = spotOf(d, taskSpot(db, s, t));
  const c = ((x.wait ??= {})[AREA[t.kind]] ??= {});
  c[why] = (c[why] ?? 0) + sec;
  thingAdd(x, why === 'shift' ? 'shift' : 'wait', taskThing(s, t), sec);
}

// ---------------------------------------------------------------- потери у мест (Б1л)

/** Двор: место того, что не в помещении. */
export const YARD = 'yard';

/** Сколько суток у мест хранятся вещи; у прошлых суток — сколько вещей у вида (Б1л). */
export const THINGS_DAYS = 8;
export const THINGS_TOP = 5;

/** Потери места в сутках `d`: запись — с первой потери. */
function spotOf(d: DayLoss, spot: string): SpotLoss {
  return (d.spots[spot] ??= {});
}

function thingAdd(x: SpotLoss, kind: LossKind, thing: string | undefined, sec: number) {
  if (!thing || sec <= 0) return;
  const m = ((x.things ??= {})[kind] ??= {});
  m[thing] = (m[thing] ?? 0) + sec;
}

/** Секунды вида `kind` у места `spot` в нынешних сутках — и у вещи `thing`, если она есть (Б1л). */
export function lossAt(s: PlantState, spot: string, kind: Exclude<LossKind, 'wait' | 'shift'>, sec: number, thing?: string) {
  if (sec <= 0) return;
  const x = spotOf(today(s), spot);
  x[kind] = (x[kind] ?? 0) + sec;
  thingAdd(x, kind, thing, sec);
}

/**
 * Место задачи (Б1л): линия задачи; помещение задачи; зона или стеллаж места паллеты; рампа фуры; помещение точки, где
 * работа; иначе — двор.
 */
export function taskSpot(db: ContentDb, s: PlantState, t: Task): string {
  if (t.line) return `line:${t.line}`;
  if (t.room) return t.room;
  const plan = planOf(db, s.plan);
  const f = t.from;
  if (f.kind === 'slot') {
    const sl = plan.slot[f.id];
    return sl ? `zone:${sl.group}` : YARD;
  }
  if (f.kind === 'truck') {
    const tr = s.trucks[f.id];
    return tr ? `dock:${tr.dock}` : YARD;
  }
  return roomAt(plan.plant, f.x, f.z) ?? YARD;
}

/** Партия паллеты: у паллеты с тарой одной партии — она. */
function lotOfUnit(s: PlantState, unit: string): string | undefined {
  const u = s.units[unit];
  if (!u || u.items.length === 0) return undefined;
  const lot = s.containers[u.items[0]]?.lot;
  return lot && u.items.every(c => s.containers[c]?.lot === lot) ? lot : undefined;
}

/**
 * Вещь задачи (Б1л): серия; заказ покупателя; партия; партия паллеты или паллета; заказ поставщику фуры, вывоз
 * подрядчика; помещение; кого учат; машина узла.
 */
export function taskThing(s: PlantState, t: Task): string | undefined {
  if (t.batch) return `b:${t.batch}`;
  if (t.order) return `o:${t.order}`;
  if (t.lot) return `l:${t.lot}`;
  if (t.unit) {
    const lot = lotOfUnit(s, t.unit);
    return lot ? `l:${lot}` : `u:${t.unit}`;
  }
  const tr = t.truck ? s.trucks[t.truck] : t.from.kind === 'truck' ? s.trucks[t.from.id] : undefined;
  if (tr?.po) return `po:${tr.po}`;
  if (tr?.waste) return `w:${tr.waste}`;
  if (t.room) return `r:${t.room}`;
  if (t.trainee) return `p:${t.trainee}`;
  if (t.part) return `m:${s.parts[t.part]?.machine ?? t.part}`;
  return undefined;
}

/** Вещь перевозки (Б1л): партия паллеты, паллета, иначе — вещь задачи. */
export function moveThing(s: PlantState, t: Task): string | undefined {
  if (t.unit) {
    const lot = lotOfUnit(s, t.unit);
    return lot ? `l:${lot}` : `u:${t.unit}`;
  }
  return taskThing(s, t);
}

/**
 * Серию отклонили (Б1л): её работа ушла в брак — часы стадий по записям у их помещений, упаковка — у линии, в сутки
 * решения; вещь — серия.
 */
export function batchLost(s: PlantState, b: Batch) {
  for (const r of b.records) lossAt(s, r.room, 'defect', r.end - r.start, `b:${b.id}`);
  const job = b.pack;
  if (job?.start !== undefined && job.end !== undefined) lossAt(s, `line:${job.line}`, 'defect', job.end - job.start, `b:${b.id}`);
}

/**
 * В полночь (Б1л): у ушедших суток у каждого вида места — до пяти вещей с наибольшими секундами, при равных — по имени;
 * у суток старше восьми вещей нет.
 */
function trimThings(s: PlantState, gone: DayLoss, day: number) {
  for (const x of Object.values(gone.spots)) {
    if (!x.things) continue;
    for (const k of Object.keys(x.things) as LossKind[]) {
      const top = Object.entries(x.things[k]!)
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        .slice(0, THINGS_TOP);
      x.things[k] = Object.fromEntries(top);
    }
  }
  for (const d of s.losses) {
    if (d.day > day - THINGS_DAYS) break;
    for (const x of Object.values(d.spots ?? {})) delete x.things;
  }
}

/**
 * Путь задачи, когда её назначили: пешком без груза — перемещения; техника с грузом и порожняком и груз на руках —
 * транспортировка. См и с — на участок `a`, по умолчанию — участок вида задачи.
 */
export function moved(s: PlantState, kind: TaskKind, walk: number, walkSec: number, empty: number, loaded: number, driveSec: number, a: Dept = AREA[kind]) {
  const d = today(s);
  if (walk > 0 || walkSec > 0) {
    const w = (d.walk[a] ??= { cm: 0, sec: 0 });
    w.cm += walk;
    w.sec += walkSec;
  }
  if (empty > 0 || loaded > 0 || driveSec > 0) {
    const m = (d.move[a] ??= { loaded: 0, empty: 0, sec: 0 });
    m.empty += empty;
    m.loaded += loaded;
    m.sec += driveSec;
  }
}

/** Пеший переход без задачи — на пост или к выходу (3а): на отдел роли человека, см и с. */
export function walked(s: PlantState, dept: Dept, cm: number, sec: number) {
  if (cm <= 0 && sec <= 0) return;
  const w = (today(s).walk[dept] ??= { cm: 0, sec: 0 });
  w.cm += cm;
  w.sec += sec;
}

/**
 * Фура ждала рампы во дворе (3а): от прихода до того, как встала к рампе, — ожидание склада с причиной «рампа занята»;
 * с Б1л — и у рампы, которую она ждала: вещь — заказ поставщику, вывоз или заказ покупателя.
 */
export function dockWait(s: PlantState, sec: number, dock: string, thing?: string) {
  if (sec <= 0) return;
  const d = today(s);
  const w = (d.wait.wms ??= {});
  w.dock = (w.dock ?? 0) + sec;
  const x = spotOf(d, `dock:${dock}`);
  const c = ((x.wait ??= {}).wms ??= {});
  c.dock = (c.dock ?? 0) + sec;
  thingAdd(x, 'wait', thing, sec);
}

/** Дефекты за сутки: брак камер, отклонения, отклонённые партии и серии. */
export function defect(s: PlantState, kind: keyof DayLoss['defects'], n = 1) {
  if (n > 0) today(s).defects[kind] += n;
}

/** Лишняя обработка: уборка после просроченной чистоты. */
export function recleaned(s: PlantState) {
  today(s).recleans++;
}

/** Уборка помещения кончилась (Б2г): генеральная или малая и её работа, с, — в нынешние сутки. */
export function cleaned(s: PlantState, major: boolean, sec: number) {
  const c = today(s).cleans;
  if (major) {
    c.major++;
    c.majorSec += sec;
  } else {
    c.minor++;
    c.minorSec += sec;
  }
}

/** Переналадка линии на формат другой позиции кончилась (Б2г): её работа, с, — в нынешние сутки. */
export function changedOver(s: PlantState, sec: number) {
  const c = today(s).changes;
  c.n++;
  c.sec += sec;
}

/** Генеральные уборки и переналадки: сколько и их работа, с. */
export interface Switches {
  major: number;
  majorSec: number;
  changes: number;
  changeSec: number;
}

/** Генеральные уборки и переналадки суток — суммой: для прогона плана и итога поста производства (Б2г). */
export function switchesOf(days: DayLoss[]): Switches {
  const x: Switches = { major: 0, majorSec: 0, changes: 0, changeSec: 0 };
  for (const d of days) {
    x.major += d.cleans.major;
    x.majorSec += d.cleans.majorSec;
    x.changes += d.changes.n;
    x.changeSec += d.changes.sec;
  }
  return x;
}

/**
 * Каждый час: в полночь ожидание открытых задач закрывается в ушедшие сутки и начинается в новых; отрезки помещений
 * учёта закрываются — так ни один не идёт через полночь (Б1и); у линий — выпуск часа у открытых сменных заданий, конец и
 * начало смен упаковщиков: выпуск смены и новое сменное задание. Звать после линий (их выпуск посчитан до часа).
 */
export function leanHour(db: ContentDb, s: PlantState) {
  const now = momentOf(s.start, s.t);
  if (now.sec === 0) {
    const gone = dayOf(s, now.day - 1);
    for (const id of s.open) {
      const t = s.tasks[id];
      if (!t.why) continue;
      addWait(db, s, gone, t, t.why, s.t - t.since!);
      t.since = s.t;
    }
    trimThings(s, gone, now.day);
    dayOf(s, now.day);
  }
  for (const id of roomsOf(planOf(db, s.plan)).rooms) roomSpan(s, s.rooms[id]);
  // отрезки серий у мест (Б1к) — тоже каждый час: через полночь их нет
  for (const b of Object.values(s.batches)) if (b.place) placeSpan(s, b);
  // годные пачки часа — у каждого открытого задания с часами (доска «План — факт», Б1и): до конца смены, чтобы их сумма
  // была выпуском смены
  // смена короче суток: задания старше двух суток закрыты
  for (let i = s.shiftTasks.length - 1; i >= 0 && s.t - s.shiftTasks[i].from < 2 * DAY; i--) {
    const t = s.shiftTasks[i];
    if (t.to !== undefined || !t.hours) continue;
    const line = s.lines[t.line];
    t.hours.push(line.packs + line.made - t.start - t.hours.reduce((n, x) => n + x, 0));
  }
  // смены людей у машин линии — их смены по графикам (Б4б): у пятидневки — по производственному календарю, в праздник её
  // нет, накануне праздника она короче (Б4а); у сменного по циклу — по рисунку, ночная через полночь
  for (const line of Object.values(s.lines)) {
    for (const [id, x] of shiftsOf(db, s, line, now.day)) {
      if (x.end) closeShift(s, line, id);
      if (x.len !== undefined) openShift(db, s, line, id, x.len, x.ends!);
    }
  }
}

/**
 * Графики людей, которые стоят у машин линии, по порядку штата: у какого смена кончается в это мгновение (`end`) и у
 * какого начинается — с её длиной для задания (`len`): у пятидневки — по графику, у сменного по циклу — по рисунку; и
 * когда она кончится (`ends`).
 */
function shiftsOf(db: ContentDb, s: PlantState, line: Line, day: number): Map<Id, { end: boolean; len?: number; ends?: number }> {
  const roles = new Set(line.machines.map(mc => db.machines[mc.type].crew.role));
  const out = new Map<Id, { end: boolean; len?: number; ends?: number }>();
  for (const p of Object.values(s.people)) {
    if (!roles.has(p.role)) continue;
    for (const z of [day - 1, day]) {
      const span = spanOn(db, s, p, z);
      if (!span || (span[0] !== s.t && span[1] !== s.t)) continue;
      const id = scheduleOn(p, z);
      const sh = db.shifts[id];
      const x = out.get(id) ?? { end: false };
      if (span[1] === s.t) x.end = true;
      if (span[0] === s.t) {
        x.len = sh.cycle ? span[1] - span[0] : (sh.to - sh.from) * HOUR;
        x.ends = span[1];
      }
      out.set(id, x);
    }
  }
  return out;
}

/**
 * Пачек в минуту на ходу у узкого места линии для задания, ×10 000: у каждой машины — её ход, у блистерной — по уставке
 * скорости задания (Б1ж), в пачках; узкое место — меньшая. Тем же счётом — сменное задание мастера и строки упаковки в
 * задании на сутки (Б6б).
 */
export function packRate(db: ContentDb, s: PlantState, line: Line, job: Pick<PackJob, 'sku' | 'speed'>): number {
  const sku = db.skus[job.sku];
  return Math.min(...line.machines.map(mc => Math.floor((machineSpeed(db, s, mc.type, job) * P_ONE) / (db.machines[mc.type].item === 'blister' ? sku.blisters : 1))));
}

/** Задания на упаковку линии с материалами в резерве — по порядку: что мастер может дать смене. */
const queueOf = (s: PlantState, line: Line) =>
  Object.values(s.batches).filter(b => b.status === 'packing' && b.pack!.line === line.id && b.pack!.expect !== undefined && b.pack!.state !== 'waiting');

/**
 * Сменное задание: меньшее из «осталось годных пачек в заданиях на упаковку линии с материалами в резерве» и «скорость
 * узкого места × время смены × норма мастера»; скорость — у первого задания. Заданий нет — задание смены 0.
 */
function openShift(db: ContentDb, s: PlantState, line: Line, shift: Id, len: number, ends: number) {
  const jobs = queueOf(s, line).map(b => b.pack!);
  let plan = 0;
  if (jobs.length > 0) {
    const rate = packRate(db, s, line, jobs[0]);
    const cap = Math.floor(((len / 60) * rate * db.scenarios[s.scenario].norm) / (P_ONE * P_ONE));
    const left = jobs.reduce((n, j) => n + j.expect! - (j.state === 'running' ? line.made : 0), 0);
    plan = Math.max(0, Math.min(left, cap));
  }
  s.shiftTasks.push({ line: line.id, shift, from: s.t, plan, start: line.packs + line.made, ends, hours: [], crew: { here: 0, need: 0 } });
}

function closeShift(s: PlantState, line: Line, shift: Id) {
  for (let i = s.shiftTasks.length - 1; i >= 0; i--) {
    const t = s.shiftTasks[i];
    if (t.line !== line.id || t.shift !== shift || t.to !== undefined) continue;
    t.to = s.t;
    t.fact = line.packs + line.made - t.start;
    return;
  }
}

/**
 * Коэффициент ритмичности смен (`bse-rhythm`, `savitskaya`), доли 1/10 000: выпуск каждой смены, но не больше её
 * задания, против суммы заданий. Смены без задания и незакрытые — не в счёт; считать нечего — `undefined`. Тем же счётом —
 * часы смены на доске «План — факт» (Б1и).
 */
export function rhythm(tasks: readonly Pick<ShiftTask, 'plan' | 'fact'>[]): number | undefined {
  let plan = 0;
  let got = 0;
  for (const t of tasks) {
    if (t.plan <= 0 || t.fact === undefined) continue;
    plan += t.plan;
    got += Math.min(t.fact, t.plan);
  }
  return plan > 0 ? Math.floor((got * P_ONE) / plan) : undefined;
}

/** OEE и его множители, доли 1/10 000. */
export interface Oee {
  a: number;
  p: number;
  q: number;
  oee: number;
}

/**
 * OEE машины (`10-domain.md`, §6: доступность × производительность × качество) по выпуску по номиналу за загрузку и за
 * работу, её проходу и годным линии — в одних единицах. Доступность — работа против загрузки, производительность — проход
 * против выпуска за работу, качество — годные против прохода. Множители — по выпуску, а не по секундам, поэтому их
 * произведение — OEE и тогда, когда за сутки позиция с другим номиналом сменила прежнюю. Загрузки не было — `undefined`.
 */
export function oee(m: { ideal: number; run: number; out: number }, good: number): Oee | undefined {
  if (m.ideal <= 0) return undefined;
  const share = (x: number, of: number) => (of > 0 ? Math.floor((x * P_ONE) / of) : 0);
  return { a: share(m.run, m.ideal), p: share(m.out, m.run), q: share(good, m.out), oee: share(good, m.ideal) };
}

/** Сменные задания, начатые в сутки `day`. */
export const shiftsOfDay = (s: PlantState, day: number) => s.shiftTasks.filter(t => momentOf(s.start, t.from).day === day);

/**
 * Состояние серии сейчас (геймдизайн, §5.4): что она делает или чего ждёт. Выпущена или отклонена — `undefined`, время
 * больше не идёт.
 */
export function phaseOf(db: ContentDb, s: PlantState, b: Batch): BatchPhase | undefined {
  switch (b.status) {
    case 'waiting':
      return s.t < b.notBefore ? 'plan' : 'materials';
    case 'reserved':
      return s.t < b.notBefore ? 'plan' : 'kitting';
    case 'kitting':
      return 'kitting';
    case 'process': {
      const task = Object.values(s.tasks).find(t => (t.kind === 'stage' || t.kind === 'carry') && t.batch === b.id);
      if (task) return task.state === 'busy' ? 'work' : 'people';
      if (b.run?.rest !== undefined) return 'repair';
      const st = db.recipes[b.recipe].stages[b.stage];
      // помещение стадии — по маршруту (Б7г); выбора ждёт игрок — серия ждёт помещение
      const roomId = st ? (b.room ?? stageRoom(db, s, b, b.stage)) : b.room;
      if (!st || !roomId) return 'room';
      const room = s.rooms[roomId];
      if (room.batch && room.batch !== b.id) return 'room';
      const eqs = Object.values(s.equipment).filter(e => e.room === roomId && st.equipment.includes(e.type));
      if (eqs.some(e => e.batch && e.batch !== b.id)) return 'equipment';
      if (eqs.some(e => Object.values(s.parts).some(p => p.machine === e.id && (p.state === 'failed' || p.task !== undefined)))) return 'repair';
      if (stageUnfit(db, s, st, roomId)) return 'asset';
      return 'cleaning';
    }
    case 'bulk':
      return 'lab';
    case 'packing': {
      const job = b.pack!;
      if (job.state === 'running') return 'packing';
      if (job.state === 'waiting') return 'materials';
      // комплект у линии, а машина линии не пригодна (Б3в) — упаковка ждёт её
      return job.state === 'ready' && lineUnfit(db, s, job.line) ? 'asset' : 'line';
    }
    case 'fg':
      return 'decision';
    default:
      return undefined;
  }
}

/**
 * После раздачи задач: у каждой серии, чьё состояние сменилось, прошлый отрезок — в его состояние; так же у помещений.
 * С Б1к — и у места: сменилось состояние или место — отрезок у прошлого места в сутки его начала.
 */
export function leanStep(db: ContentDb, s: PlantState) {
  for (const b of Object.values(s.batches)) {
    const ph = phaseOf(db, s, b);
    const at = ph ? placeOf(db, s, b, ph) : undefined;
    if (ph === b.phase && at === b.place) continue;
    placeSpan(s, b);
    if (ph !== b.phase) {
      if (b.phase && s.t > b.phaseAt) b.spent[b.phase] = (b.spent[b.phase] ?? 0) + s.t - b.phaseAt;
      if (ph) b.phase = ph;
      else delete b.phase;
      b.phaseAt = s.t;
    }
    if (at) {
      b.place = at;
      b.placeAt = s.t;
    } else {
      delete b.place;
      delete b.placeAt;
    }
  }
  roomsStep(db, s);
}

/** Места учёта, кроме помещений стадий и линий (Б1к): склад, лаборатория и помещение ООК — где пост уполномоченного лица. */
interface Spots {
  store: string;
  lab: string;
  qa: string;
}

const spotsCache = new WeakMap<PlantPlan, Spots>();

function spotsOf(plan: PlantPlan): Spots {
  const hit = spotsCache.get(plan);
  if (hit) return hit;
  const p = plan.plant;
  const qp = p.posts['role.qp'];
  const out: Spots = { store: plan.roomOf.warehouse, lab: plan.roomOf.lab, qa: (qp && roomAt(p, qp[0], qp[1])) ?? plan.roomOf.office };
  spotsCache.set(plan, out);
  return out;
}

/**
 * Место серии в состоянии `ph` (Б1к) — помещение: стадии идут и ждут в помещении стадии, упаковка — в помещении линии,
 * балк ждёт решения лаборатории — у лаборатории, ГП ждёт проверки и решения — у помещения ООК, до стадий — нет
 * материала или комплект едет — у склада. Своя дата «не раньше» — не ожидание: места нет.
 */
export function placeOf(db: ContentDb, s: PlantState, b: Batch, ph: BatchPhase): string | undefined {
  if (ph === 'plan' || ph === 'before') return undefined;
  const plan = planOf(db, s.plan);
  switch (b.status) {
    case 'process':
      return b.room ?? stageRoom(db, s, b, b.stage);
    case 'bulk':
      return spotsOf(plan).lab;
    case 'packing':
      return roomsOf(plan).lineRoom[b.pack!.line];
    case 'fg':
      return spotsOf(plan).qa;
    default:
      return spotsOf(plan).store;
  }
}

/** Отрезок серии у места (Б1к) от `placeAt` до сейчас — в сутки его начала, в её нынешнее состояние. */
function placeSpan(s: PlantState, b: Batch) {
  if (!b.place || !b.phase || b.placeAt === undefined) return;
  if (s.t > b.placeAt) {
    const x = (dayOf(s, momentOf(s.start, b.placeAt).day).waits[b.place] ??= {});
    x[b.phase] = (x[b.phase] ?? 0) + s.t - b.placeAt;
  }
  b.placeAt = s.t;
}

/** Помещения учёта (Б1и) — помещения производства и упаковки: где по плану стоит оборудование или линия; по порядку плана. */
export interface RoomsOf {
  rooms: string[];
  /** помещение линии */
  lineRoom: Record<string, string>;
}

const roomsCache = new WeakMap<PlantPlan, RoomsOf>();

export function roomsOf(plan: PlantPlan): RoomsOf {
  const hit = roomsCache.get(plan);
  if (hit) return hit;
  const p = plan.plant;
  const used = new Set([...p.equipment.map(e => e.room), ...p.lines.map(l => l.room)]);
  const out: RoomsOf = { rooms: p.rooms.filter(r => used.has(r.id)).map(r => r.id), lineRoom: Object.fromEntries(p.lines.map(l => [l.id, l.room])) };
  roomsCache.set(plan, out);
  return out;
}

/** Задачи уборки и наладки помещения: мойка оборудования, уборка помещения, переналадка, очистка линии и её проверка. */
function packingHere(s: PlantState, id: string) {
  const job = s.batches[id]?.pack;
  if (job?.state !== 'running') return false;
  const stop = s.lines[job.line]?.environment;
  return !stop || stop.restored !== undefined;
}

const PREP: ReadonlySet<TaskKind> = new Set(['clean', 'roomClean', 'changeover', 'clearance', 'clearCheck']);

/** Пустое время помещения за сутки. */
export const NO_ROOM: RoomTimes = { work: 0, clean: 0, held: 0, dirty: 0, free: 0 };

/**
 * Состояние помещений учёта сейчас (Б1и): работа — идёт задача стадии серии, которая держит помещение, или линия
 * упаковывает её задание; уборка и наладка — идёт задача уборки и наладки помещения или его линии; серия держит
 * помещение без работы — «серия ждёт»; иначе — грязно или свободно по статусу помещения. Сменилось — прошлый отрезок
 * в прошлое состояние.
 */
function roomsStep(db: ContentDb, s: PlantState) {
  const of = roomsOf(planOf(db, s.plan));
  const staged = new Set<string>();
  const prep = new Set<string>();
  for (const t of Object.values(s.tasks)) {
    if (t.state !== 'busy') continue;
    if (t.kind === 'stage') staged.add(t.batch!);
    else if (PREP.has(t.kind)) prep.add(t.room ?? of.lineRoom[t.line!]);
  }
  for (const id of of.rooms) {
    const room = s.rooms[id];
    const b = room.batch;
    const ph: RoomPhase = b && (staged.has(b) || packingHere(s, b)) ? 'work' : prep.has(id) ? 'clean' : b ? 'held' : room.status === 'dirty' ? 'dirty' : 'free';
    if (ph === room.phase) continue;
    roomSpan(s, room);
    room.phase = ph;
    // Отдельно от почасовых срезов потерь. Храним только реальные смены состояния.
    if (s.scenario !== 'scn.proto') {
      const sc = db.scenarios[s.scenario];
      if (s.t > sc.warm + sc.start.hour * HOUR) {
        const changes = room.changes ??= [];
        changes.push({ at: s.t, phase: ph, ...(b && { batch: b }) });
        if (changes.length > 12) changes.shift();
      }
    }
  }
}

/** Отрезок помещения от `phaseAt` до сейчас — в сутки его начала: каждый час отрезки закрываются, через полночь их нет. */
function roomSpan(s: PlantState, room: Room) {
  if (room.phase && room.phaseAt !== undefined && s.t > room.phaseAt) {
    const x = (dayOf(s, momentOf(s.start, room.phaseAt).day).rooms[room.id] ??= { ...NO_ROOM });
    x[room.phase] += s.t - room.phaseAt;
  }
  room.phaseAt = s.t;
}
