// Д3. Сводка и журнал самоинспекции для окна. Ссылки разрешаются по текущему плану и номеру записи.
import type { ContentDb } from '../content/types';
import { liveOf } from '../engine/docs';
import { inspectionAreas, inspectionAt, inspectionEvidence, mayInspect, type Observation } from '../engine/inspection';
import type { PlantState } from '../engine/types';
import { thingOf } from './places';
import type { Thing } from './views';

function observationView(db: ContentDb, s: PlantState, row: Observation) {
  const numbered = (kind: 'person' | 'dev', id: string): Thing => ({ kind, n: Number(id.slice(1)) });
  switch (row.kind) {
    case 'training':
      return { ...row, thing: (s.people[row.id] || s.hiring.former[row.id]) ? numbered('person', row.id) : undefined };
    case 'assets':
      return { ...row, thing: s.assets[row.id]?.inv === row.inv ? thingOf(db, s, row.id) : undefined };
    case 'deviations':
      return { ...row, thing: s.deviations[row.id] ? numbered('dev', row.id) : undefined };
    case 'layout': {
      const i = s.plan.rooms.findIndex(r => r.id === row.room);
      return { ...row, thing: i >= 0 ? { kind: 'room', i } as const : undefined };
    }
  }
}

export type ObservationView = ReturnType<typeof observationView>;

export function inspectionView(base: ContentDb, s: PlantState, withJournal = false) {
  const at = inspectionAt(base, s);
  if (at === undefined) return undefined;
  const db = liveOf(base, s.portfolio?.docs);
  const rows = inspectionEvidence(db, s).map(o => observationView(db, s, o));
  const walk = withJournal ? {
    areas: inspectionAreas(s),
    allowed: mayInspect(s),
    journal: (s.story.inspections ?? []).map(entry => ({
      ...entry,
      stops: entry.stops.map(stop => ({
        ...stop,
        check: stop.check && 'observations' in stop.check
          ? { at: stop.check.at, observations: stop.check.observations.map(o => observationView(db, s, o)) }
          : stop.check,
      })),
    })),
  } : undefined;
  return {
    at,
    training: rows.filter(o => o.kind === 'training'),
    assets: rows.filter(o => o.kind === 'assets'),
    deviations: rows.filter(o => o.kind === 'deviations'),
    layout: rows.filter(o => o.kind === 'layout'),
    ...(walk ? { walk } : {}),
  };
}
