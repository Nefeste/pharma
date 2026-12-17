// Хронология по записям завода. История не хранит копию журнала и не назначает время измерения режимам.
import type { ContentDb, DevClass } from '../content/types';
import type { Batch, Deviation, Head, PlantState, Task } from '../engine/types';
import { devCard } from './devs';
import type { StageRow } from './dossier';

export interface HistoryQuery { stage?: string; dev?: number }
type Actor = Head | 'player';
export type StageEvent = { at: number; dev?: number } & (
  | { kind: 'start' | 'finish' }
  | { kind: 'stop' | 'resume'; machine?: string; part: string }
  | { kind: 'repair'; tabs: number[] }
  | { kind: 'ipc'; test: string; result: number; pass: boolean; min?: number; max?: number }
  | { kind: 'opened'; what: Deviation['kind'] }
  | { kind: 'classify'; by: Actor; from: DevClass; to: DevClass }
  | { kind: 'assess' | 'assessed'; by?: Actor; verdict: 'none' | 'reject' }
  | { kind: 'capa' | 'done' | 'checked'; by?: Actor; action: string; n: number; ok?: boolean }
);
export type StageHistory = ReturnType<typeof stageHistory>;

export function stageHistory(db: ContentDb, s: PlantState, b: Batch, stages: StageRow[], task: Task | undefined,
  linked: Deviation[], q: HistoryQuery) {
  const stage = stages.find(x => x.stage === q.stage);
  const rec = stage && b.records.find(x => x.stage === stage.stage);
  const active = stage?.state === 'now';
  const run = active ? b.run : undefined;
  const events: StageEvent[] = [];
  // Решения по балку и ГП без стадии остаются на уровне серии.
  const devs = linked.filter(d => stage ? d.stage === stage.stage && d.batch === b.id : !q.stage && !d.stage);
  const selected = devs.find(d => d.id === 'D' + q.dev);
  if (stage?.from !== undefined) events.push({ kind: 'start', at: stage.from });
  for (const x of rec?.stops ?? run?.stops ?? []) {
    const p = s.parts[x.part];
    const unit = { machine: p?.of, part: p?.type ?? x.part };
    events.push({ kind: 'stop', at: x.from, ...unit });
    // В журнале ремонта нет серии. Сначала сверяем сам отказ, затем берём следующую запись этого узла.
    const failed = s.maintLog.findIndex(r => r.what === 'failure' && r.batch === b.id && r.t === x.from && r.machine + '/' + r.part === x.part);
    if (failed >= 0) {
      const repair = s.maintLog.find((r, i) => i > failed && r.machine + '/' + r.part === x.part);
      if (repair?.what === 'repair' && repair.t >= x.from && repair.t <= (x.to ?? s.t)) {
        const tabs = (repair.people ?? []).flatMap(id => (s.people[id] ?? s.hiring.former[id])?.tab ?? []);
        events.push({ kind: 'repair', at: repair.t, tabs });
      }
    }
    if (x.to !== undefined) events.push({ kind: 'resume', at: x.to, ...unit });
  }
  if (stage && rec) {
    const rule = db.recipes[b.recipe].stages[stage.k];
    for (const x of rec.ipc) {
      const limits = rule.ipc.find(c => c.test === x.test);
      const d = !x.pass && devs.find(d => d.kind === 'ipc' && d.test === x.test);
      events.push({ kind: 'ipc', at: x.t, test: x.test, result: x.result, pass: x.pass,
        min: limits?.min, max: limits?.max, ...(d ? { dev: Number(d.id.slice(1)) } : {}) });
    }
    events.push({ kind: 'finish', at: rec.end });
  }
  for (const d of devs) {
    const dev = Number(d.id.slice(1));
    events.push({ kind: 'opened', at: d.opened, dev, what: d.kind });
    for (const r of s.journal) {
      if (r.d.kind !== 'classify' || r.d.dev !== d.id || r.ask) continue;
      events.push({ kind: 'classify', dev, at: r.t, by: r.by, from: r.d.from, to: r.d.to });
    }
    const a = d.assess;
    if (a) {
      events.push({ kind: 'assess', dev, at: a.t, by: a.by === 'player' ? 'player' : 'qa', verdict: a.verdict });
      if (a.done !== undefined) events.push({ kind: 'assessed', dev, at: a.done, verdict: a.verdict });
    }
    for (const c of Object.values(s.capas)) {
      if (c.dev !== d.id) continue;
      const ref = { dev, action: c.action, n: Number(c.id.slice(1)) };
      events.push({ kind: 'capa', at: c.t, by: c.by, ...ref });
      if (c.done !== undefined) events.push({ kind: 'done', at: c.done, by: c.doneBy, ...ref });
      if (c.check) events.push({ kind: 'checked', at: c.check.t, ok: c.check.ok, ...ref });
    }
  }
  const stop = run?.stops.at(-1);
  const stopped = !!stop && stop.to === undefined;
  return {
    stage: q.stage, dev: q.dev, stopped,
    wait: active && task?.state === 'open' ? task.why : undefined,
    walking: active && task?.state === 'busy' && !!task.times && task.times[1] > s.t,
    events: events.filter(e => e.at <= s.t).sort((a, b) => a.at - b.at),
    card: selected ? devCard(db, s, Number(selected.id.slice(1))) : undefined,
  };
}
