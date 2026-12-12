// Д2. Первый договор «Капсул»: от отдельного заказа и действующей линии до полной отгрузки.
import { describe, expect, test } from 'bun:test';
import { db } from '../../src/content';
import type { ContentDb } from '../../src/content/types';
import { carryBlock, playerStart } from '../../src/engine/carry';
import { civilFromDays, DAY, daysFromCivil, HOUR } from '../../src/engine/core/calendar';
import { liveOf } from '../../src/engine/docs';
import { apply, newPlant } from '../../src/engine/engine';
import { deliveryDeadline, firstDeliveryOf } from '../../src/engine/first-delivery';
import { goalsNow } from '../../src/engine/goals';
import { check } from '../../src/engine/invariants';
import { newBatch } from '../../src/engine/mes';
import { mrpPlan } from '../../src/engine/plan/mrp';
import { planOf } from '../../src/engine/plant';
import { gapsOf } from '../../src/engine/project';
import { fromSave, toSave } from '../../src/engine/save';
import { createLot, findSlot } from '../../src/engine/stock';
import type { Notice, PlantState } from '../../src/engine/types';
import { lettersView } from '../../src/sim/letters';
import { portfolioView } from '../../src/sim/portfolio';

const SC = 'scn.c4';
const FLU = 'prd.fluconazole150';
const c4 = db.scenarios[SC];
const plant = db.plants[c4.plant];
const sku = db.skus[c4.firstDelivery!.sku];

function base(ready: boolean, scales = true): ContentDb {
  const layout = ready ? {
    ...plant,
    equipment: [...plant.equipment, { id: 'test-filler', type: 'eq.encapsulator', room: 'capsulation', at: [6350, 1650] as [number, number], turn: 0, place: 'TB-01.15', vendor: 'ven.ru' }],
    ipc: scales ? [...plant.ipc, { id: 'test-balance', type: 'inst.balance', room: 'capsulation', place: 'TB-01.16', vendor: 'ven.ru' }] : plant.ipc,
  } : plant;
  return {
    ...db,
    plants: { ...db.plants, [plant.id]: layout },
    scenarios: { ...db.scenarios, [SC]: { ...c4, warm: 0, customers: [], batches: [], goals: [], launched: ready ? [...c4.launched, FLU] : c4.launched, firstDelivery: { ...c4.firstDelivery!, cases: 4, days: 3 } } },
  };
}

function director(d: ContentDb): PlantState {
  const s = newPlant(d, { scenario: SC });
  apply(d, s, { kind: 'seat', seats: ['director'] });
  apply(d, s, { kind: 'mode', head: 'plan', mode: 'manual' });
  return s;
}

function cases(d: ContentDb, s: PlantState, n: number, circulation: boolean) {
  const plan = planOf(d, s.plan);
  const { lot } = createLot(d, s, {
    material: sku.fg, supplier: 'start', qty: n * sku.case.per, status: 'released',
    where: () => ({ kind: 'slot', id: findSlot(s, plan, 'storage', plan.byKind.shipping[0], 99)!.id }),
  });
  if (circulation) lot.circulation = s.t;
  return lot.id;
}

function until(d: ContentDb, s: PlantState, met: () => boolean, days = 7) {
  const end = s.t + days * DAY;
  const notes: Notice[] = [];
  while (!met() && s.t < end) notes.push(...apply(d, s, { kind: 'advance', seconds: HOUR }));
  expect(met()).toBe(true);
  expect(check(d, s)).toEqual([]);
  return notes;
}

describe('первый договор «Капсул»', () => {
  test('договор виден в письме и портфеле; до переноса технологии коммерческого заказа нет', () => {
    const d = base(false);
    const s = director(d);
    const contract = firstDeliveryOf(s)!;
    expect(portfolioView(d, s).delivery).toMatchObject({ status: 'preparing', cases: 4, shipped: 0, due: contract.delivery.due });
    expect(lettersView(d, s).rows[0].facts).toEqual({ customer: contract.party, due: contract.delivery.due });
    apply(d, s, { kind: 'project', op: 'start', product: FLU });
    apply(d, s, { kind: 'advance', seconds: DAY });
    expect(contract.delivery.order).toBeUndefined();
    expect(s.portfolio?.projects.P1?.stage).toBe('ready');
    const back = fromSave(d, toSave(s));
    expect(firstDeliveryOf(back)).toEqual(contract);
    expect(back.portfolio).toEqual(s.portfolio);
    const old = structuredClone(back);
    delete old.contracts[contract.id];
    const migrated = fromSave(d, toSave(old));
    expect(firstDeliveryOf(migrated)!.delivery.due).toBeGreaterThan(contract.delivery.due);
    expect(firstDeliveryOf(fromSave(d, toSave(migrated)))).toEqual(firstDeliveryOf(migrated));
  });

  test('на посту качества проект запускает коллега и заказывает отсутствующие машину и весы без повторов', () => {
    const d = base(false);
    const s = newPlant(d, { scenario: SC });
    apply(d, s, { kind: 'seat', seats: ['quality'] });
    until(d, s, () => s.plan.equipment.some(e => e.type === 'eq.encapsulator') && s.plan.ipc.some(e => e.room === 'capsulation' && e.type === 'inst.balance'));
    apply(d, s, { kind: 'advance', seconds: 2 * DAY });
    expect(Object.values(s.portfolio?.projects ?? {}).map(p => p.product)).toEqual([FLU]);
    expect(s.plan.equipment.filter(e => e.type === 'eq.encapsulator')).toHaveLength(1);
    expect(s.plan.ipc.filter(e => e.room === 'capsulation' && e.type === 'inst.balance')).toHaveLength(1);
    expect(firstDeliveryOf(s)?.delivery.order).toBeUndefined();
  }, 60_000);

  test('действующая позиция с машиной без весов ещё не даёт коммерческий заказ', () => {
    const d = base(true, false);
    const s = director(d);
    apply(d, s, { kind: 'advance', seconds: HOUR });
    expect(firstDeliveryOf(s)?.delivery.order).toBeUndefined();
    expect(gapsOf(d, s, FLU)).toContainEqual({ kind: 'unit', type: 'inst.balance', roomType: 'capsulation' });
  });

  test('новый срок из базы применяется к новому договору, а загрузка сохраняет согласованный срок', () => {
    const d = base(false);
    const old = base(false);
    old.scenarios[SC].firstDelivery!.days = 10;
    const saved = director(old);
    const due = firstDeliveryOf(saved)!.delivery.due;
    expect(firstDeliveryOf(fromSave(d, toSave(saved)))?.delivery.due).toBe(due);
    expect(firstDeliveryOf(director(d))!.delivery.due).toBeLessThan(due);
  });

  test('на посту производства коллега пристраивает капсульную комнату, сохраняя постройку игрока и одну смету', () => {
    const d = base(false);
    const c3 = d.scenarios['scn.c3'];
    const start = { date: civilFromDays(daysFromCivil(c4.start.date) - 2), hour: c4.start.hour };
    const short = { ...d, scenarios: { ...d.scenarios, [c3.id]: { ...c3, start, days: DAY, warm: 0 } } };
    let s = newPlant(short, { scenario: c3.id, seed: 1 });
    apply(short, s, { kind: 'seat', seats: ['director'] });
    expect(apply(short, s, { kind: 'site', op: { op: 'hull', rect: [59, 12, 12, 10] } })).toContainEqual(expect.objectContaining({ kind: 'site', ok: true }));
    expect(apply(short, s, { kind: 'site', op: { op: 'room', type: 'corridor.clean', rect: [59, 12, 12, 10], grade: 'D' } })).toContainEqual(expect.objectContaining({ kind: 'site', ok: true }));
    apply(short, s, { kind: 'site', op: { op: 'door', cell: [62, 12], len: 2, along: 'x', kind: 'double' } });
    apply(short, s, { kind: 'site', op: { op: 'done' } });
    const occupied = s.plan.rooms.find(r => r.id === 'corridor.clean-1')!;
    expect(occupied).toBeDefined();
    apply(short, s, { kind: 'advance', seconds: DAY });
    expect(apply(short, s, { kind: 'next' })).toContainEqual(expect.objectContaining({ kind: 'carried', to: SC, built: false, paid: expect.any(Number) }));
    expect(s.plan.rooms.some(r => r.type === 'capsulation')).toBe(false);
    apply(short, s, { kind: 'advance', seconds: playerStart(short, s) - s.t });
    apply(short, s, { kind: 'seat', seats: ['production'] });
    const before = s.cash.ledger.length;
    until(short, s, () => s.plan.rooms.some(r => r.type === 'capsulation'));
    const room = s.plan.rooms.find(r => r.type === 'capsulation')!.id;
    const built = portfolioView(short, s).delivery?.build!;
    expect(built).toBeDefined();
    expect(s.plan.rooms.find(r => r.id === occupied.id)).toEqual(occupied);
    expect(s.cash.ledger.slice(before).filter(e => e.item === 'build').reduce((sum, e) => sum - e.sum, 0)).toBe(built.cost);
    s = fromSave(short, toSave(s));
    until(short, s, () => s.plan.ipc.some(i => i.room === room && i.type === 'inst.balance'));
    expect(s.plan.rooms.filter(r => r.type === 'capsulation')).toHaveLength(1);
    expect(s.plan.equipment.filter(e => e.room === room && e.type === 'eq.encapsulator')).toHaveLength(1);
    expect(portfolioView(short, s).delivery?.build).toEqual(built);
  }, 60_000);

  test('потребность в кукурузном крахмале заказывают напрямую, хотя в таблетках он аналог', () => {
    const d = base(true);
    const s = director(d);
    const maize = 'mat.exc.starch-maize';
    const recipe = 'rcp.fluconazole150.wet.v1';
    for (const lot of Object.values(s.lots)) if (lot.material === maize) lot.status = 'rejected';
    apply(d, s, { kind: 'order', recipe, by: 'project' });
    const p = mrpPlan(liveOf(d, s.portfolio?.docs), s);
    expect(p.planned.some(o => o.material === maize && o.qty > 0)).toBe(true);
  });

  test('на посту производства планирование предлагает серию именно под договор и ждёт решения игрока', () => {
    const d = base(true);
    const s = newPlant(d, { scenario: SC });
    apply(d, s, { kind: 'seat', seats: ['production'] });
    const contract = firstDeliveryOf(s)!;
    const key = `delivery:${contract.id}`;
    until(d, s, () => s.heads.open[key] !== undefined);
    const order = contract.delivery.order;
    const hasBatch = () => Object.values(s.batches).some(b => b.for?.kind === 'order' && b.for.order === order);
    expect(hasBatch()).toBe(false);
    const n = s.heads.open[key];
    const view = portfolioView(d, s);
    expect(view.rows[0].product).toBe(FLU);
    expect(view.delivery?.planning).toEqual({ mode: 'advise', ask: n, active: 0, released: 0 });
    const saved = toSave(s);
    const delegated = fromSave(d, saved);
    apply(d, delegated, { kind: 'mode', head: 'plan', mode: 'auto' });
    expect(portfolioView(d, delegated).delivery?.planning).toEqual({ mode: 'auto', active: 0, released: 0 });
    const declined = fromSave(d, saved);
    apply(d, declined, { kind: 'decline', n });
    expect(portfolioView(d, declined).delivery?.planning).toEqual({ mode: 'advise', active: 0, released: 0 });
    apply(d, s, { kind: 'accept', n });
    expect(hasBatch()).toBe(true);
    expect(portfolioView(d, s).delivery).toMatchObject({ shipped: 0, planning: { active: 1, released: 0 } });
    expect(portfolioView(d, s).delivery?.planning?.ask).toBeUndefined();
    const batch = Object.values(s.batches).find(b => b.for?.kind === 'order' && b.for.order === order)!;
    batch.status = 'cancelled';
    expect(portfolioView(d, s).delivery?.planning?.active).toBe(0);
    batch.status = 'released';
    expect(portfolioView(d, s).delivery).toMatchObject({ shipped: 0, planning: { active: 0, released: 1 } });
  });

  test('два рейса, та же запись заказа после загрузки, только товар в обороте; досрочная полная поставка засчитана', () => {
    const d = base(true);
    let s = director(d);
    const valid = cases(d, s, 2, true);
    const held = cases(d, s, 2, false);
    const record = () => firstDeliveryOf(s)!;
    until(d, s, () => !!record().delivery.order);
    const id = record().delivery.order!;
    const order = () => s.orders[id];
    until(d, s, () => order().lines[0].shipped === 2);
    expect(order().status).toBe('open');
    expect(Object.values(s.shipments).flatMap(sh => sh.cases.map(c => c.lot))).toEqual([valid, valid]);
    expect(portfolioView(d, s).delivery).toMatchObject({ status: 'open', shipped: 2, cases: 4, reserved: 0 });
    expect(goalsNow(d, s)).toMatchObject({ ended: false, goals: [{ v: 2, met: false }] });
    expect(lettersView(d, s).rows.find(r => r.id === 'let.c4.ready')?.go).toEqual({ thing: { kind: 'order', n: Number(id.slice(1)) } });
    s = fromSave(d, toSave(s));
    expect(record().delivery.order).toBe(id);
    s.lots[held].circulation = s.t;
    const notes = until(d, s, () => order().status === 'shipped');
    expect(Object.values(s.orders)).toHaveLength(1);
    expect(Object.values(s.shipments).map(sh => sh.orders)).toEqual([[id], [id]]);
    expect(record().closed).toBe(true);
    expect(portfolioView(d, s).delivery).toMatchObject({ status: 'done', shipped: 4, reserved: 0, completed: s.shipments[order().shipment!].t });
    expect(portfolioView(d, s).delivery?.planning).toBeUndefined();
    const result = goalsNow(d, s);
    expect(result).toMatchObject({ ended: true, goals: [{ v: 4, met: true }] });
    expect(notes.filter(n => n.kind === 'scenarioEnd')).toHaveLength(1);
    const carried = fromSave(d, toSave(s));
    const deadline = deliveryDeadline(firstDeliveryOf(carried)!);
    const start = { date: civilFromDays(daysFromCivil(carried.start) + Math.floor(deadline / DAY) + 1), hour: 7 };
    d.scenarios['scn.c5'] = { ...d.scenarios['scn.c5'], start, warm: 0 };
    const next = apply(d, carried, { kind: 'next' }).find(n => n.kind === 'carried');
    expect(next?.to).toBe('scn.c5');
    expect(carried.story.inspectionStock).toBeUndefined();
    expect(carried.contracts[record().id]).toEqual(record());
    const between = apply(d, carried, { kind: 'advance', seconds: playerStart(d, carried) - carried.t });
    expect(between.some(n => n.kind === 'scenarioStart')).toBe(true);
    expect(carried.story.inspectionStock).toEqual({ from: carried.t, complete: true, checked: 0, mixups: [] });
    expect(between.some(n => n.kind === 'scenarioEnd')).toBe(false);
    expect(apply(d, s, { kind: 'advance', seconds: deliveryDeadline(record()) - s.t + HOUR }).some(n => n.kind === 'scenarioEnd')).toBe(false);
    expect(goalsNow(d, fromSave(d, toSave(s)))).toEqual(result);
  }, 60_000);

  test('после срока очередь сохраняет остаток, результат отмечает позднюю полную поставку', () => {
    const d = base(true);
    const s = director(d);
    const contract = firstDeliveryOf(s)!;
    expect(carryBlock(d, s)).toBe('notEnded');
    const notes = until(d, s, () => s.t >= deliveryDeadline(contract));
    const order = s.orders[contract.delivery.order!];
    expect(order.status).toBe('open');
    expect(portfolioView(d, s).delivery).toMatchObject({ status: 'overdue', shipped: 0 });
    expect(notes.filter(n => n.kind === 'scenarioEnd')).toHaveLength(1);
    expect(carryBlock(d, s)).toBeUndefined();
    const result = goalsNow(d, s);
    expect(result).toMatchObject({ ended: true, goals: [{ v: 0, met: false }] });
    cases(d, s, 4, true);
    const late = until(d, s, () => order.status === 'late');
    expect(portfolioView(d, s).delivery).toMatchObject({ status: 'late', shipped: 4, completed: s.shipments[order.shipment!].t });
    expect(portfolioView(d, s).delivery?.planning).toBeUndefined();
    expect(late.some(n => n.kind === 'scenarioEnd')).toBe(false);
    expect(goalsNow(d, fromSave(d, toSave(s)))).toEqual(result);
  }, 60_000);
});

test('OEE выбирает машину проекта, считает наладку, отказы и МОК в сроке и сохраняет итог', () => {
  const d = base(true);
  d.scenarios[SC].goals = c4.goals;
  const s = director(d);
  const from = playerStart(d, s);
  const deadline = deliveryDeadline(firstDeliveryOf(s)!);
  const progress = (x: PlantState) => goalsNow(d, x).goals.find(g => g.goal.kind === 'capsuleOee');
  expect(progress(s)).toEqual({ goal: { kind: 'capsuleOee', v: c4.goals[0].v, top: true }, met: false });
  const add = (id: string, unit: string, start: number, pass: boolean, project = false) => {
    const recipe = 'rcp.fluconazole150.wet.v1';
    const b = newBatch(d, s, id, recipe, start, 'test', sku.id);
    if (project) b.for = { kind: 'project', project: 'P1', role: 'trial' };
    const out = d.recipes[recipe].batch.mass / 10;
    b.records.push({
      stage: 'encap', room: 'capsulation', start, end: start + 2 * HOUR, people: [], equipment: [unit],
      params: {}, in: out, out, loss: 0, ipc: [{ test: 'test.ipc.capmass', t: start + HOUR, result: 10000, pass }],
      stops: [{ part: `${unit}/disc`, from: start + HOUR, to: start + 1.5 * HOUR }],
    });
    s.batches[id] = b;
  };
  add('B1001', 'test-filler', from - HOUR, false, true);
  add('B1002', 'second-filler', from + HOUR, false);
  add('B1003', 'test-filler', from + 3 * HOUR, true, true);
  add('B1004', 'test-filler', from + 6 * HOUR, false, true);
  add('B1005', 'test-filler', deadline - HOUR, true, true);
  s.t = deadline + DAY;
  const got = progress(s);
  expect(got).toMatchObject({ met: false, v: 1666, capsule: { machine: 'test-filler', a: 5000, p: 6666, q: 5000, setup: HOUR, downtime: HOUR } });
  expect(progress(fromSave(d, toSave(s)))).toEqual(got);
});
