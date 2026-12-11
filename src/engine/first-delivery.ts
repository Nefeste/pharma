// Разовая поставка кампании (Д2). Договор виден со старта, коммерческий заказ появляется после ввода продукта и готовности
// завода. Выпуск, резерв, отгрузка и расчёты идут обычными путями движка.
import type { ContentDb, Id } from '../content/types';
import { lineUnfit } from './assets';
import { commit } from './build';
import { buildCapsuleRoom } from './capsule-wing';
import { playerStart } from './carry';
import { schedule } from './core/agenda';
import { addWorkdays, DAY, daysFromCivil, HOUR, isWorkday, momentOf, workdayOnOrAfter } from './core/calendar';
import { liveOf } from './docs';
import { equipCommand, type EquipOp } from './equip';
import { addDemand } from './forecast';
import { modeOf, moot, propose } from './heads';
import { TRUCK_HOUR } from './market';
import { placeOrder as placeBatch } from './mes';
import { ctrNo } from './partners';
import { positionOf } from './planner';
import { gapsOf, isProject, projectCommand, recipeOf } from './project';
import { held } from './seats';
import { downOf, roomDown } from './site/down';
import { editPlan } from './site/edit';
import { footError } from './site/units';
import { containersByLot, nextId } from './stock';
import type { Contract, Notice, Order, PlantState } from './types';
import { calOf } from './workdays';

type DeliveryContract = Contract & { delivery: NonNullable<Contract['delivery']> };

export function firstDeliveryOf(s: PlantState): DeliveryContract | undefined {
  return Object.values(s.contracts).find((c): c is DeliveryContract => c.delivery?.scenario === s.scenario);
}

export function startFirstDelivery(db: ContentDb, s: PlantState): DeliveryContract | undefined {
  const sc = db.scenarios[s.scenario];
  const cfg = sc?.firstDelivery;
  if (!cfg) return undefined;
  const start = playerStart(db, s);
  if (s.t < start) return undefined;
  const existing = firstDeliveryOf(s);
  if (existing) return existing;
  // Старое сохранение могло дойти дальше старта сценария до появления договора.
  const from = momentOf(s.start, s.t).day;
  const to = workdayOnOrAfter(calOf(db, s), from + cfg.days);
  const due = (to - daysFromCivil(s.start)) * DAY + TRUCK_HOUR;
  const id = ctrNo((s.next.ctr = (s.next.ctr ?? sc.partners.ctr - 1) + 1));
  const c: DeliveryContract = { id, party: cfg.customer, kind: 'supply', from, to, lines: [], delivery: { scenario: sc.id, sku: cfg.sku, cases: cfg.cases, due } };
  s.contracts[id] = c;
  scheduleDeliveryEnd(s, c);
  return c;
}

/** Окончание договорного дня. Склад считает поставку в этот день своевременной. */
export const deliveryDeadline = (c: DeliveryContract) => (Math.floor(c.delivery.due / DAY) + 1) * DAY;

export function deliveryCompletedAt(s: PlantState, c: DeliveryContract): number | undefined {
  const o = c.delivery.order ? s.orders[c.delivery.order] : undefined;
  return o?.status === 'shipped' && o.shipment ? s.shipments[o.shipment]?.t : undefined;
}

/** При загрузке старого договора поставить конец, если он ещё впереди. */
export function scheduleDeliveryEnd(s: PlantState, c: DeliveryContract) {
  const end = deliveryDeadline(c);
  if (s.t < end && deliveryCompletedAt(s, c) === undefined && !s.agenda.heap.some(x => x.t === end && x.e.kind === 'scenarioEnd')) {
    schedule(s.agenda, end, { kind: 'scenarioEnd' });
  }
}

function openOrder(db: ContentDb, s: PlantState, c: DeliveryContract): Order {
  const { sku, cases, due } = c.delivery;
  const day = momentOf(s.start, s.t).day;
  const o: Order = {
    id: nextId(s, 'O'),
    customer: c.party,
    lines: [{ sku, cases, reserved: 0, shipped: 0 }],
    placed: s.t,
    due,
    minShelf: db.customers[c.party].minShelf,
    status: 'open',
    cases: [],
    units: [],
    delivery: { contract: c.id, pickup: addWorkdays(calOf(db, s), day, 1) },
  };
  c.delivery.order = o.id;
  s.orders[o.id] = o;
  addDemand(s, sku, cases);
  return o;
}

/** Годный след машины в уже построенной комнате. Прибор МОК отдельного следа не требует. */
function buyOp(db: ContentDb, s: PlantState, type: Id, room: PlantState['plan']['rooms'][number], vendor: Id, plan = s.plan): EquipOp | undefined {
  const b = db.scenarios[s.scenario].build;
  if (!b) return undefined;
  if (!db.equipment[type]) return { op: 'buy', type, room: room.id, vendor };
  const [left, top, width, depth] = room.rect;
  for (let z = top + 150; z < top + depth - 100; z += 100) {
    for (let x = left + 150; x < left + width - 100; x += 100) {
      const at: [number, number] = [x, z];
      if (footError(db, plan, type, room.id, at, 0)) continue;
      if (editPlan(db, b, plan, { op: 'unit', type, room: room.id, at, vendor }, {}).ok) return { op: 'buy', type, room: room.id, at, vendor };
    }
  }
  return undefined;
}

/** Коллега заказывает только отсутствующую вещь. Монтаж и повторную квалификацию ведут обычные правила. */
function orderEquipment(db: ContentDb, s: PlantState, product: Id, vendor: Id, notices: Notice[]) {
  for (const gap of gapsOf(db, s, product)) {
    if (gap.kind !== 'unit') continue;
    for (const room of s.plan.rooms) {
      const why = downOf(db, s).rooms.get(room.id);
      if (room.type !== gap.roomType || (why && !(why.code === 'red' && why.error.code === 'need'))) continue;
      if ([...s.plan.equipment, ...s.plan.ipc].some(u => u.room === room.id && u.type === gap.type)) continue;
      const op = buyOp(db, s, gap.type, room, vendor);
      if (!op) continue;
      equipCommand(db, s, { kind: 'equip', op, by: 'head:tech' }, notices, plan => commit(db, s, plan));
      return;
    }
  }
}

/** Отдельный заказ не возникает, пока действующая позиция и её квалифицированная линия не готовы. */
export function deliveryHour(base: ContentDb, s: PlantState, notices: Notice[]) {
  const c = startFirstDelivery(base, s);
  if (!c) return;
  const key = `delivery:${c.id}`;
  if (c.closed) return moot(s, key);
  const db = liveOf(base, s.portfolio?.docs);
  const sku = db.skus[c.delivery.sku];
  const now = momentOf(s.start, s.t);
  const director = held(s)?.includes('director');
  const workday = isWorkday(calOf(db, s), now.day);
  if (!director && workday && now.sec === 9 * HOUR) {
    if (isProject(db, s, sku.product) && !Object.values(s.portfolio?.projects ?? {}).some(p => p.product === sku.product)) {
      projectCommand(db, s, { kind: 'project', op: 'start', product: sku.product, by: 'head:tech' }, notices);
    }
    const vendor = Object.values(db.vendors).find(v => v.region === 'ru')?.id;
    if (vendor) {
      buildCapsuleRoom(db, s, notices, c.id, (plan, room) => buyOp(db, s, 'eq.encapsulator', room, vendor, plan) !== undefined);
      orderEquipment(db, s, sku.product, vendor, notices);
    }
  }
  if (isProject(db, s, sku.product) || sku.doc.from > now.day || gapsOf(db, s, sku.product).length > 0) return;
  if (!s.plan.lines.some(line => !roomDown(db, s, line.room) && !lineUnfit(db, s, line.id))) return;
  const o = c.delivery.order ? s.orders[c.delivery.order] : openOrder(db, s, c);
  const mode = modeOf(s, 'plan');
  if (o?.status !== 'open' || !o.delivery || !workday || now.sec !== 10 * HOUR || mode === 'manual') return;
  // Старый товар с недостаточным остаточным сроком не заменяет новую серию под этот договор.
  const byLot = containersByLot(s);
  const fullShelf = Math.floor(db.materials[sku.fg].shelf * 36525 / 1200);
  const minLeft = Math.ceil(o.minShelf * fullShelf / 10_000);
  for (const l of Object.values(s.lots)) if (l.material === sku.fg && l.expiry - o.delivery.pickup < minLeft) byLot.delete(l.id);
  if (positionOf(db, s, sku.id, 1, byLot).cases >= 0) return moot(s, key);
  const recipe = recipeOf(db, sku.product);
  if (!recipe) return;
  const cmd = { kind: 'order' as const, recipe, sku: sku.id, for: o.id };
  if (mode === 'advise') {
    return propose(s, 'plan', key, cmd, { kind: 'order', recipe, sku: sku.id, notBefore: s.t, due: o.due, for: { kind: 'order', order: o.id } }, notices);
  }
  placeBatch(db, s, { ...cmd, by: 'head:plan' }, notices);
}
