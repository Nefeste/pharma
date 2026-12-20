// Производство (docs/specs/2026-10-engine.md, 1в, 1г; геймдизайн, §5.3–5.5): задание на серию, резерв по FEFO, комплект к
// шлюзу, стадии по технологической карте — помещение, оборудование, люди; чистота и уборка; режимы; истинные показатели
// и причины; МОК; балк в карантине; задание на упаковку и комплект упаковочных материалов к линии (саму линию ведёт
// line.ts). Стадия с узлами под износом (1е) останавливается на отказе узла и продолжается после ремонта (maint.ts). Стадия
// начинается только на пригодном оборудовании и с пригодными приборами своих МОК (Б3в, assets.ts).
// Задачи раздаёт раздатчик (tasks.ts); здесь — когда их заводить и что они делают, когда кончаются.
import { checkKitLot } from './inspection-result';
import { habitParams } from './chronic';
import { ATTRS, type Attr, type CauseDriver, type ContentDb, type Id, type PartType, type Plant, type RecipeStage } from '../content/types';
import { stageUnfit, unfit } from './assets';
import { batchNo, issueNo } from './batchno';
import { addEnergy } from './cash';
import { schedule } from './core/agenda';
import { HOUR, MIN, momentOf } from './core/calendar';
import { P_ONE } from './core/rng';
import { openClass, reclass } from './devclass';
import { inForce } from './docs';
import { incidentParams, incidentScreen } from './investigation';
import { noteCmd } from './journal';
import { cleaned, defect, lossAt, recleaned } from './lean';
import { blocked, consume, failPart, partsOf, partType, untilFail, wearAt } from './maint';
import { stageSetpoints, unitsPerHour } from './modes';
import { type PlantPlan, planOf } from './plant';
import { stockDue } from './planner';
import { numOf, POL, policyOf } from './policies';
import { causeOn, measure, sided, within } from './quality';
import { normal, roll, spread } from './random';
import { containersByLot, createLot, free, knownAssay, nextId, putUnit, stockChanged } from './stock';
import { chooseRoom, transferTime, transferVia } from './route';
import { roomDown } from './site/down';
import { addTask, release } from './tasks';
import type { Batch, BatchFor, Command, Container, Deviation, EditPrice, Equipment, KitLine, Lot, Notice, OrderWhy, PackJob, Part, Place, PlantEvent, PlantState, Room, StageRecord, StageRun, Task, Unit } from './types';
import { PRIO, WMS } from './wms';

/** Роли производства. */
/** Кто что делает в производстве: стадии и мойку оборудования — аппаратчики, уборку помещений — уборщики (Б4в, #80). */
export const MES = { operators: ['role.operator'], cleaners: ['role.cleaner'] } as const;

/** Перекладка в шлюзе: с деревянной паллеты на пластиковую и обратно (спецификация 1в). */
export const TRANSFER_WORK = 10 * MIN;

/** Сроки чистоты (геймдизайн, §5.5): чистое ждёт не дольше 72 часов, грязное убирают в течение 24 — иначе генеральная уборка. */
export const CLEAN_HOLD = 72 * HOUR;
export const DIRTY_HOLD = 24 * HOUR;

/** Приоритеты: комплект к шлюзу — раньше размещения, серия ждёт его; стадия — раньше уборки. */
export const MES_PRIO = { pick: 45, transfer: 45, return: 35, stage: 30, clean: 28, roomClean: 28 } as const;

/** С какого часа «дня не раньше» задания на серию можно начинать: смена аппаратчиков (сценарий, график `shift.a`). */
export const BATCH_HOUR = 7 * HOUR;

const idNum = (id: string) => Number(id.slice(1));
const busyUnit = (s: PlantState, uid: string) => Object.values(s.tasks).some(t => t.unit === uid);
const roomPlace = (plan: PlantPlan, roomId: string): Place => ({ kind: 'point', x: plan.room[roomId].x, z: plan.room[roomId].z });

/**
 * Задание на серию: серия ждёт резерва и своей даты. Нет карты — отказ. Карта — редакция, действующая в день «не раньше»
 * (Б3а): задание держит её до конца — ни новая редакция, ни сдвиг срока её не меняют.
 */
export function placeOrder(db: ContentDb, s: PlantState, cmd: Extract<Command, { kind: 'order' }>, notices: Notice[], why?: OrderWhy, frozen?: EditPrice): Batch | undefined {
  if (!db.recipes[cmd.recipe]) {
    notices.push({ kind: 'refused', cmd: 'order', why: 'noRecipe', detail: cmd.recipe });
    return;
  }
  // под что и срок (Б6а): под заказ покупателя — его срок отгрузки; на запас позиции — когда запас кончится по спросу,
  // считают до нового задания
  let goal: BatchFor | undefined;
  let due: number | undefined;
  if (cmd.for !== undefined) {
    const o = s.orders[cmd.for];
    if (!o || o.status !== 'open' || (cmd.sku !== undefined && !o.lines.some(l => l.sku === cmd.sku))) {
      notices.push({ kind: 'refused', cmd: 'order', why: 'noOrder', detail: cmd.for });
      return;
    }
    goal = { kind: 'order', order: o.id };
    due = o.due;
  } else if (cmd.sku !== undefined) {
    goal = { kind: 'stock' };
    const window = numOf(db, s, POL.window);
    if (window !== undefined && db.skus[cmd.sku]) due = stockDue(db, s, cmd.sku, window);
  }
  const notBefore = Math.max(s.t, cmd.notBefore ?? s.t);
  // карта-проект (Б7д): на день «не раньше» ни одна редакция карты не в силе — серию не поставить
  const day = momentOf(s.start, notBefore).day;
  if (db.recipes[inForce(db, 'recipes', cmd.recipe, day)].doc.from > day) {
    notices.push({ kind: 'refused', cmd: 'order', why: 'draftRecipe', detail: cmd.recipe });
    return;
  }
  const b = newBatch(db, s, nextId(s, 'B'), cmd.recipe, notBefore, cmd.by ?? 'player', cmd.sku);
  if (goal) b.for = goal;
  if (due !== undefined) b.due = due;
  s.batches[b.id] = b;
  schedule(s.agenda, b.notBefore, { kind: 'batch', id: b.id });
  reserve(db, s, b);
  // журнал решений (Б5а): игрок или начальник отдела планирования — с причиной коллеги
  noteCmd(s, cmd, { kind: 'order', batch: b.id, recipe: b.recipe, ...(b.sku ? { sku: b.sku } : {}), notBefore: b.notBefore, ...(due !== undefined ? { due } : {}), ...(goal ? { for: goal } : {}), ...(why ? { why } : {}), ...(frozen ? { frozen } : {}) });
  return b;
}

/**
 * Команда `cancel` (Б6а): отменить задание на серию до комплектовки — пока оно ждёт своего дня или материала. Резерв —
 * обратно в свободный запас, ждущие задания пробуют резерв снова; запись журнала — с позицией, «не раньше», сроком и под
 * что. Отказы: задания нет; уже отменено; начато — досье выдано, серию не отменяют, остановить её можно только
 * отклонением (Б5е).
 */
export function cancelOrder(s: PlantState, cmd: Extract<Command, { kind: 'cancel' }>, notices: Notice[], frozen?: EditPrice) {
  const b = s.batches[cmd.batch];
  if (!b) return notices.push({ kind: 'refused', cmd: 'cancel', why: 'noBatch', detail: cmd.batch });
  if (b.status === 'cancelled') return notices.push({ kind: 'refused', cmd: 'cancel', why: 'cancelled', detail: cmd.batch });
  if (b.status !== 'waiting' && b.status !== 'reserved') return notices.push({ kind: 'refused', cmd: 'cancel', why: 'started', detail: cmd.batch });
  for (const k of b.kit) {
    const c = s.containers[k.container];
    if (!c) continue;
    c.reserved = (c.reserved ?? 0) - k.qty;
    if (c.reserved <= 0) delete c.reserved;
  }
  b.kit = [];
  delete b.short;
  delete b.tried;
  b.status = 'cancelled';
  b.cancelled = s.t;
  stockChanged(s);
  noteCmd(s, cmd, { kind: 'cancel', batch: b.id, ...(b.sku ? { sku: b.sku } : {}), notBefore: b.notBefore, ...(b.due !== undefined ? { due: b.due } : {}), ...(b.for ? { for: b.for } : {}), ...(frozen ? { frozen } : {}) });
}

/**
 * Новое задание на серию — каким его ставит команда `order`: карта — редакция, действующая в день «не раньше», резерва
 * ещё нет. Прогон расписания (0.0.39) строит так же задания черновика, которых в состоянии нет.
 */
export function newBatch(db: ContentDb, s: PlantState, id: string, recipe: Id, notBefore: number, by: string, sku?: Id): Batch {
  const r = db.recipes[inForce(db, 'recipes', recipe, momentOf(s.start, notBefore).day)];
  return {
    id,
    code: { pp: '', n: 0, m: 0, y: 0 },
    recipe: r.id,
    product: r.product,
    notBefore,
    ordered: s.t,
    by,
    status: 'waiting',
    ...(sku ? { sku } : {}),
    kit: [],
    stage: 0,
    mass: 0,
    dispensed: [],
    records: [],
    truth: {},
    noise: {},
    causes: [],
    spent: {},
    phaseAt: s.t,
  };
}

/**
 * Резерв по FEFO: на каждую строку состава — тара разрешённых партий на складе; раньше срок — раньше, в партии — сначала
 * начатая тара. АФС — с пересчётом на содержание, известное заводу; строка «до массы» добирает массу серии. Не хватает
 * хоть одной строки — резерва нет совсем, а в задании — чего не хватает.
 */
/** Партии материала по FEFO: разрешённые, срок не вышел, раньше срок — раньше; в партии — тара на складе, начатая первой. */
function fefo(s: PlantState, material: Id, today: number, byLot: Map<string, Container[]>): { lot: Lot; cs: Container[] }[] {
  return Object.values(s.lots)
    .filter(l => l.material === material && l.status === 'released' && l.expiry > today)
    .sort((a, c) => a.expiry - c.expiry || a.received - c.received || idNum(a.id) - idNum(c.id))
    .map(lot => ({
      lot,
      cs: (byLot.get(lot.id) ?? []).filter(c => s.units[c.unit].where.kind === 'slot').sort((a, c) => Number(c.opened) - Number(a.opened) || idNum(a.id) - idNum(c.id)),
    }));
}

/** Что даст резерв по FEFO сейчас: комплект или чего не хватает. */
export interface KitPlan {
  kit: KitLine[];
  short: { material: Id; qty: number }[];
  /** сколько взято из тары — вместе с `before` */
  taken: Map<string, number>;
}

/**
 * Примерка резерва по FEFO, ничего не записывая: резерв задания и прогон расписания с новыми заданиями черновика (0.0.39)
 * берут тару одним правилом. `before` — сколько из тары уже взяли задания той же примерки. С Б6ж у строки с аналогом:
 * основного не хватает на строку — строку берут аналогом целиком, по коэффициенту (`sap-alt`, «проверка на 100 %»);
 * не хватает и аналога — строка ждёт основного.
 */
export function kitPlan(db: ContentDb, s: PlantState, recipe: Id, before?: ReadonlyMap<string, number>): KitPlan {
  const r = db.recipes[recipe];
  const today = momentOf(s.start, s.t).day;
  const taken = new Map(before ?? []);
  const kit: KitLine[] = [];
  const short: { material: Id; qty: number }[] = [];
  const lines = [...r.bom.filter(l => l.potency), ...r.bom.filter(l => !l.potency && !l.qs), ...r.bom.filter(l => l.qs)];
  const byLot = containersByLot(s);
  // сколько навеска с пересчётом тяжелее нормы — на столько меньше строки «до массы»
  let extra = 0;
  // взять строку материалом `material` в количестве `need`: в `into` и `got` — тара, сколько осталось не взятым
  const takeLine = (material: Id, need: number, potency: boolean, into: KitLine[], got: Map<string, number>) => {
    let left = need;
    let gross = 0;
    for (const { lot, cs } of fefo(s, material, today, byLot)) {
      if (left <= 0) break;
      const assay = potency ? knownAssay(db, s, lot) : P_ONE;
      for (const c of cs) {
        if (left <= 0) break;
        const avail = free(c) - (got.get(c.id) ?? 0);
        if (avail <= 0) continue;
        // у АФС `left` — действующее вещество, мг: тары нужно больше, если содержание меньше 100 %
        const want = potency ? Math.ceil((left * P_ONE) / assay) : left;
        const q = Math.min(avail, want);
        left = q === want ? 0 : left - (potency ? Math.floor((q * assay) / P_ONE) : q);
        gross += q;
        got.set(c.id, (got.get(c.id) ?? 0) + q);
        into.push({ container: c.id, lot: lot.id, material, qty: q, ...(potency ? { assay } : {}) });
      }
    }
    return { left, gross };
  };
  for (const line of lines) {
    const need = line.qs ? Math.max(0, line.qty - extra) : line.qty;
    if (!line.alt) {
      const res = takeLine(line.material, need, !!line.potency, kit, taken);
      if (res.left > 0) short.push({ material: line.material, qty: res.left });
      if (line.potency) extra += res.gross - line.qty;
      continue;
    }
    // аналог (Б6ж; у строки с пересчётом и «до массы» его нет — сборщик базы): основного не хватило на строку — строка
    // аналогом целиком; не хватает и его — строка ждёт основного, как без аналога
    const mine: KitLine[] = [];
    let got = new Map(taken);
    let res = takeLine(line.material, need, false, mine, got);
    if (res.left > 0) {
      const alt: KitLine[] = [];
      const gotAlt = new Map(taken);
      const r2 = takeLine(line.alt.material, Math.ceil((need * line.alt.factor) / 10_000), false, alt, gotAlt);
      if (r2.left === 0) {
        mine.length = 0;
        mine.push(...alt);
        got = gotAlt;
        res = r2;
      }
    }
    for (const [k, v] of got) taken.set(k, v);
    kit.push(...mine);
    if (res.left > 0) short.push({ material: line.material, qty: res.left });
  }
  return { kit, short, taken };
}

function reserve(db: ContentDb, s: PlantState, b: Batch): boolean {
  const { kit, short } = kitPlan(db, s, b.recipe);
  if (short.length > 0) {
    b.status = 'waiting';
    b.short = short;
    b.tried = s.next.stock ?? 0;
    return false;
  }
  for (const k of kit) {
    const c = s.containers[k.container];
    c.reserved = (c.reserved ?? 0) + k.qty;
  }
  b.kit = kit;
  delete b.short;
  delete b.tried;
  b.status = 'reserved';
  return true;
}

/**
 * Шаг производства: ждущим — резерв, если склад изменился с их прошлой попытки; зарезервированным в свой день —
 * комплектация (одна за раз — серии или упаковки); едущим к шлюзу — новые задачи; в работе — следующая стадия; балку —
 * задание на упаковку, когда его разрешат. Зовётся после каждого события.
 */
export function mesStep(db: ContentDb, s: PlantState) {
  let kitting = Object.values(s.batches).some(b => b.status === 'kitting' || b.pack?.state === 'kitting');
  for (const b of Object.values(s.batches)) {
    switch (b.status) {
      case 'waiting':
        if (b.tried !== (s.next.stock ?? 0)) reserve(db, s, b);
        break;
      case 'reserved':
        if (!kitting && s.t >= b.notBefore && startKitting(db, s, b)) kitting = true;
        break;
      case 'kitting':
        kitStep(db, s, b);
        break;
      case 'process':
        tryStart(db, s, b);
        break;
      case 'bulk': {
        // отклонённый балк не упаковывают — его выносят в зону отклонённого (Б1з); разрешённый — в позицию серии, если она
        // задана
        const lot = s.lots[b.bulk!];
        if (lot.status === 'rejected') {
          // серию отклонили — с ней решены и её открытые отклонения, как у решения уполномоченного лица (qa.ts); так и у
          // балка серии проекта «не для продажи» (Б7д)
          for (const d of Object.values(s.deviations)) if (d.status === 'open' && (d.batch === b.id || d.lot === b.bulk)) d.status = 'closed';
          b.status = 'rejected';
          bulkOut(db, s, lot);
        } else if (lot.status === 'released' && b.sku) startPacking(db, s, b);
        break;
      }
      case 'packing': {
        const job = b.pack!;
        if (job.state === 'waiting' && job.tried !== (s.next.stock ?? 0)) reservePack(db, s, b);
        else if (job.state === 'reserved' && !kitting) {
          startPackKitting(db, s, b);
          kitting = true;
        } else if (job.state === 'kitting') kitStep(db, s, b);
        break;
      }
    }
  }
}

/**
 * Команда «сдвинуть» (3д): у задания, которое ещё не начало комплектовку, — новый срок «не раньше», не раньше нынешней
 * минуты. В очереди — событие задания на новом сроке; прежнее событие без вреда — оно будит шаг производства для всех.
 */
export function shiftCommand(s: PlantState, cmd: Extract<Command, { kind: 'shift' }>, notices: Notice[], frozen?: EditPrice) {
  const b = s.batches[cmd.batch];
  if (!b) return notices.push({ kind: 'refused', cmd: 'shift', why: 'noBatch', detail: cmd.batch });
  if (b.status !== 'waiting' && b.status !== 'reserved') return notices.push({ kind: 'refused', cmd: 'shift', why: 'started', detail: cmd.batch });
  const from = b.notBefore;
  b.notBefore = Math.max(s.t, Math.floor(cmd.notBefore));
  schedule(s.agenda, b.notBefore, { kind: 'batch', id: b.id });
  // правка в замороженном горизонте (Б6е) — запись журнала с ценой; сдвиг за горизонтом журнал не пишет, как до Б6е
  if (frozen) noteCmd(s, cmd, { kind: 'shift', batch: b.id, ...(b.sku ? { sku: b.sku } : {}), from, notBefore: b.notBefore, frozen });
}

/** Команда «упаковать»: позиция того же продукта; задание заведётся, когда балк разрешат. */
export function packOrder(db: ContentDb, s: PlantState, cmd: Extract<Command, { kind: 'pack' }>, notices: Notice[]) {
  const b = s.batches[cmd.batch];
  const sku = db.skus[cmd.sku];
  if (!b) return notices.push({ kind: 'refused', cmd: 'pack', why: 'noBatch', detail: cmd.batch });
  if (!sku || sku.product !== b.product) return notices.push({ kind: 'refused', cmd: 'pack', why: 'noSku', detail: cmd.sku });
  if (b.pack || ['packing', 'fg', 'released', 'rejected'].includes(b.status)) return notices.push({ kind: 'refused', cmd: 'pack', why: 'notBulk', detail: cmd.batch });
  b.sku = sku.id;
  mesStep(db, s);
}

/**
 * Задание на упаковку разрешённого балка: на первую линию плана, все таблетки балка; материалы — резервом по FEFO с
 * запасом на брак (docs/specs/2026-10-engine.md, 1г).
 */
function startPacking(db: ContentDb, s: PlantState, b: Batch) {
  const line = planOf(db, s.plan).plant.lines[0];
  if (!line) return;
  const tablets = (containersByLot(s).get(b.bulk!) ?? []).reduce((n, c) => n + c.qty, 0);
  const job: PackJob = { sku: b.sku!, line: line.id, state: 'waiting', created: s.t, kit: [], used: [], tablets, checked: 0, rejected: [], retained: [], people: [] };
  b.pack = job;
  b.status = 'packing';
  reservePack(db, s, b);
}

/**
 * Сколько материала может понадобиться на упаковку: на блистер — блистеров не больше таблеток / в блистере, плюс брак на
 * наладку; на пачку — пачек не больше блистеров / в пачке (плюс наладка и запас на заминки — у самой пачки и
 * инструкции); ящиков — вверх до целого. Это верхняя граница: брак камер только уменьшает расход, а заминки портят не
 * больше запаса (line.ts), поэтому материала на линии всегда хватает.
 */
export function packNeeds(db: ContentDb, job: PackJob): { material: Id; qty: number }[] {
  const sku = db.skus[job.sku];
  const blisters = Math.floor(job.tablets / sku.perBlister);
  const cartons = Math.floor(blisters / sku.blisters);
  return [
    ...sku.blister.map(l => ({ material: l.material, qty: (blisters + sku.waste.blisters) * l.qty })),
    ...sku.carton.map(l => ({ material: l.material, qty: (cartons + sku.waste.cartons + sku.waste.jams) * l.qty })),
    { material: sku.case.material, qty: Math.ceil(cartons / sku.case.per) },
  ];
}

/** Резерв упаковочных материалов по FEFO, всё или ничего — как у серии. */
function reservePack(db: ContentDb, s: PlantState, b: Batch) {
  const job = b.pack!;
  const today = momentOf(s.start, s.t).day;
  const byLot = containersByLot(s);
  const kit: KitLine[] = [];
  const short: { material: Id; qty: number }[] = [];
  for (const need of packNeeds(db, job)) {
    let left = need.qty;
    for (const { lot, cs } of fefo(s, need.material, today, byLot)) {
      for (const c of cs) {
        if (left <= 0) break;
        const q = Math.min(free(c), left);
        if (q <= 0) continue;
        kit.push({ container: c.id, lot: lot.id, material: need.material, qty: q });
        left -= q;
      }
      if (left <= 0) break;
    }
    if (left > 0) short.push({ material: need.material, qty: left });
  }
  if (short.length > 0) {
    job.state = 'waiting';
    job.short = short;
    job.tried = s.next.stock ?? 0;
    return;
  }
  for (const k of kit) {
    const c = s.containers[k.container];
    c.reserved = (c.reserved ?? 0) + k.qty;
  }
  job.kit = kit;
  delete job.short;
  delete job.tried;
  job.state = 'reserved';
}

/** Комплект упаковочных материалов — к шлюзу и на пластиковую паллету в помещении линии. */
function startPackKitting(db: ContentDb, s: PlantState, b: Batch) {
  const job = b.pack!;
  const room = planOf(db, s.plan).plant.lines.find(l => l.id === job.line)!.room;
  const u: Unit = { id: nextId(s, 'U'), type: 'unit.pallet.plastic', where: { kind: 'room', id: room }, items: [], tag: 'released' };
  s.units[u.id] = u;
  job.kitUnit = u.id;
  job.state = 'kitting';
  job.kitted = s.t;
  kitStep(db, s, b);
}

/** Чей комплект едет: серии — на производство, задания на упаковку — к линии. */
function holderOf(b: Batch): { kit: KitLine[]; kitUnit?: string } {
  return b.status === 'packing' ? b.pack! : b;
}

/**
 * Каждый час: грязное дольше суток — к генеральной уборке; грязное без уборки — убрать. Срок — у грязного оборудования
 * (Б4в): вымыли его вовремя — уборка помещения после мойки идёт тем же видом, сколько бы ни ждала уборщика.
 */
export function mesHour(db: ContentDb, s: PlantState) {
  for (const t of s.open.map(id => s.tasks[id])) {
    if (t.kind !== 'clean' && t.kind !== 'roomClean') continue;
    const room = s.rooms[t.room!];
    if (!room.major && !room.washed && s.t - room.since > DIRTY_HOLD) {
      room.major = true;
      t.work = t.kind === 'clean' ? washTime(db, s, room) : roomTime(db, s, room);
    }
  }
  for (const room of Object.values(s.rooms)) ensureCleaning(db, s, room);
  mesStep(db, s);
}

/**
 * Начать комплектацию: с выдачей досье — короткий номер серии (batchno.ts); свободного номера нет — досье ждёт.
 * Пластиковая паллета ждёт комплект в помещении первой стадии.
 */
function startKitting(db: ContentDb, s: PlantState, b: Batch): boolean {
  // помещение первой стадии — по маршруту (Б7г); ждёт выбора игрока — комплект ждёт тоже
  const room = chooseRoom(db, s, b, 0);
  if (room === undefined) return false;
  if (!issueNo(db, s, b)) return false;
  const u: Unit = { id: nextId(s, 'U'), type: 'unit.pallet.plastic', where: { kind: 'room', id: room }, items: [], tag: 'released' };
  s.units[u.id] = u;
  b.kitUnit = u.id;
  b.status = 'kitting';
  kitStep(db, s, b);
  return true;
}

/**
 * Паллеты с тарой комплекта — к шлюзу, если их никто не везёт; весь комплект на пластиковой паллете — стадии (или линии
 * — для комплекта упаковки). Тара комплекта упаковки, которая уже стоит в помещении линии, — на месте, на какой бы
 * паллете она ни лежала (Б4г): остаток рулона или короба бывает в двух комплектах сразу, и если он на собранной паллете
 * задания, которое ждёт линию, а линию взяло другое, — без этого они ждали бы друг друга до конца года.
 */
function kitStep(db: ContentDb, s: PlantState, b: Batch) {
  const plan = planOf(db, s.plan);
  const h = holderOf(b);
  const at = b.status === 'packing' ? s.units[h.kitUnit!]?.where : undefined;
  let pending = false;
  const seen = new Set<string>();
  for (const k of h.kit) {
    const c = s.containers[k.container];
    if (c.unit === h.kitUnit) continue;
    const w = s.units[c.unit].where;
    if (at?.kind === 'room' && w.kind === 'room' && w.id === at.id) continue;
    pending = true;
    const u = s.units[c.unit];
    if (seen.has(u.id) || u.where.kind !== 'slot' || busyUnit(s, u.id)) continue;
    seen.add(u.id);
    const from: Place = { kind: 'slot', id: u.where.id };
    // паллета уже у шлюза, а перекладки нет (после загрузки сохранения) — переложить
    if (plan.slot[u.where.id].kind === 'staging') addTask(s, { kind: 'transfer', roles: [...WMS.keepers], unit: u.id, from, work: TRANSFER_WORK, prio: MES_PRIO.transfer, batch: b.id });
    else addTask(s, { kind: 'pick', roles: [...WMS.movers], veh: [...WMS.floor], unit: u.id, from, toKind: 'staging', work: 0, prio: MES_PRIO.pick, batch: b.id });
  }
  if (pending) return;
  if (b.status === 'packing') b.pack!.state = 'ready';
  else {
    b.status = 'process';
    tryStart(db, s, b);
  }
}

/** Чисто ли помещение для продукта: убрано, чистота не просрочена, после малой уборки — тот же продукт. Одна проверка для движка и прогона расписания (3д). */
export function readyFor(room: Room, product: Id, now: number): boolean {
  return room.status === 'clean' && !room.batch && (room.cleanFor === undefined || room.cleanFor === product) && now - room.since <= CLEAN_HOLD;
}

/**
 * Помещение для работы серии `batch` с продуктом `product` — стадии или упаковки (Б1е): серия уже в нём или оно чистое
 * для продукта — да. Иначе — в уборку и нет: занятое другой или грязное — уборка после серии; чистота просрочена —
 * убрать снова, малой уборкой; чисто только для другого продукта — генеральной. Повторная уборка после просрочки —
 * лишняя обработка (1ж).
 */
export function roomFor(db: ContentDb, s: PlantState, room: Room, product: Id, batch: string): boolean {
  if (room.batch === batch) return true;
  if (room.batch || room.status === 'dirty') {
    ensureCleaning(db, s, room);
    return false;
  }
  if (readyFor(room, product, s.t)) return true;
  if (s.t - room.since > CLEAN_HOLD) {
    recleaned(s);
    // часы этой уборки — повторная уборка у помещения, вещь — серия, для которой убирают (Б1л)
    room.again = batch;
  }
  room.status = 'dirty';
  if (room.cleanFor !== undefined && room.cleanFor !== product) room.major = true;
  room.since = s.t;
  ensureCleaning(db, s, room);
  return false;
}

/**
 * Следующая стадия серии: помещение её типа работает (Б7б) и чистое для продукта (или серия уже в нём), оборудование
 * стадии в нём — свободно и пригодно, приборы МОК — пригодны (Б3в). Иначе стадия ждёт; грязное или просроченное помещение
 * уходит в уборку.
 */
function tryStart(db: ContentDb, s: PlantState, b: Batch) {
  const r = db.recipes[b.recipe];
  if (b.status !== 'process' || b.stage >= r.stages.length) return;
  if (Object.values(s.tasks).some(t => (t.kind === 'stage' || t.kind === 'carry') && t.batch === b.id)) return;
  const plan = planOf(db, s.plan);
  const st = r.stages[b.stage];
  // помещение стадии — по маршруту (Б7г): серия уже в нём или полупродукт туда привезли
  const roomId = b.room ?? chooseRoom(db, s, b, b.stage);
  if (roomId === undefined) return;
  const room = s.rooms[roomId];
  // помещение не работает (Б7б) — стадия ждёт и уборку там не начинают
  if (roomDown(db, s, roomId)) return;
  if (!roomFor(db, s, room, b.product, b.id)) return;
  // первая свободная и годная единица класса (Б7в); нет такой — первая свободная: она и держит стадию
  const free = (type: string) => Object.values(s.equipment).filter(e => e.room === roomId && e.type === type && (!e.batch || e.batch === b.id));
  const eqs = st.equipment.map(type => {
    const all = free(type);
    return all.length > 1 ? (all.find(e => !blocked(s, e.id) && !unfit(db, s, e.id)) ?? all[0]) : all[0];
  });
  // неисправное оборудование выведено из работы до устранения (GMP ЕАЭС, ч. I, п. 3.44): стадия ждёт ремонта; без
  // действующей квалификации или калибровки, с подрядчиком — ждёт, пока актив снова пригоден (Б3в)
  if (eqs.some(e => !e || blocked(s, e.id))) return;
  if (stageUnfit(db, s, st, roomId)) return;
  room.status = 'busy';
  room.batch = b.id;
  b.room = roomId;
  for (const e of eqs) e!.batch = b.id;
  // уставки режимов (Б1ж): стадия началась — берёт нынешние; после отказа — те же
  if (st.params.length > 0) b.sp ??= stageSetpoints(db, s, b.recipe, st);
  // после отказа — остаток работы без подготовки; у оборудования с узлами — событие начала работы (stageBegin)
  const work = b.run?.rest ?? duration(db, s, b, st, roomId);
  const worn = eqs.some(e => partsOf(s, e!.id).length > 0);
  addTask(s, { kind: 'stage', roles: [st.staff.role], count: st.staff.n, from: roomPlace(plan, roomId), work, prio: MES_PRIO.stage, batch: b.id, norm: stageTaskNorm(db, b), ...(worn ? { begin: true } : {}) });
}

/**
 * Норма и наибольшая длительность задачи стадии серии — раздатчику (Б4а): после отказа — за вычетом того, что стадия
 * уже отработала (сам остаток — разыгранный, его завод не знает).
 */
export function stageTaskNorm(db: ContentDb, b: Batch): [number, number] {
  const [nom, max] = stageNorm(db, b.recipe, db.recipes[b.recipe].stages[b.stage], stageMass(db, b, b.stage), b.sp);
  const done = b.run?.rest !== undefined ? worked(b.run) : 0;
  return [Math.max(0, nom - done), max - done];
}

/** Сколько стадия уже шла до последнего отказа, с: от начала работы до отказа без прошлых простоев. */
function worked(run: StageRun): number {
  let sec = run.stops[run.stops.length - 1].from - run.start;
  for (const x of run.stops) if (x.to !== undefined) sec -= x.to - x.from;
  return sec;
}

/** Узлы оборудования, на котором идёт стадия серии. */
function stageParts(db: ContentDb, s: PlantState, b: Batch): Part[] {
  const st = db.recipes[b.recipe].stages[b.stage];
  return stageEquipment(s, b, st).flatMap(e => partsOf(s, e.id));
}

function stageEquipment(s: PlantState, b: Batch, st: RecipeStage): Equipment[] {
  return Object.values(s.equipment).filter(e => e.batch === b.id && e.room === b.room && st.equipment.includes(e.type));
}

/** Таблеток на стадию по массе на её входе — как в длительности стадии. */
const unitsOf = (db: ContentDb, b: Batch) => Math.floor((stageMass(db, b, b.stage) * db.recipes[b.recipe].batch.units) / db.recipes[b.recipe].batch.mass);

/**
 * Аппаратчик начал стадию с узлами под износом (событие `begin`). Отрезок прессования — от конца подготовки (её нет
 * после отказа) до конца задачи, таблетки — поровну по времени. Для каждого исправного узла — на какой таблетке кончится
 * его запас до отказа; если раньше конца отрезка — событие отказа (docs/specs/2026-10-engine.md, 1е).
 */
export function stageBegin(db: ContentDb, s: PlantState, id: string, v: number) {
  const t = s.tasks[id];
  if (!t || t.v !== v || t.state !== 'busy' || t.kind !== 'stage') return;
  const b = s.batches[t.batch!];
  const st = db.recipes[b.recipe].stages[b.stage];
  const first = !b.run;
  if (!b.run) b.run = { start: s.t, units: unitsOf(db, b), left: unitsOf(db, b), wear: {}, stops: [], people: [] };
  const run = b.run;
  for (const p of t.people) if (!run.people.includes(p)) run.people.push(p);
  const stop = run.stops[run.stops.length - 1];
  if (stop && stop.to === undefined) stop.to = s.t;
  delete run.rest;
  const end = t.times![4];
  run.from = Math.min(end, s.t + (first ? st.time.setup : 0));
  armFails(db, s, b, end);
}

/**
 * Нагрузка узла идущей стадии (Б1ж): уставка его режима выше цели карты — наработка на таблетку больше; доли 1/10 000,
 * без нагрузки — 10 000.
 */
function stressOf(db: ContentDb, b: Batch, ty: PartType): number {
  return stressAt(db, b.recipe, b.stage, b.sp, ty);
}

/** Нагрузка узла на стадии `stage` карты `recipe` при уставках `sp` — та же, что у идущей стадии (Б1ж). */
function stressAt(db: ContentDb, recipe: Id, stage: number, sp: Record<string, number> | undefined, ty: PartType): number {
  const k = ty.stress;
  const v = k ? sp?.[k.param] : undefined;
  const p = k && v !== undefined ? db.recipes[recipe].stages[stage].params.find(x => x.id === k.param) : undefined;
  return k && p && v! > p.target ? P_ONE + k.coef * (v! - p.target) : P_ONE;
}

/**
 * Наработка узла вида `ty` за нынешнюю стадию серии по норме (Б5д): таблеток по массе на входе стадии, с нагрузкой
 * уставок, которые стадия возьмёт, когда начнётся, — знание завода для цены развилки «замена перед работой».
 */
export function stageWear(db: ContentDb, s: PlantState, b: Batch, ty: PartType): number {
  const st = db.recipes[b.recipe].stages[b.stage];
  const sp = b.sp ?? (st.params.length > 0 ? stageSetpoints(db, s, b.recipe, st) : undefined);
  return wornBy(unitsOf(db, b), stressAt(db, b.recipe, b.stage, sp, ty));
}

/** Единиц наработки за `n` таблеток с нагрузкой `k`; таблеток, за которые узел наработает `u`. */
const wornBy = (n: number, k: number) => (k === P_ONE ? n : Math.floor((n * k) / P_ONE));
const tabletsOf = (u: number, k: number) => (k === P_ONE ? u : Math.ceil((u * P_ONE) / k));

/** События отказа узлов идущего отрезка стадии: на какой таблетке кончится запас каждого узла, если раньше конца отрезка. */
function armFails(db: ContentDb, s: PlantState, b: Batch, end: number) {
  const run = b.run!;
  const span = end - run.from!;
  if (span <= 0 || run.left === 0) return;
  for (const pt of stageParts(db, s, b)) {
    const ty = partType(db, pt);
    const u = untilFail(ty, pt.done, pt.budget);
    const n = u === Infinity ? u : tabletsOf(u, stressOf(db, b, ty));
    if (n >= run.left) continue;
    const at = run.from! + Math.ceil((n * span) / run.left);
    if (at < end) schedule(s.agenda, at, { kind: 'fail', part: pt.id, v: pt.v, n });
  }
}

/**
 * Двойник прогона плана (docs/specs/2026-10-plan-run.md): запас до отказа исправных узлов оборудования — от `redraw`.
 * У идущего отрезка стадии запас — остаток после уже спрессованного (наработка отрезка учитывается в его конце), события
 * отказа, поставленные по старому запасу, устаревают, новые — по новому.
 */
export function stageRedraw(db: ContentDb, s: PlantState, redraw: (pt: Part) => number) {
  const armed = new Set<string>();
  for (const b of Object.values(s.batches)) {
    const t = Object.values(s.tasks).find(x => x.kind === 'stage' && x.batch === b.id && x.state === 'busy');
    const run = b.run;
    if (!t || !run || run.from === undefined || run.from < t.times![1] || run.rest !== undefined) continue;
    const end = t.times![4];
    const span = end - run.from;
    const pressed = span > 0 ? Math.min(run.left, Math.floor(((Math.max(s.t, run.from) - run.from) * run.left) / span)) : 0;
    for (const pt of stageParts(db, s, b)) {
      armed.add(pt.id);
      if (pt.state !== 'ok') continue;
      const ty = partType(db, pt);
      pt.budget = redraw(pt) + consume(ty, pt.done, wornBy(pressed, stressOf(db, b, ty)));
      pt.v++;
    }
    armFails(db, s, b, end);
  }
  for (const pt of Object.values(s.parts)) if (!pt.line && pt.state === 'ok' && !armed.has(pt.id)) pt.budget = redraw(pt);
}

/**
 * Наработка узлов стадии — ещё `n` таблеток: запас до отказа расходуется, износ копится для среднего за стадию. Отрезок
 * кончился — события отказа, поставленные на него, устаревают.
 */
function syncStage(db: ContentDb, s: PlantState, b: Batch, n: number) {
  const run = b.run!;
  for (const pt of stageParts(db, s, b)) {
    const ty = partType(db, pt);
    const d0 = pt.done;
    const u = wornBy(n, stressOf(db, b, ty));
    pt.done += u;
    pt.budget -= consume(ty, d0, u);
    pt.v++;
    run.wear[pt.id] = (run.wear[pt.id] ?? 0) + n * (wearAt(ty, d0) + wearAt(ty, pt.done));
  }
  run.left -= n;
}

/**
 * Отказ узла посреди стадии (событие `fail`): наработка до этой таблетки, узел — в ремонт; стадия встаёт — люди уходят,
 * серия держит помещение и оборудование, остаток работы ждёт ремонта.
 */
export function pressFail(db: ContentDb, s: PlantState, ev: Extract<PlantEvent, { kind: 'fail' }>, notices: Notice[]) {
  const pt = s.parts[ev.part];
  if (!pt || pt.v !== ev.v || pt.state !== 'ok') return;
  const b = s.equipment[pt.machine].batch ? s.batches[s.equipment[pt.machine].batch!] : undefined;
  const t = b && Object.values(s.tasks).find(x => x.kind === 'stage' && x.batch === b.id && x.state === 'busy');
  if (!b?.run || !t) return;
  const st = db.recipes[b.recipe].stages[b.stage];
  syncStage(db, s, b, ev.n);
  failPart(db, s, pt, notices, b.id);
  addEnergy(s, stageEquipment(s, b, st).reduce((w, e) => w + db.equipment[e.type].kw, 0), s.t - t.times![1]);
  b.run.rest = t.times![4] - s.t;
  b.run.stops.push({ part: pt.id, from: s.t });
  release(db, s, t);
}

/**
 * Масса на входе стадии `k` по карте и досье (Б1д): масса серии без того, что загрузят на стадиях дальше. Масса серии —
 * отвешенное за вычетом потерь стадий; отвешенное ждёт своей стадии вместе с серией. У задания, которое ещё не отвесили,
 * — по составу карты. Одна функция для движка, прогона расписания (3д), «Сейчас» и справочника.
 */
export function stageMass(db: ContentDb, b: Pick<Batch, 'recipe' | 'mass' | 'dispensed'>, k: number): number {
  const r = db.recipes[b.recipe];
  // аналог строки (Б6ж) грузят на стадии её основного
  const later = new Set(r.bom.filter(l => r.stages.findIndex(st => st.id === l.stage) > k).flatMap(l => (l.alt ? [l.material, l.alt.material] : [l.material])));
  if (b.dispensed.length === 0) return r.bom.reduce((n, l) => (later.has(l.material) ? n : n + l.qty), 0);
  return b.dispensed.reduce((n, x) => (later.has(x.material) ? n - x.qty : n), b.mass);
}

/**
 * Номинальная длительность стадии по карте: подготовка + загрузки + компоненты + масса / скорость; без разброса —
 * для прогона расписания (3д). Скорость ротора — по уставкам `sp` (Б1ж); их нет — по цели карты.
 */
export function nominal(db: ContentDb, recipe: Id, st: RecipeStage, mass: number, sp?: Record<string, number>): number {
  const r = db.recipes[recipe];
  const t = st.time;
  const units = Math.floor((mass * r.batch.units) / r.batch.mass);
  let sec = t.setup + (t.perLoad ?? 0) * (t.loads ?? 1) + (t.perComponent ?? 0) * r.bom.length;
  if (t.mgPerHour) sec += Math.ceil((mass * HOUR) / t.mgPerHour);
  const uph = unitsPerHour(st, sp);
  if (uph) sec += Math.ceil((units * HOUR) / uph);
  return sec;
}

/**
 * Норма стадии по карте и наибольшая длительность (Б4а): нормальная величина движка — сумма двенадцати равномерных, она
 * не уходит дальше 6 сигм, поэтому дольше нормы × (1 + 6 × разброс) стадия не длится.
 */
export function stageNorm(db: ContentDb, recipe: Id, st: RecipeStage, mass: number, sp?: Record<string, number>): [number, number] {
  const sec = nominal(db, recipe, st, mass, sp);
  return [sec, Math.max(MIN, sec + Math.ceil((sec * st.time.spread * 6) / P_ONE))];
}

/** Длительность стадии по карте: номинальная, с разбросом. */
function duration(db: ContentDb, s: PlantState, b: Batch, st: RecipeStage, roomId: string): number {
  const t = st.time;
  const sec = nominal(db, b.recipe, st, stageMass(db, b, b.stage), b.sp);
  if (t.spread === 0) return sec;
  return Math.max(MIN, sec + roll(s, `mes/${roomId}`, rng => spread(Math.floor((sec * t.spread) / P_ONE), normal(rng))));
}

/**
 * Уборка грязного помещения, если её ещё нет (Б4в): сначала мойка оборудования — аппаратчики, машин линии — те, кто на
 * них работает (Б1е), потом уборка помещения — уборщик; в помещении без оборудования — только уборка. Малая — та же
 * продукция, генеральная — если помечено или грязно дольше суток.
 */
function ensureCleaning(db: ContentDb, s: PlantState, room: Room) {
  if (room.status !== 'dirty' || Object.values(s.tasks).some(t => (t.kind === 'clean' || t.kind === 'roomClean') && t.room === room.id)) return;
  if (!room.washed && s.t - room.since > DIRTY_HOLD) room.major = true;
  const plan = planOf(db, s.plan);
  const wash = !room.washed && washTime(db, s, room) > 0;
  if (wash) addTask(s, { kind: 'clean', roles: [...washRoles(db, s.plan, room.id)], from: roomPlace(plan, room.id), work: washTime(db, s, room), prio: MES_PRIO.clean, room: room.id });
  else if (roomTime(db, s, room) > 0) addTask(s, { kind: 'roomClean', roles: [...MES.cleaners], from: roomPlace(plan, room.id), work: roomTime(db, s, room), prio: MES_PRIO.roomClean, room: room.id });
  else cleanDone(s, room);
}

const washTime = (db: ContentDb, s: PlantState, room: Room) => washWork(db, s, room.id, !!room.major);
const roomTime = (db: ContentDb, s: PlantState, room: Room) => roomWork(db, s, room.id, !!room.major);

/**
 * Мойка оборудования помещения малой или генеральной уборкой (геймдизайн, §5.5): сумма времён его оборудования и машин
 * линий в нём, которые касаются таблеток (Б1е), кроме единиц на пути (Б7в), с.
 */
export function washWork(db: ContentDb, s: PlantState, roomId: string, major: boolean): number {
  let sec = 0;
  // единица на пути (Б7в) в работе не была — её не моют
  for (const e of Object.values(s.equipment)) if (e.room === roomId && !s.assets?.[e.id]?.path) sec += db.equipment[e.type].cleaning[major ? 'major' : 'minor'];
  for (const m of lineMachinesIn(db, s.plan, roomId)) if (!s.assets?.[m.id]?.path) sec += db.machines[m.type].cleaning?.[major ? 'major' : 'minor'] ?? 0;
  return sec;
}

/** Машины линий помещения по плану. */
function lineMachinesIn(db: ContentDb, plant: Plant, roomId: string) {
  return planOf(db, plant).plant.lines.flatMap(l => (l.room === roomId ? l.machines : []));
}

/**
 * Кто моет оборудование помещения (решение владельца 21.10.2026, #80): те, кто на нём работает, — аппаратчики, а машины
 * линии, которые касаются таблеток, — их смена у линии (Б1е). Одна функция для движка, прогона расписания и сборщика
 * базы.
 */
export function washRoles(db: ContentDb, plant: Plant, roomId: string): readonly Id[] {
  const crew = [...new Set(lineMachinesIn(db, plant, roomId).flatMap(m => (db.machines[m.type].cleaning ? [db.machines[m.type].crew.role] : [])))];
  return crew.length > 0 ? crew : MES.operators;
}

/** Уборка помещения уборщиком (Б4в): площадь пола помещения × секунды на м² его класса чистоты (запись плана), с. */
export function roomWork(db: ContentDb, s: PlantState, roomId: string, major: boolean): number {
  const plan = planOf(db, s.plan);
  const r = plan.plant.rooms.find(x => x.id === roomId);
  const rate = r && plan.plant.cleaning[r.grade];
  if (!r || !rate) return 0;
  // площадь — см² → м², без стен, как у вентиляции
  const m2 = Math.floor(((r.rect[2] - 200) * (r.rect[3] - 200)) / 10000);
  return m2 * rate[major ? 'major' : 'minor'];
}

/** Время уборки помещения целиком — мойка и уборка — для движка, прогона расписания (3д) и итогов уборок. */
export function cleanWork(db: ContentDb, s: PlantState, roomId: string, major: boolean): number {
  return washWork(db, s, roomId, major) + roomWork(db, s, roomId, major);
}

/** Помещение чистое: после малой — для того же продукта, после генеральной — для любого. */
function cleanDone(s: PlantState, room: Room) {
  room.status = 'clean';
  room.since = s.t;
  if (room.major) delete room.cleanFor;
  else if (room.product) room.cleanFor = room.product;
  delete room.major;
  delete room.washed;
  delete room.after;
  delete room.again;
}

/**
 * Уборка помещения кончилась (Б1л): её работа — у помещения; после просроченной чистоты — повторная уборка, вещь —
 * серия, для которой убирали, иначе — уборка, вещь — серия, после которой.
 */
function cleanAt(s: PlantState, room: Room, sec: number) {
  if (room.again) lossAt(s, room.id, 'again', sec, `b:${room.again}`);
  else lossAt(s, room.id, 'setup', sec, room.after ? `b:${room.after}` : `r:${room.id}`);
}

export function deviate(s: PlantState, notices: Notice[], d: Omit<Deviation, 'id' | 'opened' | 'status' | 'cls'>) {
  const dev: Deviation = { id: nextId(s, 'D'), opened: s.t, status: 'open', cls: openClass(d.kind), ...d };
  s.deviations[dev.id] = dev;
  // класс (Б5е): по виду, а повтор за 12 месяцев поднимает незначительное до существенного
  reclass(s, dev);
  defect(s, 'deviations');
  notices.push({ kind: 'deviation', id: dev.id, what: dev.kind, code: dev.batch ? batchNo(s.batches[dev.batch].code) : '', cls: dev.cls });
  return dev.id;
}

/** Что сделала задача производства, когда кончилась. Не задача производства — `false`. */
export function mesDone(db: ContentDb, s: PlantState, t: Task, notices: Notice[]): boolean {
  const plan = planOf(db, s.plan);
  switch (t.kind) {
    case 'pick': {
      const u = s.units[t.unit!];
      putUnit(s, u, t.to!);
      addTask(s, { kind: 'transfer', roles: [...WMS.keepers], unit: u.id, from: { kind: 'slot', id: t.to! }, work: TRANSFER_WORK, prio: MES_PRIO.transfer, batch: t.batch });
      return true;
    }
    case 'transfer': {
      // тара комплекта — на пластиковую паллету; деревянная — обратно на стеллаж или, пустая, из учёта
      const b = s.batches[t.batch!];
      const h = holderOf(b);
      const u = s.units[t.unit!];
      const kit = s.units[h.kitUnit!];
      const mine = new Map(h.kit.map(k => [k.container, k.lot]));
      for (const cid of u.items.filter(c => mine.has(c))) {
        checkKitLot(db, s, b.id, cid, mine.get(cid)!);
        s.containers[cid].unit = kit.id;
        kit.items.push(cid);
      }
      u.items = u.items.filter(c => !mine.has(c));
      afterUnload(db, s, u);
      kitStep(db, s, b);
      return true;
    }
    case 'return': {
      // остаток одной партии — на деревянную паллету в шлюзе и на стеллаж; следующая партия — следующей задачей
      const kit = s.units[t.unit!];
      const lot = s.containers[kit.items[0]].lot;
      const items = kit.items.filter(c => s.containers[c].lot === lot);
      const w: Unit = { id: nextId(s, 'U'), type: 'unit.pallet.euro', where: { kind: 'slot', id: t.to! }, items, tag: 'released' };
      s.units[w.id] = w;
      putUnit(s, w, t.to!);
      for (const cid of items) s.containers[cid].unit = w.id;
      kit.items = kit.items.filter(c => s.containers[c].lot !== lot);
      afterUnload(db, s, w);
      stockChanged(s);
      if (kit.items.length > 0) returnTask(db, s, kit, t.batch!);
      else {
        // чей это комплект — серии или упаковки — видно по паллете
        const b = s.batches[t.batch!];
        delete s.units[kit.id];
        if (b.kitUnit === kit.id) delete b.kitUnit;
        else if (b.pack?.kitUnit === kit.id) delete b.pack.kitUnit;
      }
      return true;
    }
    case 'bulkOut': {
      // отклонённый балк (Б1з) — на деревянную паллету в шлюзе и оттуда в зону отклонённого; пластиковая — из учёта
      const src = s.units[t.unit!];
      const w: Unit = { id: nextId(s, 'U'), type: 'unit.pallet.euro', where: { kind: 'slot', id: t.to! }, items: [...src.items], tag: src.tag };
      s.units[w.id] = w;
      putUnit(s, w, t.to!);
      for (const cid of w.items) s.containers[cid].unit = w.id;
      delete s.units[src.id];
      addTask(s, { kind: 'move', roles: [...WMS.movers], veh: [...WMS.floor], unit: w.id, from: { kind: 'slot', id: t.to! }, toKind: 'rejected', work: 0, prio: PRIO.putaway, ...(t.lot ? { lot: t.lot } : {}) });
      return true;
    }
    case 'clean': {
      // оборудование вымыто (Б4в): дальше — уборка помещения уборщиком; уборка помещения не нужна — чисто
      const room = s.rooms[t.room!];
      if (roomTime(db, s, room) > 0) {
        room.washed = true;
        ensureCleaning(db, s, room);
      } else {
        cleaned(s, !!room.major, t.work);
        cleanAt(s, room, t.work);
        cleanDone(s, room);
      }
      return true;
    }
    case 'roomClean': {
      // уборка помещения кончилась: в итоги суток — вся уборка, мойка и уборка помещения
      const room = s.rooms[t.room!];
      const sec = (room.washed ? washTime(db, s, room) : 0) + t.work;
      cleaned(s, !!room.major, sec);
      cleanAt(s, room, sec);
      cleanDone(s, room);
      return true;
    }
    case 'stage':
      stageDone(db, s, plan, t, notices);
      return true;
    case 'carry':
      carried(db, s, plan, t, notices);
      return true;
    default:
      return false;
  }
}

/** Деревянная паллета после перекладки: пустая — из учёта, иначе — на стеллаж ближе к шлюзу. */
function afterUnload(db: ContentDb, s: PlantState, u: Unit) {
  if (u.where.kind !== 'slot') return;
  const plan = planOf(db, s.plan);
  if (u.items.length === 0) {
    delete s.slots[u.where.id].unit;
    delete s.units[u.id];
    return;
  }
  const gate = plan.byKind.staging[0];
  addTask(s, { kind: 'putaway', roles: [...WMS.movers], veh: [...WMS.floor], unit: u.id, from: { kind: 'slot', id: u.where.id }, toKind: 'storage', near: { x: gate.x, z: gate.z }, work: 0, prio: PRIO.putaway });
}

/**
 * Отклонённый балк (Б1з): кладовщик выносит его из промежуточного склада в шлюз для материалов, как остаток комплекта, —
 * на деревянную паллету; оттуда его везут в зону отклонённого. Паллета балка, у которой уже есть задача, — не вторая.
 */
export function bulkOut(db: ContentDb, s: PlantState, lot: Lot) {
  const plan = planOf(db, s.plan);
  const seen = new Set<string>();
  for (const c of Object.values(s.containers)) {
    if (c.lot !== lot.id || seen.has(c.unit)) continue;
    seen.add(c.unit);
    const u = s.units[c.unit];
    if (u.where.kind !== 'room' || busyUnit(s, u.id)) continue;
    addTask(s, { kind: 'bulkOut', roles: [...WMS.keepers], unit: u.id, from: roomPlace(plan, u.where.id), toKind: 'staging', work: TRANSFER_WORK, prio: MES_PRIO.return, lot: lot.id });
  }
}

export function returnTask(db: ContentDb, s: PlantState, kit: Unit, batch: string) {
  const plan = planOf(db, s.plan);
  const room = (kit.where as { id: string }).id;
  addTask(s, { kind: 'return', roles: [...WMS.keepers], unit: kit.id, from: roomPlace(plan, room), toKind: 'staging', work: TRANSFER_WORK, prio: MES_PRIO.return, batch });
}

/** Стадия кончилась: досье — режимы, масса, показатели, МОК; помещение и оборудование; следующая стадия или балк. */
function stageDone(db: ContentDb, s: PlantState, plan: PlantPlan, t: Task, notices: Notice[]) {
  const b = s.batches[t.batch!];
  const r = db.recipes[b.recipe];
  const st = r.stages[b.stage];
  const roomId = b.room!;
  const eqs = stageEquipment(s, b, st);
  addEnergy(s, eqs.reduce((w, e) => w + db.equipment[e.type].kw, 0), s.t - t.times![1]);
  const rec: StageRecord = { stage: st.id, room: roomId, start: b.run?.start ?? t.times![1], end: s.t, people: [...(b.run?.people ?? t.people)], equipment: eqs.map(e => e.id), params: {}, in: stageMass(db, b, b.stage), out: 0, loss: 0, ipc: [] };
  rec.out = rec.in;
  // узлы: наработка остатка стадии; средний износ за стадию и простои — в досье. Запас кончился на последней таблетке —
  // стадия кончилась, узел отказывает после неё
  const worn: Part[] = [];
  if (b.run) {
    const run = b.run;
    syncStage(db, s, b, run.left);
    rec.wear = {};
    for (const [k, sum] of Object.entries(run.wear)) rec.wear[k] = run.units > 0 ? Math.round(sum / (2 * run.units)) : 0;
    if (run.stops.length > 0) rec.stops = run.stops.map(x => ({ part: x.part, from: x.from, to: x.to ?? s.t }));
    for (const pt of stageParts(db, s, b)) if (pt.state === 'ok' && pt.budget <= 0) worn.push(pt);
    delete b.run;
  }
  // режимы: уставка + разброс от серии к серии; у опытного аппаратчика разброс меньше (навык 3 — как в карте). Уставки —
  // те, с которыми стадия началась (Б1ж), в записи стадии
  const skill = s.people[t.people[0]].skill;
  if (st.params.length > 0) {
    const sp = b.sp ?? stageSetpoints(db, s, b.recipe, st);
    rec.sp = sp;
    delete b.sp;
    roll(s, `mes/${roomId}`, rng => {
      for (const p of st.params) rec.params[p.id] = sp[p.id] + spread(Math.floor((p.sd * (6 - skill)) / 3), normal(rng));
    });
    // хронический корень (Д1): привычка человека — факт режима сверх уставки
    habitParams(db, s, st, rec, t.people);
    // происшествие сценария (часть 4): режим серии — неисправность или фон
    incidentParams(db, s, b, st, rec);
    for (const p of st.params) {
      const v = rec.params[p.id];
      if (v < p.range[0] || v > p.range[1]) deviate(s, notices, { kind: 'param', batch: b.id, stage: st.id, param: p.id });
    }
  }
  // сито калибратора (часть 4): замена перед калибровкой серии происшествия; сито крупнее — скрытое поле серии
  if (st.screen !== undefined && eqs.length > 0) incidentScreen(db, s, b, st, eqs[0].id, rec.start);
  if (b.stage === 0) {
    dispense(s, b, rec);
    afterDispense(db, s, b);
    b.mass = rec.out;
  } else {
    if (st.loss[0] > 0) {
      const share = Math.max(0, st.loss[0] + roll(s, `mes/${roomId}`, rng => spread(st.loss[1], normal(rng))));
      rec.loss = Math.min(rec.in, Math.floor((rec.in * share) / P_ONE));
      rec.out = rec.in - rec.loss;
    }
    // на входе стадии — масса серии без того, что загрузят дальше: оно ждёт своей стадии и потерь этой не несёт (Б1д)
    b.mass -= rec.loss;
  }
  b.records.push(rec);
  // истинные показатели: те, что контролирует МОК этой стадии, а на последней — все остальные
  const last = b.stage === r.stages.length - 1;
  const attrs = (Object.keys(r.quality) as Attr[]).filter(a => last || st.ipc.some(c => db.tests[c.test].attr === a));
  truthOf(db, s, b, attrs, st.id);
  ipc(db, s, b, st, rec, notices);
  for (const pt of worn) failPart(db, s, pt, notices, b.id);
  // оборудование свободно; следующая стадия — в том же помещении или полупродукт везут (Б7г)
  for (const e of eqs) delete e.batch;
  b.stage++;
  moveOn(db, s, b, notices);
}

/** Погрузка и выгрузка контейнера с полупродуктом (Б7г), с: гипотеза — чисел нет ни в одном источнике (10-domain.md, §7). */
export const CARRY_WORK = 10 * MIN;

/** Кто везёт полупродукт (Б7г): аппаратчик стадии, которая кончилась. */
export const CARRIERS = ['role.operator'] as const;

/**
 * Стадия кончилась (Б7г): следующая — в помещении маршрута; то же помещение — стадия ждёт его, как раньше; другое — задача
 * переноса: аппаратчик везёт контейнер на тележке в помещение следующей стадии, после последней — на склад балка.
 * Помещение, где серия стоит, освобождается, когда контейнер выгружен. Маршрут ждёт выбора игрока — серия ждёт в
 * помещении.
 */
export function moveOn(db: ContentDb, s: PlantState, b: Batch, notices: Notice[] = []) {
  const r = db.recipes[b.recipe];
  if (b.status !== 'process' || !b.room) return;
  if (Object.values(s.tasks).some(t => t.kind === 'carry' && t.batch === b.id) || transferring(db, s, b)) return;
  const plan = planOf(db, s.plan);
  const last = b.stage >= r.stages.length;
  const to = last ? plan.roomOf.bulk : chooseRoom(db, s, b, b.stage, notices);
  if (to === undefined) return;
  if (to === b.room) return tryStart(db, s, b);
  // вакуумная перегрузка (Б7г, шаг 2): годная из этого помещения в то — аппаратчик пускает её на месте, без тележки
  const via = last ? undefined : transferVia(db, s, b.room, to);
  if (via) {
    addTask(s, { kind: 'carry', roles: [...CARRIERS], from: roomPlace(plan, b.room), work: db.equipment[via.type].transfer!.setup, prio: MES_PRIO.stage, batch: b.id, room: to, asset: via.id });
    return;
  }
  addTask(s, { kind: 'carry', roles: [...CARRIERS], from: roomPlace(plan, b.room), work: CARRY_WORK, prio: MES_PRIO.stage, batch: b.id, room: to });
}

/** Идёт ли у серии вакуумная перегрузка (Б7г, шаг 2): её единица держит серию. */
const transferring = (db: ContentDb, s: PlantState, b: Batch) => Object.values(s.equipment).some(e => e.batch === b.id && !!db.equipment[e.type]?.transfer);

/**
 * Перегрузка кончила (Б7г, шаг 2): единица свободна, полупродукт — в помещении следующей стадии; прежнее помещение —
 * грязное, единица моется с его оборудованием.
 */
export function transferDone(db: ContentDb, s: PlantState, ev: Extract<PlantEvent, { kind: 'transfer' }>, notices: Notice[]) {
  const e = s.equipment[ev.unit];
  if (e?.batch === ev.batch) delete e.batch;
  const b = s.batches[ev.batch];
  if (!b || b.status !== 'process') return;
  arrive(db, s, planOf(db, s.plan), b, ev.room, notices);
}

/** Полупродукт выгружен (Б7г): прежнее помещение — грязное; дальше — стадия или, после последней, партия балка. */
function carried(db: ContentDb, s: PlantState, plan: PlantPlan, t: Task, notices: Notice[]) {
  const b = s.batches[t.batch!];
  // перегрузка (Б7г, шаг 2): аппаратчик пустил её — полупродукт идёт по линии, единица держит серию до конца
  const e = t.asset ? s.equipment[t.asset] : undefined;
  if (e && db.equipment[e.type]?.transfer) {
    e.batch = b.id;
    schedule(s.agenda, s.t + transferTime(db, e.type, stageMass(db, b, b.stage)), { kind: 'transfer', batch: b.id, unit: e.id, room: t.room! });
    return;
  }
  arrive(db, s, plan, b, t.room!, notices);
}

/** Полупродукт выгружен в помещении `to` (Б7г): прежнее помещение — грязное; дальше — стадия или партия балка. */
function arrive(db: ContentDb, s: PlantState, plan: PlantPlan, b: Batch, to: string, notices: Notice[]) {
  const r = db.recipes[b.recipe];
  // помещение, которое серия держала, — грязное; привезли из помещения, куда серию только доставили, — его не держали
  if (s.rooms[b.room!]?.batch === b.id) leaveRoom(db, s, b.room!, b.product, b.id);
  delete b.room;
  if (b.stage >= r.stages.length) return finish(db, s, plan, b, b.records[b.records.length - 1], notices);
  b.room = to;
  tryStart(db, s, b);
}

/** Отвешивание: навески списываются с тары комплекта; пустая тара — из учёта, остаток — обратно на склад. */
function dispense(s: PlantState, b: Batch, rec: StageRecord) {
  const kit = s.units[b.kitUnit!];
  let total = 0;
  for (const k of b.kit) {
    const c = s.containers[k.container];
    c.qty -= k.qty;
    c.reserved = (c.reserved ?? 0) - k.qty;
    if (c.reserved === 0) delete c.reserved;
    c.opened = true;
    s.lots[k.lot].used += k.qty;
    b.dispensed.push({ ...k });
    total += k.qty;
  }
  for (const cid of kit.items.filter(c => s.containers[c].qty === 0)) delete s.containers[cid];
  kit.items = kit.items.filter(c => s.containers[c]);
  b.kit = [];
  rec.in = 0;
  rec.out = total;
}

/**
 * Серия `cur` уходит из помещения — после стадии или упаковки (Б1е): грязное, с продуктом серии; уборка — сразу. Какая —
 * политика начальника производства (Б5г): «малая сразу, генеральная — перед другим продуктом» или «генеральная сразу,
 * если следующая серия в помещении — другого продукта».
 */
export function leaveRoom(db: ContentDb, s: PlantState, roomId: string, product: Id, cur: string) {
  const room = s.rooms[roomId];
  room.status = 'dirty';
  if (room.batch) room.after = room.batch;
  delete room.batch;
  room.since = s.t;
  room.product = product;
  if (policyOf(db, s, POL.clean) === 'major') {
    const next = nextIn(db, s, roomId, cur);
    if (next && next.product !== product) room.major = true;
  }
  ensureCleaning(db, s, room);
}

/**
 * Следующая серия, которой нужно помещение (Б5г): из серий, кроме `cur`, ещё не ГП, — с самым ранним «не раньше»; помещению
 * линии — серия, чья упаковка ещё не идёт, производству — у которой впереди стадия в нём.
 */
function nextIn(db: ContentDb, s: PlantState, roomId: string, cur: string): Batch | undefined {
  const plan = planOf(db, s.plan);
  const lineRoom = plan.plant.lines.some(l => l.room === roomId);
  let best: Batch | undefined;
  for (const x of Object.values(s.batches)) {
    if (x.id === cur || x.status === 'fg' || x.status === 'released' || x.status === 'rejected') continue;
    const needs = lineRoom ? !(x.status === 'packing' && x.pack?.state !== 'waiting') : x.status !== 'bulk' && x.status !== 'packing' && db.recipes[x.recipe].stages.some((st, i) => i >= x.stage && (x.route?.[i] ? s.equipment[x.route[i].unit]?.room === roomId : plan.room[roomId]?.type === st.room));
    if (needs && (!best || x.notBefore < best.notBefore)) best = x;
  }
  return best;
}

/** Свойства серии со своей ветвью разброса (часть 4, Б2б): появились позже прочих. */
const OWN_BRANCH: readonly Attr[] = ['granule', 'uniformity'];

/**
 * Истинные показатели серии: номинал карты + разброс серии + вклады причин из каталога (content/causes/). Каждый вклад
 * записан с весом и стадией — их потом ищет расследование. Знает их только движок.
 */
function truthOf(db: ContentDb, s: PlantState, b: Batch, attrs: Attr[], stage: string) {
  const r = db.recipes[b.recipe];
  for (const a of attrs) {
    if (b.truth[a] !== undefined) continue;
    const [nominal, sd] = r.quality[a]!;
    // свойство, которого не было до части 4, — своя ветвь: разброс прежних свойств не сдвигается
    const noise = roll(s, OWN_BRANCH.includes(a) ? `mes/quality/${a}` : 'mes/quality', rng => spread(sd, normal(rng)));
    b.noise[a] = noise;
    let v = nominal + noise;
    for (const c of Object.values(db.causes)) {
      if (!causeOn(c, b.product)) continue;
      for (const e of c.effects) {
        if (e.attr !== a || (e.products && !e.products.includes(b.product))) continue;
        const d = sided(c, driver(db, s, b, c.driver));
        const delta = d ? Math.round(e.coef * d) : 0;
        if (delta === 0) continue;
        v += delta;
        b.causes.push({ cause: c.id, attr: a, delta, stage: causeStage(db, b, c.driver, stage) });
      }
    }
    b.truth[a] = clampAttr(a, v);
  }
}

/** Значение в пределах смысла: доля от целого — 0–100 %, остальное — не меньше нуля. */
export function clampAttr(a: Attr, v: number): number {
  return Math.max(0, ATTRS[a].whole ? Math.min(P_ONE, v) : v);
}

/** Отход источника причины от цели, в единицах движка; источника ещё нет — 0. */
function driver(db: ContentDb, s: PlantState, b: Batch, d: CauseDriver): number {
  const r = db.recipes[b.recipe];
  if ('param' in d) {
    for (const rec of b.records) {
      if (rec.params[d.param] === undefined) continue;
      const p = r.stages.find(x => x.id === rec.stage)!.params.find(x => x.id === d.param)!;
      return rec.params[d.param] - p.target;
    }
    return 0;
  }
  if ('potency' in d) {
    // действующего вещества отвешено столько, сколько дало истинное содержание, против того, что ждал завод
    let real = 0;
    let planned = 0;
    for (const x of b.dispensed) {
      if (x.assay === undefined) continue;
      real += x.qty * (s.lots[x.lot].truth.assay ?? P_ONE);
      planned += x.qty * x.assay;
    }
    return planned > 0 ? Math.round(((real - planned) * P_ONE) / planned) : 0;
  }
  if ('wear' in d) {
    // средний износ узла за стадию: у оборудования, на котором он стоит
    for (const rec of b.records) for (const [k, w] of Object.entries(rec.wear ?? {})) if (k.endsWith(`/${d.wear}`)) return w;
    return 0;
  }
  if ('lots' in d) {
    // среднее по массе отклонение свойства отвешенных партий этого вида от среднего материала
    let sum = 0;
    let mass = 0;
    for (const x of b.dispensed) {
      const m = db.materials[x.material];
      const mean = m.props[d.attr]?.[0];
      const v = s.lots[x.lot].truth[d.attr];
      if (m.kind !== d.lots || mean === undefined || v === undefined) continue;
      sum += x.qty * (v - mean);
      mass += x.qty;
    }
    return mass > 0 ? Math.round(sum / mass) : 0;
  }
  if ('screen' in d) return b.screen ?? 0;
  const v = b.truth[d.attr];
  return v === undefined ? 0 : v - r.quality[d.attr]![0];
}

function causeStage(db: ContentDb, b: Batch, d: CauseDriver, stage: string): string {
  const r = db.recipes[b.recipe];
  if ('param' in d) return r.stages.find(st => st.params.some(p => p.id === d.param))?.id ?? stage;
  if ('potency' in d || 'lots' in d) return r.stages[0].id;
  if ('wear' in d) return b.records.find(rec => Object.keys(rec.wear ?? {}).some(k => k.endsWith(`/${d.wear}`)))?.stage ?? stage;
  if ('screen' in d) return r.stages.find(st => st.screen !== undefined)?.id ?? stage;
  return stage;
}

/** Разброс МОК по ходу стадии от режимов выше цели (Б1ж) — по записям причин, единиц движка свойства. */
function scatterOf(db: ContentDb, product: Id, st: RecipeStage, rec: StageRecord, a: Attr): number {
  let n = 0;
  for (const c of Object.values(db.causes)) {
    const d = c.driver;
    if (!c.scatter || !('param' in d) || !causeOn(c, product)) continue;
    const p = st.params.find(x => x.id === d.param);
    const v = p ? rec.params[p.id] : undefined;
    if (!p || v === undefined || v <= p.target) continue;
    for (const e of c.scatter) if (e.attr === a) n += Math.round(e.coef * (v - p.target));
  }
  return n;
}

/**
 * МОК стадии: через равные промежутки работы (простои после отказов не в счёт) или раз в конце — измерение истины с
 * погрешностью; с изношенными узлами — ещё и разброс по ходу стадии (запись узла, при износе 100 %). Вне пределов —
 * отклонение.
 */
function ipc(db: ContentDb, s: PlantState, b: Batch, st: RecipeStage, rec: StageRecord, notices: Notice[]) {
  const stopped = (rec.stops ?? []).reduce((n, x) => n + x.to - x.from, 0);
  // момент `k`-го замера: от начала стадии плюс простои до него
  const at = (work: number) => {
    let t = rec.start + work;
    for (const stop of rec.stops ?? []) if (stop.from <= t) t += stop.to - stop.from;
    return Math.min(rec.end, t);
  };
  for (const c of st.ipc) {
    const m = db.tests[c.test];
    const n = c.every ? Math.max(1, Math.floor((rec.end - rec.start - stopped) / c.every)) : 1;
    let extra = scatterOf(db, b.product, st, rec, m.attr);
    for (const [k, w] of Object.entries(rec.wear ?? {})) extra += Math.floor(((partType(db, s.parts[k]).scatter?.[m.attr] ?? 0) * w) / P_ONE);
    let out = false;
    for (let k = 1; k <= n; k++) {
      let result = measure(s, `ipc/${rec.room}`, b.truth[m.attr] ?? 0, m.sd);
      if (extra > 0) result += roll(s, `ipc/${rec.room}`, r => spread(extra, normal(r)));
      const pass = within({ test: c.test, min: c.min, max: c.max }, result);
      rec.ipc.push({ test: c.test, t: c.every ? at(k * c.every) : rec.end, result, pass });
      if (!pass) out = true;
    }
    if (out) deviate(s, notices, { kind: 'ipc', batch: b.id, stage: st.id, test: c.test });
  }
}

/** Последняя стадия: таблеток — масса / средняя масса; выход; балк — партия полупродукта в карантине на промежуточном складе. */
function finish(db: ContentDb, s: PlantState, plan: PlantPlan, b: Batch, rec: StageRecord, notices: Notice[]) {
  const r = db.recipes[b.recipe];
  const tablet = (r.batch.mass * (b.truth.mass ?? P_ONE)) / (r.batch.units * P_ONE);
  const units = Math.floor(b.mass / tablet);
  b.units = units;
  if ((units * P_ONE) / r.batch.units < r.yield.alarm) deviate(s, notices, { kind: 'yield', batch: b.id, stage: rec.stage });
  const bulkRoom = plan.roomOf.bulk;
  const code = batchNo(b.code);
  const { lot } = createLot(db, s, {
    material: r.bulk,
    supplier: 'plant',
    qty: units,
    status: 'quarantine',
    where: () => ({ kind: 'room', id: bulkRoom }),
    exact: true,
    truth: { ...b.truth },
    unitType: 'unit.pallet.plastic',
    vendorLot: code,
  });
  lot.batch = b.id;
  b.bulk = lot.id;
  b.status = 'bulk';
  delete b.room;
  notices.push({ kind: 'batchBulk', batch: b.id, lot: lot.id });
}

/** После отвешивания: остаток начатой тары — обратно на склад, по партии за раз. */
function afterDispense(db: ContentDb, s: PlantState, b: Batch) {
  const kit = b.kitUnit ? s.units[b.kitUnit] : undefined;
  if (!kit) return;
  if (kit.items.length > 0) returnTask(db, s, kit, b.id);
  else {
    delete s.units[kit.id];
    delete b.kitUnit;
  }
}
