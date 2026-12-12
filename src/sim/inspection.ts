// Д3. Сводка и журнал самоинспекции для окна. Ссылки разрешаются по текущему плану и номеру записи.
import type { ContentDb } from '../content/types';
import { dueWork } from '../engine/assets';
import { DAY, daysFromCivil } from '../engine/core/calendar';
import { liveOf } from '../engine/docs';
import { dueOf } from '../engine/devclass';
import { modeOf } from '../engine/heads';
import { recordOf } from '../engine/journal';
import { zonePlaces, zoneUnits } from '../engine/waste';
import { inspectionPlan } from '../engine/inspection-result';
import { inspectionAreas, inspectionAt, inspectionEvidence, inspectionHold, mayInspect, roleQueue, studyChoices, type Observation } from '../engine/inspection';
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
  const visit = s.inspectionVisit;
  const mapFindings = (items: NonNullable<typeof visit>['initial']) =>
    items.map(f => ({ cls: f.cls, row: observationView(db, s, f.row) }));
  const plan = inspectionPlan(db, s);
  const official = visit && {
    end: plan.end,
    critical: plan.critical,
    actions: plan.actions.map(f => ({
      row: observationView(db, s, f.row), cls: f.cls, due: f.due, late: f.due <= s.t,
    })),
    started: visit.started, finish: visit.finish, initial: mapFindings(visit.initial),
    reports: visit.reports.map(r => ({ at: r.at, findings: mapFindings(r.findings) })),
    hold: inspectionHold(s), waiting: visit.waiting.length, allowed: mayInspect(s),
  };
  // Первая будущая дата из известных записей. Прогноз не записывается в замечания.
  const next = !visit ? Object.values(s.assets).flatMap(a => {
    const due = !a.path && dueWork(db, a);
    if (!due || !Number.isFinite(due.until)) return [];
    const expires = (due.until + 1 - daysFromCivil(s.start)) * DAY;
    if (expires <= s.t || expires > at) return [];
    const thing = thingOf(db, s, a.id);
    if (!thing) return [];
    return [{ expires, work: due.work, inv: a.inv, type: a.type, family: a.family,
      booked: a.visit?.at, thing }];
  }).sort((a, b) => a.expires - b.expires || a.inv - b.inv)[0] : undefined;
  const transfers = withJournal ? Object.values(s.tasks).filter(t =>
    t.kind === 'move' && t.toKind === 'rejected' && t.lot && s.lots[t.lot]?.status === 'rejected').length : 0;
  const disposal = transfers ? { transfers, occupied: zoneUnits(db, s).length, places: zonePlaces(db, s) } : undefined;
  const qa = withJournal && mayInspect(s) ? {
    mode: modeOf(s, 'qa'),
    next: Object.values(s.heads.open).flatMap(n => {
      const cmd = recordOf(s, n)?.ask?.cmd;
      if (cmd?.kind !== 'assess') return [];
      const d = s.deviations[cmd.deviation];
      return d?.status === 'open' ? [{ n, id: d.id, due: dueOf(db, s, d) }] : [];
    }).sort((a, b) => a.due - b.due || a.n - b.n)[0],
  } : undefined;
  const prep = withJournal ? {
    check: db.scenarios[s.scenario].training.check,
    choices: studyChoices(db, s).map(row => {
      const task = s.people[row.person].task;
      const queue = roleQueue(s, row.person).filter(t => t.id !== row.queued);
      return { ...row, doing: task ? s.tasks[task]?.kind : undefined, waiting: queue[0]?.kind, count: queue.length,
        scheduled: row.until - db.scenarios[s.scenario].training.ahead };
    }),
    orders: (s.story.inspectionStudies ?? []).map(({ jobs, ...order }) => {
      const task = s.tasks[order.task];
      return { ...order, total: jobs.length, remaining: order.result?.remaining ?? jobs.filter(id => s.tasks[id]).length, current: task?.kind, busy: task?.state === 'busy' };
    }).reverse(),
  } : undefined;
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
    at, official, next, prep, qa, disposal, stock: s.story.inspectionStock,
    training: rows.filter(o => o.kind === 'training'),
    assets: rows.filter(o => o.kind === 'assets'),
    deviations: rows.filter(o => o.kind === 'deviations'),
    layout: rows.filter(o => o.kind === 'layout'),
    ...(walk ? { walk } : {}),
  };
}
