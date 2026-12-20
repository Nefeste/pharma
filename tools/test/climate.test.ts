import { expect, test } from 'bun:test';
import { db } from '../../src/content';
import { baseLoad } from '../../src/engine/cash';
import { CLIMATE_STEP as tick, climateStep, initial, outside } from '../../src/engine/climate';
import { HOUR } from '../../src/engine/core/calendar';
import { apply, newPlant } from '../../src/engine/engine';
import { check } from '../../src/engine/invariants';
import { assessBlock, linkedTests } from '../../src/engine/qa';
import { fromSave, toSave } from '../../src/engine/save';
import type { PlantState } from '../../src/engine/types';
import { devCard } from '../../src/sim/devs';
import { meetingRooms } from '../../src/sim/environment';
import { shiftView } from '../../src/sim/shift';

const advance = (s: PlantState, seconds: number) => apply(db, s, { kind: 'advance', seconds });
const eco = (s: PlantState, room: string, on = true) => apply(db, s, { kind: 'ventilation', room, eco: on });
const start = () => {
  const s = newPlant(db, { scenario: 'scn.c1' });
  s.seats = [{ seat: 'director', from: s.t }];
  advance(s, HOUR);
  return s;
};

test('границы включены, прогрев, влага при мойке и падение перепада независимы', () => {
  expect(outside({ temp10: 180, humidity: 55, pressure: 10 })).toEqual([]);
  expect(outside({ temp10: 240, humidity: 35, pressure: 20 })).toEqual([]);
  expect(outside({ temp10: 179, humidity: 34, pressure: 21 })).toEqual(['temp10', 'humidity', 'pressure']);
  const wet = climateStep({ ...initial, humidity: 52 }, 'clean', true, 8);
  expect(outside(wet)).toEqual(['humidity']);
  expect(outside(climateStep(initial, 'work', true, 9))).toEqual([]);
  expect(outside(climateStep({ ...initial, pressure: 10 }, 'work', true, 9))).toEqual(['pressure']);
  expect(outside(climateStep(initial, 'work', false, 13, 88))).toEqual(['temp10']);
  expect(climateStep(initial, 'free', false, 21).temp10).toBeLessThan(initial.temp10);
});

test('экономия только на выбранной комнате и только за фактическое время, контроль поста', () => {
  const s = start();
  const watts = baseLoad(db, s);
  const other = structuredClone(s.rooms.compression.climate);
  expect(eco(s, 'office')[0].kind).toBe('refused');
  s.seats![0].seat = 'quality';
  expect(eco(s, 'packaging')[0]).toMatchObject({ why: 'notYours' });
  s.seats![0].seat = 'director';
  expect(eco(s, 'packaging')).toEqual([]);
  expect(baseLoad(db, s)).toBe(watts - 6600);
  expect(s.rooms.compression.climate).toEqual(other);
  const copy = fromSave(db, toSave(s));
  advance(s, tick);
  advance(copy, 1);
  advance(copy, tick - 1);
  expect(toSave(copy)).toEqual(toSave(s));
  expect(eco(s, 'packaging', false)).toEqual([]);
  expect(baseLoad(db, s)).toBe(watts);
  expect(s.cash.energy.at).toBe(s.t);
  advance(s, tick * 3);
  const room = shiftView(db, s).lines[0].room!;
  expect(room.climate?.trend.at(-1)).toEqual({ at: s.t });
  expect(room.climate).not.toHaveProperty('value');
  expect(eco(s, 'packaging')[0].kind).toBe('refused');
  expect(s.lines['line-1'].environment).toBeUndefined();
}, 60000);

test('схема 63, влажность при уборке не портит следующую серию, два события на одной планёрке', async () => {
  const s = fromSave(db, await Bun.file(new URL('./fixtures/save-v63.json', import.meta.url)).text());
  expect(s.rooms.packaging.climate?.eco).toBe(true);
  advance(s, 2 * tick);
  const line = s.lines['line-1'];
  const wet = line.environment!;
  expect(wet.dev).toBeUndefined();
  expect(outside(s.rooms.packaging.climate!.value)).toEqual(['humidity']);
  expect(s.rooms.packaging.climate?.eco).toBeUndefined();
  expect(eco(s, 'packaging')[0].kind).toBe('refused');
  advance(s, 2 * HOUR);
  expect(wet.restored).toBeUndefined();
  advance(s, tick);
  expect(wet.restored).toBe(s.t);
  advance(s, 21 * HOUR);
  const rows = meetingRooms(s, s.t);
  expect(rows).toHaveLength(2);
  expect(rows.map(r => outside(r.sample!))).toEqual([['humidity'], ['temp10']]);
  expect(rows[0].dev).toBeUndefined();
  expect(rows[1].dev).toBeDefined();
  expect(check(db, s)).toEqual([]);
}, 90000);

test('падение перепада во время стадии связано с серией и испытаниями, после восстановления нужна оценка', () => {
  const s = start();
  expect(eco(s, 'dispensing')).toEqual([]);
  advance(s, 6 * tick);
  const c = s.rooms.dispensing.climate!;
  const d = s.deviations[c.hold!.dev!];
  expect(d.stage).toBe('dispense');
  expect(d.batch).toBe(s.rooms.dispensing.batch);
  expect(outside(d.climate!.sample)).toEqual(['pressure']);
  expect(assessBlock(s, d)).toBe('roomBlocked');
  expect(linkedTests(db, s, d).some(r => !r.done)).toBe(true);
  advance(s, 2 * HOUR);
  expect(c.hold).toBeUndefined();
  expect(d.status).toBe('open');
  expect(d.climate?.restored).toBe(s.t);
  expect(assessBlock(s, d)).toBe('bulkPending');
  advance(s, 2 * HOUR);
  expect(c.trend).toHaveLength(12);
  expect(devCard(db, s, Number(d.id.slice(1)))?.environment?.sample.pressure).toBe(9);
  expect(check(db, s)).toEqual([]);
}, 60000);
