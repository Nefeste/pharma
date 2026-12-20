// Обучение (Б3б; docs/specs/2026-10-vertical-slice.md, «Б3б»; GMP ЕАЭС, ч. I, пп. 2.11, 4.29): записи на старте; задача
// обучения — когда до введения новой редакции или до конца срока записи остаётся срок предупреждения сценария; проверка
// знаний и запись «годен» с этим днём; извещение, когда человек теряет допуск. Учат тому, что нужно его роли по матрице
// обучения (quals.ts), и с Б4г — по строкам его смежных профессий: так у него есть кому замещать ушедших в отпуск.
// Новой редакции учат до её дня, работают по ней с её дня — отраслевая практика (docs/10-domain.md, §2).
import type { ContentDb, Id, Scenario } from '../content/types';
import { addMonths, momentOf } from './core/calendar';
import { fnv1a } from './core/hash';
import { headOf, inForce } from './docs';
import { deputyCame, deputyGone } from './leave';
import { type PlantPlan, planOf, type Point } from './plant';
import { dueRev, knows, learnable, learnRec, rowsOf } from './quals';
import { addTask, dropTask } from './tasks';
import type { Command, Notice, Person, PlantState, Task, TrainRecord } from './types';

/** Кто проверяет знания: специалист ООК или начальник ОКК — не тот, кто учился (гипотеза). */
export const CHECKERS = ['role.qa', 'role.qc-head'] as const;

/** Обучение — после работ завода: изучить документ — ниже всего, проверка знаний — чуть выше. */
export const TRAIN_PRIO = { train: 1, trainCheck: 2 } as const;

/** Код документа по id его редакции: процедура или методика. */
export function codeOfRev(db: ContentDb, rev: Id): string {
  return (db.sops[rev] ?? db.tests[rev]).doc.code;
}

/** Запись на редакцию `rev` документа `code` с днём `day`: действует по день перед тем же числом через срок документа. */
function record(db: ContentDb, code: string, rev: Id, day: number): TrainRecord {
  return { rev, day, until: addMonths(day, learnRec(db, learnable(db, code)!, rev).every) - 1 };
}

/**
 * Записи человека на день `day` — на старте партии и в миграции старого сохранения: допущен ко всему, чему учат его роль
 * и смежные профессии. День обучения — до `spread` суток назад, у каждой записи свой — по хешу человека и кода, а не по
 * зерну: жизнь до начала партии одна; не раньше дня введения редакции. `only` — только эти коды (миграция: смежная
 * профессия у человека, у которого свои записи уже есть).
 */
export function seedTraining(db: ContentDb, sc: Scenario, p: Person, day: number, only?: ReadonlySet<string>) {
  for (const code of rowsOf(db, p)) {
    if (only && !only.has(code)) continue;
    const d = learnable(db, code)!;
    const rev = inForce(db, d.kind, d.id, day);
    const back = fnv1a(`${p.id}/${code}`) % (sc.training.spread + 1);
    p.train[code] = record(db, code, rev, Math.max(day - back, headOf(db, d.kind, rev)!.from));
  }
}

const point = (at: Point): Task['from'] => ({ kind: 'point', x: at.x, z: at.z });
const postOf = (plan: PlantPlan, role: Id) => plan.posts[role] ?? plan.entrance;

/**
 * Раз в сутки, в полночь (и на старте партии): кто с этого дня не допущен к тому, чему его учат, — извещение; кому пора
 * учиться — задача изучить документ на своём посту, если такой ещё нет.
 */
export function trainDay(db: ContentDb, s: PlantState, notices: Notice[]) {
  const day = momentOf(s.start, s.t).day;
  const open = openStudies(db, s);
  for (const p of Object.values(s.people)) {
    for (const code of rowsOf(db, p)) {
      // принятый сегодня (Б4в) допуска и не имел — терять нечего
      if (knows(db, p, code, day - 1) && !knows(db, p, code, day)) notices.push({ kind: 'qualLost', person: p.id, role: p.role, tab: p.tab, doc: code });
    }
    const until = day + db.scenarios[s.scenario].training.ahead;
    const docs = rowsOf(db, p).filter(code => p.train[code]?.until === until && knows(db, p, code, day));
    if (docs.length) notices.push({ kind: 'qualDue', person: p.id, tab: p.tab, docs, until });
    study(db, s, p, day, open);
  }
}

/** Задачи изучить документ, которые уже есть: `<человек>/<код>`. */
const openStudies = (db: ContentDb, s: PlantState) => new Set(Object.values(s.tasks).flatMap(t => (t.trainee && t.doc ? [`${t.trainee}/${codeOfRev(db, t.doc)}`] : [])));

export const FIRST_STUDY = Number.MAX_SAFE_INTEGER;

/** То же обучение на посту сотрудника, что по расписанию. Высокий приоритет не прерывает занятого. */
export function assignStudy(s: PlantState, plan: PlantPlan, p: Person, rev: Id, work: number, first = false) {
  const prio = first ? FIRST_STUDY : TRAIN_PRIO.train;
  return addTask(s, { kind: 'train', roles: [p.role], from: point(postOf(plan, p.role)), work, prio, trainee: p.id, doc: rev });
}

/** Кому пора учиться в день `day` — задача изучить документ на своём посту, если такой ещё нет. */
function study(db: ContentDb, s: PlantState, p: Person, day: number, open: ReadonlySet<string>) {
  const sc = db.scenarios[s.scenario];
  const plan = planOf(db, s.plan);
  for (const code of rowsOf(db, p)) {
    if (open.has(`${p.id}/${code}`)) continue;
    const rev = dueRev(db, p, code, day, sc.training.ahead);
    if (!rev) continue;
    const work = learnRec(db, learnable(db, code)!, rev).study;
    assignStudy(s, plan, p, rev, work);
  }
}

/**
 * Учить заново (Б5е, CAPA «обучить заново»): задача изучить документ — редакцию, действующую сегодня, — у тех из `people`
 * (нет — у всех), кого ему учат по строкам матрицы, если у человека такой задачи ещё нет; проверка знаний — как всегда.
 * Сколько задач.
 */
export function retrain(db: ContentDb, s: PlantState, codes: readonly string[], people?: readonly string[]): number {
  const day = momentOf(s.start, s.t).day;
  const plan = planOf(db, s.plan);
  const open = openStudies(db, s);
  let n = 0;
  const who = people ? people.flatMap(id => (s.people[id] ? [s.people[id]] : [])) : Object.values(s.people);
  for (const p of who) {
    const rows = rowsOf(db, p);
    for (const code of codes) {
      if (!rows.includes(code) || open.has(`${p.id}/${code}`)) continue;
      const d = learnable(db, code);
      if (!d) continue;
      const rev = inForce(db, d.kind, d.id, day);
      assignStudy(s, plan, p, rev, learnRec(db, d, rev).study);
      n++;
    }
  }
  return n;
}

/** Новый человек (Б4в) и новая смежная профессия (Б4г): задачи изучить всё, чему пора, — сейчас, не дожидаясь полуночи. */
export function trainNow(db: ContentDb, s: PlantState, p: Person) {
  study(db, s, p, momentOf(s.start, s.t).day, openStudies(db, s));
}

/**
 * Команда «смежная профессия» (Б4г): обучить — роль в смежные профессии и сразу задачи изучить документы её строки,
 * которых у человека нет; проверка знаний — как всегда. Снять — роль из смежных: записи остаются до своего срока,
 * задачи изучить то, что теперь не нужно, — сняты, части, где он заместитель этой роли, — следующему по правилу.
 * Смежная профессия — не своя роль и не роль, которую заменяет только человек той же роли (GMP ЕАЭС, ч. I, п. 2.6).
 */
export function alsoCommand(db: ContentDb, s: PlantState, cmd: Extract<Command, { kind: 'also' }>, notices: Notice[]) {
  const refuse = (why: Extract<Notice, { kind: 'refused' }>['why'], detail?: string) => notices.push({ kind: 'refused', cmd: 'also', why, ...(detail ? { detail } : {}) });
  const p = s.people[cmd.person];
  if (!p) return refuse('noPerson', cmd.person);
  const role = db.roles[cmd.role];
  if (!role) return refuse('noRole', cmd.role);
  if (cmd.role === p.role) return refuse('ownRole', cmd.role);
  if (role.same) return refuse('sameOnly', cmd.role);
  const has = !!p.also?.includes(cmd.role);
  if (cmd.on) {
    if (has) return;
    p.also = [...(p.also ?? []), cmd.role];
    trainNow(db, s, p);
    // части людей роли без заместителя — ему или другому по правилу (0.0.65)
    deputyCame(db, s, [cmd.role], momentOf(s.start, s.t).day + 1);
    return;
  }
  if (!has) return;
  p.also = p.also!.filter(r => r !== cmd.role);
  if (p.also.length === 0) delete p.also;
  const keep = new Set(rowsOf(db, p));
  for (const t of Object.values(s.tasks)) if (t.trainee === p.id && t.kind === 'train' && t.state !== 'busy' && !keep.has(codeOfRev(db, t.doc!))) dropTask(db, s, t);
  deputyGone(db, s, p.id, momentOf(s.start, s.t).day + 1, cmd.role);
}

/** Конец задачи обучения: изучил — проверка знаний у поста ООК; проверили — запись «годен» с этим днём. */
export function trainDone(db: ContentDb, s: PlantState, t: Task): boolean {
  if (t.kind === 'train') {
    const sc = db.scenarios[s.scenario];
    const at = postOf(planOf(db, s.plan), CHECKERS[0]);
    const check = addTask(s, { kind: 'trainCheck', roles: [...CHECKERS], not: [t.trainee!], from: point(at), work: sc.training.check, prio: TRAIN_PRIO.trainCheck, trainee: t.trainee, doc: t.doc });
    const order = s.story.inspectionStudies?.find(x => x.task === t.id);
    if (order) {
      order.studyTime = s.t - t.times![0];
      order.task = check.id;
    }
    return true;
  }
  if (t.kind === 'trainCheck') {
    const p = s.people[t.trainee!];
    const code = codeOfRev(db, t.doc!);
    if (p) {
      p.train[code] = record(db, code, t.doc!, momentOf(s.start, s.t).day);
      const order = s.story.inspectionStudies?.find(x => x.task === t.id);
      if (order) order.result = {
        at: s.t, until: p.train[code].until, checkTime: s.t - t.times![0],
        remaining: order.jobs.filter(id => s.tasks[id]).length,
      };
    }
    return true;
  }
  return false;
}
