// Д3. Свои записи завода и маршрут самоинспекции. И сводка, и обход читают один набор оснований.
import type { ContentDb, DevClass, Text } from '../content/types';
import { WORKS, valid } from './assets';
import { playerStart } from './carry';
import { schedule } from './core/agenda';
import { addMonths, DAY, daysFromCivil, momentOf, workdayOnOrAfter } from './core/calendar';
import { inspectionPlan } from './inspection-result';
import { dueOf } from './devclass';
import { accessOf, fieldTo, route } from './nav';
import { classOf, placesOf, roomAt } from './places';
import { planOf, travel, type PlantPlan, type Point } from './plant';
import { inForce } from './docs';
import { resort } from './tasks';
import { assignStudy, codeOfRev, FIRST_STUDY } from './train';
import { knows, learnable, learnRec, rowsOf } from './quals';
import { DEPT_SEAT, held } from './seats';
import type { SiteError } from './site/checks';
import { errorsOf, thingRoom } from './site/edit';
import { WALK } from './staff';
import type { AssetFamily, Notice, PlantEvent, PlantState, Refusal } from './types';
import { calOf } from './workdays';

export const VISIT_DURATION = 2 * DAY;
export const INSPECTION_COMMON = 'common';

type Layout = Extract<SiteError, { code: 'washDoors' | 'oneAirlock' | 'amenity' | 'rejectedShared' }>;
export type Observation = (
  | { kind: 'training'; id: string; tab: number; role: string; docs: string[] }
  | { kind: 'assets'; id: string; type: string; family: AssetFamily; inv: number; missing: typeof WORKS[number][] }
  | { kind: 'deviations'; id: string; due: number }
  | { kind: 'layout'; code: Layout['code']; ref: string; room?: string }
) & { area: string };

interface Stop {
  area: string;
  /** Снимок названия участка на случай последующей перестройки; для общих записей используется строка окна. */
  name?: Text;
  check?: { at: number; observations: Observation[] } | { at: number; unreachable: true };
}

export interface SelfInspection {
  id: number;
  started: number;
  stops: Stop[];
  room?: string;
  end?: { at: number; interrupted?: true };
}

export type SelfInspectionCommand = { kind: 'selfInspection' } & (
  | { op: 'prepare'; person: string; code: string; rev: string; until: number; first: boolean; queued?: string }
  | { op: 'repeat'; report: number }
  | { op: 'start'; areas: string[] }
  | { op: 'visit'; id: number; area: string }
  | { op: 'stop'; id: number }
);

export function inspectionAt(db: ContentDb, s: Pick<PlantState, 'start' | 'scenario'>): number | undefined {
  const plan = db.scenarios[s.scenario].inspection;
  if (!plan) return undefined;
  const start = momentOf(s.start, playerStart(db, s)).day;
  const day = workdayOnOrAfter(calOf(db, s), addMonths(start, plan.months));
  return (day - daysFromCivil(s.start)) * DAY;
}

export function inspectionEvidence(db: ContentDb, s: PlantState): Observation[] {
  const day = momentOf(s.start, s.t).day;
  const plan = planOf(db, s.plan);
  const places = placesOf(s.plan);
  const area = (room: string | undefined) => (room ? places.areaOf[room] : undefined) ?? INSPECTION_COMMON;
  const found: Observation[] = [];
  for (const p of Object.values(s.people)) {
    const docs = rowsOf(db, p).filter(code => !knows(db, p, code, day));
    if (docs.length === 0) continue;
    const post = plan.posts[p.role];
    found.push({ kind: 'training', id: p.id, tab: p.tab, role: p.role, docs, area: area(post && roomAt(s.plan, post.x, post.z)) });
  }
  for (const a of Object.values(s.assets)) {
    if (a.path) continue;
    const cls = classOf(db, a);
    const missing = WORKS.filter(work => cls[work] && !valid(a, work, day));
    if (missing.length > 0) found.push({ kind: 'assets', id: a.id, type: a.type, family: a.family, inv: a.inv, missing, area: area(places.thing[a.id]?.room) });
  }
  for (const d of Object.values(s.deviations)) {
    const due = dueOf(db, s, d);
    if (d.status !== 'open' || due > s.t) continue;
    const b = d.batch ? s.batches[d.batch] : undefined;
    const room = b?.records.find(r => r.stage === d.stage)?.room
      ?? (b && d.stage && db.recipes[b.recipe]?.stages[b.stage]?.id === d.stage ? b.room : undefined);
    found.push({ kind: 'deviations', id: d.id, due, area: area(room) });
  }
  for (const e of errorsOf(db, s.plan)) {
    switch (e.code) {
      case 'amenity':
      case 'washDoors':
      case 'oneAirlock':
      case 'rejectedShared': {
        const room = e.code === 'rejectedShared' ? s.plan.rooms[thingRoom(db, s.plan, 'zone', e.zone)]?.id : e.room;
        found.push({ kind: 'layout', code: e.code, ref: e.code === 'rejectedShared' ? e.zone : e.room, room, area: area(room) });
      }
    }
  }
  return found;
}

export function inspectionAreas(s: PlantState): Pick<Stop, 'area' | 'name'>[] {
  return [...s.plan.areas.filter(a => a.rooms.length > 0).map(a => ({ area: a.code, name: a.name })), { area: INSPECTION_COMMON }];
}

export const mayInspect = (s: PlantState) => {
  const seats = held(s);
  return !!seats?.some(seat => seat === 'director' || seat === 'quality');
};

// До визита можно перенести вперёд очередное обучение своего отдела. Уже поставленную
// задачу (включая проверку знаний и CAPA) не заменяем и не дублируем.
export function studyChoices(db: ContentDb, s: PlantState) {
  const at = inspectionAt(db, s);
  if (at === undefined || s.inspectionVisit || s.t >= at || s.t < playerStart(db, s)) return [];
  const day = momentOf(s.start, s.t).day;
  const visit = momentOf(s.start, at).day;
  const seats = held(s) ?? [];
  const open = new Map(Object.values(s.tasks).flatMap(t =>
    t.trainee && t.doc ? [[t.trainee + '/' + codeOfRev(db, t.doc), t] as const] : []));
  return Object.values(s.people).flatMap(p => {
    const seat = DEPT_SEAT[db.roles[p.role].dept];
    if ((seat !== 'quality' && seat !== 'supply') || (!seats.includes('director') && !seats.includes(seat))) return [];
    return rowsOf(db, p).flatMap(code => {
      const rec = p.train[code];
      if (!rec || rec.until >= visit || !knows(db, p, code, day)) return [];
      const pending = open.get(p.id + '/' + code);
      if (pending && (pending.kind !== 'train' || pending.state !== 'open' || pending.doc !== rec.rev ||
          pending.prio === FIRST_STUDY || s.story.inspectionStudies?.some(x => x.task === pending.id))) return [];
      const d = learnable(db, code)!;
      if (inForce(db, d.kind, d.id, day) !== rec.rev) return [];
      const study = learnRec(db, d, rec.rev).study;
      return [{ person: p.id, role: p.role, tab: p.tab, code, rev: rec.rev, until: rec.until, study, queued: pending?.id }];
    });
  }).sort((a, b) => a.until - b.until || a.tab - b.tab);
}

/** Открытые работы по основной роли, без обещания назначения конкретному человеку. */
export function roleQueue(s: PlantState, person: string) {
  const p = s.people[person];
  return s.open.map(id => s.tasks[id]).filter(t =>
    t.roles.includes(p.role) && !t.not?.includes(person) && (t.kind !== 'train' || t.trainee === person));
}

function reachable(plan: PlantPlan, point: Point | undefined): point is Point {
  if (!point) return false;
  const at = accessOf(plan.nav, point, 'walk');
  const entry = accessOf(plan.nav, plan.entrance, 'walk');
  return at >= 0 && entry >= 0 && fieldTo(plan.nav, 'walk', entry)[at] >= 0;
}

export function selfInspectionCommand(db: ContentDb, s: PlantState, cmd: SelfInspectionCommand, notices: Notice[]): number | undefined {
  const refuse = (why: Refusal, detail?: string) => {
    notices.push({ kind: 'refused', cmd: cmd.kind, why, detail });
    return undefined;
  };
  if (!db.scenarios[s.scenario].inspection || s.t < playerStart(db, s)) return refuse('noSelfInspection');
  if (cmd.op === 'prepare') {
    const p = s.people[cmd.person];
    if (!p) return refuse('inspectionStudyChanged');
    const owner = DEPT_SEAT[db.roles[p.role].dept];
    const seats = held(s) ?? [];
    if (!seats.includes('director') && !seats.includes(owner)) return refuse('notYours', owner);
    const row = studyChoices(db, s).find(r => r.person === cmd.person && r.code === cmd.code && r.rev === cmd.rev && r.until === cmd.until);
    if (!row || row.queued !== cmd.queued || (row.queued && !cmd.first)) return refuse('inspectionStudyChanged');
    const jobs = roleQueue(s, p.id).filter(t => t.id !== row.queued).map(t => t.id);
    const task = row.queued ? s.tasks[row.queued] : assignStudy(s, planOf(db, s.plan), p, row.rev, row.study, cmd.first);
    if (row.queued) {
      task.prio = FIRST_STUDY;
      resort(s);
    }
    (s.story.inspectionStudies ??= []).push({
      at: s.t, person: p.id, tab: p.tab, role: p.role, code: row.code, until: row.until, first: cmd.first, task: task.id, jobs,
    });
    return undefined;
  }
  if (!mayInspect(s)) return refuse('notYours', 'quality');
  if (cmd.op === 'repeat') {
    const visit = s.inspectionVisit;
    const ended = !!inspectionPlan(db, s).end;
    if (!visit || !visit.reports.length || cmd.report !== visit.reports.length || !repeatInspection(db, s, visit)) {
      return refuse('inspectionUnchanged');
    }
    notices.push({ kind: 'inspectionUpdate', phase: 'repeat' });
    if (!ended) scheduleResult(db, s, notices);
    return undefined;
  }
  const journal = s.story.inspections;
  const last = journal?.at(-1);
  if (cmd.op === 'start') {
    if (last && !last.end) return refuse('inspectionUnderway');
    const want = new Set(cmd.areas);
    const stops = inspectionAreas(s).filter(a => want.has(a.area));
    if (!stops.length || stops.length !== want.size) return refuse('inspectionArea');
    const entry = { id: (last?.id ?? 0) + 1, started: s.t, stops };
    (s.story.inspections ??= []).push(entry);
    return undefined;
  }
  if (!last || last.end || cmd.id !== last.id) return refuse('noSelfInspection');
  if (cmd.op === 'stop') {
    last.end = { at: s.t, interrupted: true };
    return undefined;
  }
  const stop = last.stops.find(a => !a.check);
  if (stop?.area !== cmd.area) return refuse('inspectionArea');
  const plan = planOf(db, s.plan);
  const previous = last.room ? plan.room[last.room] : undefined;
  const from = reachable(plan, previous) ? previous : plan.entrance;
  const room = s.plan.areas.find(a => a.code === stop.area)?.rooms.find(id => reachable(plan, plan.room[id]));
  const to = room ? plan.room[room] : stop.area === INSPECTION_COMMON ? plan.entrance : undefined;
  if (!to) {
    stop.check = { at: s.t, unreachable: true };
    if (last.stops.every(a => a.check)) last.end = { at: s.t };
    return undefined;
  }
  const seconds = Math.max(1, travel(plan, from, to, WALK));
  const at = s.t + seconds;
  schedule(s.agenda, at, { kind: 'inspectionArrival', id: last.id, area: stop.area, room });
  notices.push({ kind: 'inspectionWalk', path: route(plan.nav, from, to, 'walk'), seconds });
  return at;
}

export function inspectionArrival(db: ContentDb, s: PlantState, ev: Extract<PlantEvent, { kind: 'inspectionArrival' }>) {
  const last = s.story.inspections?.at(-1);
  const stop = last?.stops.find(a => !a.check);
  if (!last || last.end || last.id !== ev.id || stop?.area !== ev.area) return;
  last.room = ev.room;
  stop.check = { at: s.t, observations: inspectionEvidence(db, s).filter(o => o.area === ev.area) };
  if (last.stops.every(a => a.check)) last.end = { at: s.t };
}

// Официальная проверка живёт вне хроники: её ограничение действует и в копии прогона плана.
interface InspectionFinding {
  row: Observation;
  cls: DevClass;
}

export interface InspectionVisit {
  started: number;
  finish: number;
  initial: InspectionFinding[];
  reports: { at: number; findings: InspectionFinding[] }[];
  waiting: string[];
}

export function scheduleInspection(db: ContentDb, s: PlantState) {
  const at = inspectionAt(db, s);
  if (at === undefined) return;
  const from = playerStart(db, s);
  if (s.t < from) return;
  s.story.inspectionStock ??= { from, complete: s.t === from, checked: 0, mixups: [] };
  if (s.inspectionVisit) {
    // Загрузка схемы 56 с уже выданным заключением. Прошлое событие заново не объявляем.
    scheduleResult(db, s);
    return;
  }
  if (!s.agenda.heap.some(x => x.e.kind === 'inspectionVisit')) {
    schedule(s.agenda, Math.max(at, s.t), { kind: 'inspectionVisit', phase: 'begin' });
  }
}

function scheduleResult(db: ContentDb, s: PlantState, notices?: Notice[]) {
  const { end, deadline } = inspectionPlan(db, s);
  if (end) notices?.push({ kind: 'scenarioEnd' });
  else if (deadline !== undefined && !s.agenda.heap.some(x => x.t === deadline && x.e.kind === 'scenarioEnd')) {
    schedule(s.agenda, deadline, { kind: 'scenarioEnd' });
  }
}

function findings(db: ContentDb, s: PlantState, previous: InspectionFinding[] = []): InspectionFinding[] {
  const critical = new Set(previous.flatMap(f => f.cls === 'critical' && f.row.kind === 'deviations' ? [f.row.id] : []));
  const rows = inspectionEvidence(db, s);
  // У нового класса мог измениться срок. Открытое критическое замечание всё равно ждёт оценки.
  for (const { row } of previous) {
    if (row.kind === 'deviations' && critical.has(row.id) && s.deviations[row.id]?.status === 'open'
        && !rows.some(r => r.kind === 'deviations' && r.id === row.id)) rows.push(row);
  }
  return rows.map(row => ({
    row,
    cls: row.kind === 'deviations' ? critical.has(row.id) ? 'critical' : s.deviations[row.id].cls
      : row.kind === 'layout' ? 'minor' : 'major',
  }));
}

export function inspectionEvent(db: ContentDb, s: PlantState, phase: 'begin' | 'finish', notices: Notice[]) {
  if (!db.scenarios[s.scenario].inspection) return;
  const visit = s.inspectionVisit;
  if (phase === 'begin') {
    if (visit) return;
    const finish = s.t + VISIT_DURATION;
    s.inspectionVisit = { started: s.t, finish, initial: findings(db, s), reports: [], waiting: [] };
    schedule(s.agenda, finish, { kind: 'inspectionVisit', phase: 'finish' });
  } else {
    if (!visit || visit.finish !== s.t || visit.reports.length) return;
    visit.reports.push({ at: s.t, findings: findings(db, s, visit.initial) });
  }
  notices.push({ kind: 'inspectionUpdate', phase });
  if (phase === 'finish') scheduleResult(db, s, notices);
}

export function inspectionHold(s: PlantState): boolean {
  return s.inspectionVisit?.reports.at(-1)?.findings.some(f => f.cls === 'critical') ?? false;
}

function repeatInspection(db: ContentDb, s: PlantState, visit: InspectionVisit) {
  const previous = visit.reports.at(-1)!;
  if (!previous.findings.length) return false;
  const current = findings(db, s, previous.findings);
  if (JSON.stringify(previous.findings) === JSON.stringify(current)) return false;
  visit.reports.push({ at: s.t, findings: current });
  return true;
}
