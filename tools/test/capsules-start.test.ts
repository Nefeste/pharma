// Д2, шаг 1 (docs/specs/2026-11-fill.md): отдельный старт и переход с завода игрока.
import { describe, expect, test } from 'bun:test';
import { db } from '../../src/content';
import { playerStart } from '../../src/engine/carry';
import { driftFixed } from '../../src/engine/chronic';
import { HOUR } from '../../src/engine/core/calendar';
import { apply, newPlant } from '../../src/engine/engine';
import { fromSave, toSave } from '../../src/engine/save';
import { siteErrors } from '../../src/engine/site/checks';
import { goalsView } from '../../src/sim/goals';
import { lettersView } from '../../src/sim/letters';

const scenario = db.scenarios['scn.c4'];
const template = db.plants[scenario.plant];

function ended(plan = db.plants['plant.c3']) {
  const prev = db.scenarios['scn.c3'];
  const source = { ...db, plants: { ...db.plants, [prev.plant]: plan } };
  const state = newPlant(source, { scenario: prev.id });
  state.t = playerStart(source, state) + prev.days!;
  apply(source, state, { kind: 'seat', seats: ['director'] });
  return state;
}

function headsToCapsules(state: ReturnType<typeof ended>) {
  expect(goalsView(db, state).next).toEqual({ id: 'scn.c4' });
  const result = apply(db, state, { kind: 'next' }).find(n => n.kind === 'carried');
  if (!result) throw new Error('Сценарий не сменился');
  expect(result.to).toBe('scn.c4');
  expect(result.start).toBeGreaterThan(state.t);
  return result;
}

describe('Д2. Начало «Капсул»', () => {
  test('чистый старт даёт помещение, доступные посты и письмо, которое ведёт в «Портфель»', () => {
    const state = newPlant(db, { scenario: 'scn.c4' });
    expect(scenario.seats).toEqual(['director', 'production', 'quality']);
    expect(state.rooms.capsulation?.status).toBe('clean');
    expect(state.plan.equipment.some(e => e.type === 'eq.encapsulator')).toBe(false);
    expect(state.chronic).toBeUndefined();
    expect(siteErrors(db, state.plan)).toContainEqual({ code: 'need', room: 'capsulation', type: 'eq.encapsulator' });
    expect(lettersView(db, state).rows[0]).toMatchObject({ id: 'let.c4.start', from: 'customer', go: { panel: 'portfolio' } });
    apply(db, state, { kind: 'letter', op: 'seen', what: 'portfolio' });
    expect(lettersView(db, state).rows[0].end?.how).toBe('done');
    apply(db, state, { kind: 'seat', seats: ['director'] });
    expect(apply(db, state, { kind: 'equip', op: { op: 'buy', type: 'eq.encapsulator', vendor: 'ven.ru', room: 'capsulation', at: [6350, 1650] } }))
      .toContainEqual(expect.objectContaining({ kind: 'equip', ok: true }));
    expect(Object.values(state.assets).find(a => a.type === 'eq.encapsulator')?.path?.step).toBe('ordered');
  });

  test('переход добавляет только помещение; сохраняет завод и нерешённую причину', () => {
    const state = ended();
    const previous = state.plan;
    const people = Object.keys(state.people);
    state.chronic = { ...state.chronic!, root: 'api' };
    const result = headsToCapsules(state);
    expect(result.built).toBe(true);
    expect(state.story.campaign?.from).toEqual(['scn.c3']);
    expect(state.plan.rooms.slice(0, previous.rooms.length)).toEqual(previous.rooms);
    expect(state.plan.rooms.slice(previous.rooms.length).map(r => r.type)).toEqual(['capsulation']);
    expect(state.plan.equipment).toEqual(previous.equipment);
    expect(Object.keys(state.people)).toEqual(people);
    const loaded = fromSave(db, toSave(state));
    expect(loaded.chronic).toEqual(state.chronic);
    driftFixed(db, loaded, 'mkr.api-ibu');
    expect(loaded.chronic?.fixed).toBe(loaded.t);
    expect(loaded.plan).toEqual(state.plan);
    expect(loaded.cash.ledger).toEqual(state.cash.ledger);
    expect(apply(db, loaded, { kind: 'next' })).not.toContainEqual(expect.objectContaining({ kind: 'carried' }));
  });

  test('переход сохраняет свою капсульную комнату и запись квалификации', () => {
    const oldRoom = template.rooms.find(r => r.type === 'capsulation')!;
    const room = 'capsulation-player';
    const thing = 'encapsulator-player';
    const plan = {
      ...template,
      rooms: template.rooms.map(r => r.id === oldRoom.id ? { ...r, id: room } : r),
      areas: template.areas.map(a => ({ ...a, rooms: a.rooms.map(id => id === oldRoom.id ? room : id) })),
      equipment: [...template.equipment, { id: thing, type: 'eq.encapsulator', room, at: [6350, 1650] as [number, number], turn: 0, place: 'TB-01.15', vendor: 'ven.ru' }],
    };
    const state = ended(plan);
    const qualification = state.assets[thing].recs.find(r => r.work === 'qual');
    if (!qualification) throw new Error('У машины нет записи квалификации');
    const result = headsToCapsules(state);
    expect(result.built).toBe(false);
    expect(result.paid).toBe(0);
    expect(state.plan.rooms.filter(r => r.type === 'capsulation').map(r => r.id)).toEqual([room]);
    expect(state.assets[thing].recs).toContainEqual(qualification);
  });

  test('занятое место сохраняется; смета выдана сверх стартовой кассы один раз', () => {
    const occupied = template.rooms.find(r => r.type === 'capsulation')!;
    const other = 'player-corridor';
    const plan = {
      ...template,
      // Корпус и уже поставленная дверь остаются у игрока.
      rooms: template.rooms.map(r => r === occupied ? { id: other, type: 'corridor.clean', rect: r.rect, grade: r.grade, vehicles: false, floor: r.floor } : r),
      areas: template.areas.map(a => ({ ...a, rooms: a.rooms.filter(id => id !== occupied.id) })),
    };
    const state = ended(plan);
    const old = state.plan;
    state.cash.balance = 0;
    const result = headsToCapsules(state);
    expect(result.built).toBe(false);
    expect(result.paid).toBeGreaterThan(0);
    expect(state.plan).toBe(old);
    expect(state.cash.balance).toBe(scenario.cash + result.paid);
    const loaded = fromSave(db, toSave(state));
    expect(loaded.cash.ledger.filter(x => x.item === 'grant' && x.ref === 'build').map(x => x.sum)).toEqual([result.paid]);
    expect(loaded.plan.rooms.find(r => r.id === other)).toBeDefined();
    expect(result.start - state.t).toBeGreaterThan(HOUR);
  });
});
