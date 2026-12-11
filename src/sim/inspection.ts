// Д3. Подготовка к инспекции из действующих записей завода.
import type { ContentDb } from '../content/types';
import { WORKS, valid } from '../engine/assets';
import { playerStart } from '../engine/carry';
import { addMonths, DAY, daysFromCivil, momentOf, workdayOnOrAfter } from '../engine/core/calendar';
import { dueOf } from '../engine/devclass';
import { liveOf } from '../engine/docs';
import { classOf } from '../engine/places';
import { knows, rowsOf } from '../engine/quals';
import { type SiteError } from '../engine/site/checks';
import { errorsOf, thingRoom } from '../engine/site/edit';
import type { PlantState } from '../engine/types';
import { calOf } from '../engine/workdays';
import type { Thing } from './views';

export function inspectionAt(db: ContentDb, s: Pick<PlantState, 'start' | 'scenario'>): number | undefined {
  const plan = db.scenarios[s.scenario].inspection;
  if (!plan) return undefined;
  const start = momentOf(s.start, playerStart(db, s)).day;
  const day = workdayOnOrAfter(calOf(db, s), addMonths(start, plan.months));
  return (day - daysFromCivil(s.start)) * DAY;
}

function assetTarget(s: PlantState, id: string): Thing | undefined {
  const i = s.plan.equipment.findIndex(e => e.id === id);
  if (i >= 0) return { kind: 'equipment', i };
  const line = s.plan.lines.findIndex(l => l.machines.some(m => m.id === id));
  if (line >= 0) return { kind: 'machine', line, k: s.plan.lines[line].machines.findIndex(m => m.id === id) };
  return undefined;
}

type Layout = Extract<SiteError, { code: 'washDoors' | 'oneAirlock' | 'amenity' | 'rejectedShared' }>;

function layoutTarget(db: ContentDb, s: PlantState, finding: Layout): Thing | undefined {
  const i = finding.code === 'rejectedShared' ? thingRoom(db, s.plan, 'zone', finding.zone) : s.plan.rooms.findIndex(r => r.id === finding.room);
  return i >= 0 ? { kind: 'room', i } : undefined;
}

export function inspectionView(base: ContentDb, s: PlantState) {
  const at = inspectionAt(base, s);
  if (at === undefined) return undefined;
  const db = liveOf(base, s.portfolio?.docs);
  const day = momentOf(s.start, s.t).day;
  const training = Object.values(s.people).flatMap(p => {
    const docs = rowsOf(db, p).filter(code => !knows(db, p, code, day));
    return docs.length > 0 ? [{ tab: p.tab, role: p.role, docs, thing: { kind: 'person', n: Number(p.id.slice(1)) } as const }] : [];
  });
  const assets = Object.values(s.assets).filter(a => !a.path).flatMap(a => {
    const cls = classOf(db, a);
    const missing = WORKS.filter(work => cls[work] && !valid(a, work, day));
    return missing.length > 0 ? [{ type: a.type, family: a.family, inv: a.inv, missing, thing: assetTarget(s, a.id) }] : [];
  });
  const deviations = Object.values(s.deviations).flatMap(d => {
    const due = dueOf(db, s, d);
    return d.status === 'open' && due <= s.t ? [{ id: d.id, due, thing: { kind: 'dev', n: Number(d.id.slice(1)) } as const }] : [];
  });
  const layout = errorsOf(db, s.plan).flatMap(e => {
    switch (e.code) {
      case 'amenity':
      case 'washDoors':
      case 'oneAirlock':
      case 'rejectedShared':
        return [{ code: e.code, ref: e.code === 'rejectedShared' ? e.zone : e.room, thing: layoutTarget(db, s, e) }];
      default:
        return [];
    }
  });
  return { at, training, assets, deviations, layout };
}
