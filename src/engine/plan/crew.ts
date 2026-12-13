// Только рабочая копия прогноза. Ключ — человек, даже если он замещает несколько ролей.
import type { TaskKind } from '../../content/types';
import type { PlantState } from '../types';

export interface Assignment {
  person: string;
  kind: TaskKind;
  from: number;
  to: number;
  batch?: string;
  room?: string;
  task?: string;
}

export class CrewCalendar {
  readonly bookings: Assignment[] = [];
  readonly conflicts: { at: number; assigned: number; kind: TaskKind; batch?: string; room?: string; blockedBy: Assignment }[] = [];
  private readonly byPerson = new Map<string, Assignment[]>();

  constructor(s: PlantState) {
    for (const t of Object.values(s.tasks)) {
      if (t.state !== 'busy' || !t.times || t.times[4] <= s.t) continue;
      for (const person of t.people) {
        this.reserve({ person, task: t.id, kind: t.kind, batch: t.batch, room: t.room, from: s.t, to: t.times[4] });
      }
    }
  }

  overlap(person: string, from: number, to: number) {
    return this.byPerson.get(person)?.find(a => from < a.to && a.from < to);
  }

  reserve(a: Assignment) {
    if (a.to === a.from) return;
    if (a.to < a.from || this.overlap(a.person, a.from, a.to)) throw new Error('crew overlap');
    const list = this.byPerson.get(a.person) ?? [];
    list.push(a);
    this.byPerson.set(a.person, list);
    this.bookings.push(a);
  }
}
