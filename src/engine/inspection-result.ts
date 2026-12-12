// Д3. Из заключений восстанавливаются и текущий план, и первый окончательный итог.
// После итога можно продолжать исправления и снять запрет выпуска, но нельзя переиграть срок.
import type { ContentDb } from '../content/types';
import { DAY } from './core/calendar';
import type { InspectionVisit, Observation } from './inspection';
import type { PlantState } from './types';

type Finding = InspectionVisit['initial'][number];
type Action = Finding & { opened: number; due: number };
type Result = { at: number; reason: 'clean' | 'late' | 'repeat' };

function recordKey(row: Observation) {
  switch (row.kind) {
    case 'training': return 'training:' + row.id + ':' + row.tab;
    case 'assets': return 'assets:' + row.id + ':' + row.inv;
    case 'deviations': return 'deviations:' + row.id;
    case 'layout': return 'layout:' + row.code + ':' + row.ref;
  }
}

export function inspectionPlan(db: ContentDb, s: PlantState) {
  const term = db.scenarios[s.scenario].deviations.term;
  let open = new Map<string, Action>();
  let deadline: number | undefined;
  let end: Result | undefined;
  let critical = 0;
  for (const { at, findings } of s.inspectionVisit?.reports ?? []) {
    if (!end && deadline !== undefined && deadline <= at) end = { at: deadline, reason: 'late' };
    const next = new Map<string, Action>();
    deadline = undefined;
    for (const f of findings) {
      const key = recordKey(f.row);
      const old = open.get(key);
      const opened = old?.opened ?? at;
      const due = Math.min(old?.due ?? Infinity, opened + term[f.cls] * DAY);
      next.set(key, { ...f, opened, due });
      deadline = Math.min(deadline ?? Infinity, due);
    }
    open = next;
    if (!end) {
      const count = findings.filter(f => f.cls === 'critical').length;
      if (!findings.length) end = { at, reason: 'clean' };
      else if (critical && count) end = { at, reason: 'repeat' };
      critical += count;
      // Повышение класса может сразу сделать срок истёкшим. Итог наступает в момент пересмотра.
      if (!end && deadline !== undefined && deadline <= at) end = { at, reason: 'late' };
    }
  }
  if (!end && deadline !== undefined && deadline <= s.t) end = { at: deadline, reason: 'late' };
  return { actions: [...open.values()].sort((a, b) => a.due - b.due), deadline, end, critical };
}

export function checkKitLot(db: ContentDb, s: PlantState, batch: string, container: string, expected: string) {
  const log = s.story.inspectionStock;
  if (!log || s.t < log.from || (s.inspectionVisit?.reports.length && inspectionPlan(db, s).end)) return;
  const actual = s.containers[container].lot;
  log.checked++;
  if (actual !== expected) log.mixups.push({ at: s.t, batch, container, expected, actual });
}
