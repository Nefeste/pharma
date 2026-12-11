// Д2. Первый договор «Капсул»: от отдельного заказа и действующей линии до полной отгрузки.
import { describe, expect, test } from 'bun:test';
import { db } from '../../src/content';
import type { ContentDb } from '../../src/content/types';
import { DAY, HOUR } from '../../src/engine/core/calendar';
import { liveOf } from '../../src/engine/docs';
import { apply, newPlant } from '../../src/engine/engine';
import { firstDeliveryOf } from '../../src/engine/first-delivery';
import { check } from '../../src/engine/invariants';
import { mrpPlan } from '../../src/engine/plan/mrp';
import { planOf } from '../../src/engine/plant';
import { gapsOf } from '../../src/engine/project';
import { fromSave, toSave } from '../../src/engine/save';
import { createLot, findSlot } from '../../src/engine/stock';
import type { PlantState } from '../../src/engine/types';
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
    scenarios: { ...db.scenarios, [SC]: { ...c4, warm: 0, customers: [], batches: [], launched: ready ? [...c4.launched, FLU] : c4.launched, firstDelivery: { ...c4.firstDelivery!, cases: 4, days: 3 } } },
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
  while (!met() && s.t < end) apply(d, s, { kind: 'advance', seconds: HOUR });
  expect(met()).toBe(true);
  expect(check(d, s)).toEqual([]);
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
    expect(portfolioView(d, s).delivery).toMatchObject({ status: 'open', shipped: 2, cases: 4 });
    expect(lettersView(d, s).rows.find(r => r.id === 'let.c4.ready')?.go).toEqual({ thing: { kind: 'order', n: Number(id.slice(1)) } });
    s = fromSave(d, toSave(s));
    expect(record().delivery.order).toBe(id);
    s.lots[held].circulation = s.t;
    until(d, s, () => order().status === 'shipped');
    expect(Object.values(s.orders)).toHaveLength(1);
    expect(Object.values(s.shipments).map(sh => sh.orders)).toEqual([[id], [id]]);
    expect(record().closed).toBe(true);
    expect(portfolioView(d, s).delivery).toMatchObject({ status: 'done', shipped: 4 });
  }, 60_000);

  test('после срока очередь сохраняет остаток, результат отмечает позднюю полную поставку', () => {
    const d = base(true);
    const s = director(d);
    const contract = firstDeliveryOf(s)!;
    until(d, s, () => s.t > contract.delivery.due + DAY);
    const order = s.orders[contract.delivery.order!];
    expect(order.status).toBe('open');
    expect(portfolioView(d, s).delivery).toMatchObject({ status: 'overdue', shipped: 0 });
    cases(d, s, 4, true);
    until(d, s, () => order.status === 'late');
    expect(portfolioView(d, s).delivery).toMatchObject({ status: 'late', shipped: 4 });
  }, 60_000);
});
