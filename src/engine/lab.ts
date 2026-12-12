// Лаборатория: отбор проб, испытания, решение по партии (docs/specs/2026-10-engine.md, 1б; геймдизайн, §4.3, §6.2–6.3).
// Путь партии: все паллеты встали в карантин → паллеты с тарой из плана отбора — в пробоотборную, отбор, обратно →
// пробоотборщик относит пробы в лабораторию → испытания по спецификации: подготовка аналитика, работа прибора (ВЭЖХ —
// сам, и ночью), проверка вторым лицом → решение начальника ОКК → разрешённое — на стеллаж ближе к шлюзу для
// материалов, отклонённое — в зону отклонённого, с отклонением. Задачи раздаёт раздатчик (tasks.ts): он же даёт
// испытанию аналитика и прибор.
import type { ContentDb } from '../content/types';
import { schedule } from './core/agenda';
import { MIN, momentOf } from './core/calendar';
import { openClass } from './devclass';
import { inForce } from './docs';
import { incidentMeasured, invTestDone, modelFor, openInvestigation } from './investigation';
import { note } from './journal';
import { batchLost, defect } from './lean';
import { approved, pairKey, trialDecided } from './partners';
import { coldOf } from './places';
import { type PlantPlan, planOf } from './plant';
import { openDevs } from './qa';
import { measure, within } from './quality';
import { containersByLot, nextId, putUnit, setLotStatus, stockChanged, unitsOfLot } from './stock';
import { addTask, resort } from './tasks';
import type { Command, Deviation, LabTest, Lot, Notice, Place, PlantState, Sample, Task, TaskKind, TestWhy, Unit } from './types';
import { PRIO, WMS } from './wms';

/** Роли лаборатории. */
export const QC = {
  samplers: ['role.sampler'],
  analysts: ['role.analyst'],
  /** проверяет второй аналитик или начальник ОКК */
  reviewers: ['role.analyst', 'role.qc-head'],
  heads: ['role.qc-head'],
} as const;

/**
 * Приоритеты задач лаборатории рядом со складскими (wms.ts, PRIO): паллету из пробоотборной забирают раньше
 * размещения, чтобы места отбора не стояли; в пробоотборную везут после размещения.
 */
export const LAB_PRIO = { fromSampling: 35, sample: 28, handover: 28, toSampling: 25, decide: 24, review: 22, prep: 20 } as const;

/** Поднятая партия (3г): её задачи лаборатории — на столько выше (гипотеза) — выше таких же задач других партий. */
export const RUSH = 10;

/** Партия задачи лаборатории: своя у отбора, перевозок, передачи и решения; у подготовки и проверки — партия пробы. */
export function lotOfTask(s: PlantState, t: { lot?: string; test?: string }): string | undefined {
  if (t.lot) return t.lot;
  const q = t.test ? s.tests[t.test] : undefined;
  return q ? s.samples[q.sample]?.lot : undefined;
}

/** Приоритет задачи лаборатории: по виду — и выше, если партия поднята. */
function prioOf(s: PlantState, kind: keyof typeof LAB_PRIO, t: { lot?: string; test?: string }): number {
  const lot = lotOfTask(s, t);
  return LAB_PRIO[kind] + (lot && s.lots[lot]?.rush ? RUSH : 0);
}

/**
 * Поднять пробу (3г; геймдизайн, §6.2): открытые задачи лаборатории партии — выше, очередь раздачи — заново; задачи,
 * которые появятся позже, — тоже выше. Партии нет, она уже прошла лабораторию или уже поднята — отказ.
 */
export function rushCommand(s: PlantState, cmd: Extract<Command, { kind: 'rush' }>, notices: Notice[]) {
  const lot = s.lots[cmd.lot];
  if (!lot) return notices.push({ kind: 'refused', cmd: 'rush', why: 'noLot', detail: cmd.lot });
  if (lot.status !== 'quarantine' && lot.status !== 'sampled' && lot.status !== 'testing') return notices.push({ kind: 'refused', cmd: 'rush', why: 'notLab', detail: lot.id });
  if (lot.rush) return notices.push({ kind: 'refused', cmd: 'rush', why: 'already', detail: lot.id });
  lot.rush = true;
  for (const id of s.open) {
    const t = s.tasks[id];
    if ((t.kind as TaskKind) in LAB_PRIO && lotOfTask(s, t) === lot.id) t.prio += RUSH;
  }
  resort(s);
}

/** Работа на месте: отбор с одной тары, передача проб в лабораторию, проверка результата, решение по партии. */
export const SAMPLE_WORK = 8 * MIN;
export const HANDOVER_WORK = 10 * MIN;
export const REVIEW_WORK = 15 * MIN;
export const DECIDE_WORK = 10 * MIN;

/** Где ждёт партия до решения. */
const QUARANTINE = new Set(['quarantine', 'cold']);

/**
 * Сколько тар из `n` отбирать (геймдизайн, §4.3; Б3г): у АФС — каждую; у пары, чьё одобрение сегодня не действует, —
 * каждую; у вспомогательного вещества — 1 + ⌈√n⌉ (план ВОЗ, docs/10-domain.md, §5) только у пары, одобренной по аудиту,
 * когда поставщик и есть изготовитель (прил. 8), иначе каждую; у упаковки — 1 + ⌈√n⌉ у одобренной пары. Не больше `n`.
 */
export function sampleCount(db: ContentDb, s: PlantState, lot: Lot, n: number): number {
  const kind = db.materials[lot.material].kind;
  if (kind === 'api' || !lot.maker || !approved(db, s, lot.supplier, lot.maker, lot.material, momentOf(s.start, s.t).day)) return n;
  const last = s.pairs[pairKey(lot.supplier, lot.maker)].recs.at(-1)!;
  if (kind === 'excipient' && (last.how !== 'audit' || db.suppliers[lot.supplier]?.maker !== lot.maker)) return n;
  let r = 0;
  while (r * r < n) r++;
  return Math.min(n, 1 + r);
}

const sampleOf = (s: PlantState, lotId: string): Sample => s.samples[s.lots[lotId].sample!];

export const labPlace = (plan: PlantPlan): Place => ({ kind: 'point', x: plan.lab.x, z: plan.lab.z });

/**
 * Партии, все паллеты которых стоят в карантине или холоде, — на отбор проб: план отбора и задачи «в пробоотборную».
 * Зовётся после размещения и каждый час.
 */
export function startSampling(db: ContentDb, s: PlantState) {
  // готовую продукцию не испытывают в лаборатории — её проверяет ООК (qa.ts)
  const todo = Object.values(s.lots).filter(l => l.status === 'quarantine' && !l.sample && db.materials[l.material].kind !== 'fg');
  if (todo.length === 0) return;
  const plan = planOf(db, s.plan);
  const byLot = containersByLot(s);
  for (const lot of todo) {
    const cs = byLot.get(lot.id) ?? [];
    const units = [...new Set(cs.map(c => c.unit))].map(id => s.units[id]);
    // балк отбирают на месте, в помещении промежуточного склада; сырьё — когда все паллеты встали в карантин
    const inPlace = db.materials[lot.material].kind === 'bulk';
    if (inPlace ? !units.every(u => u.where.kind === 'room') : !units.every(u => u.where.kind === 'slot' && QUARANTINE.has(plan.slot[u.where.id].kind))) continue;
    // тара из плана — поровну по всей партии
    const k = sampleCount(db, s, lot, cs.length);
    const picked = Array.from({ length: k }, (_, i) => cs[Math.floor((i * cs.length) / k)]);
    const sm: Sample = { id: nextId(s, 'S'), lot: lot.id, plan: picked.map(c => c.id), left: [...new Set(picked.map(c => c.unit))], qty: 0, tests: [] };
    s.samples[sm.id] = sm;
    lot.sample = sm.id;
    for (const uid of sm.left) {
      const u = s.units[uid];
      if (u.where.kind === 'room') {
        const at = plan.room[u.where.id];
        const n = u.items.filter(c => sm.plan.includes(c)).length;
        addTask(s, { kind: 'sample', roles: [...QC.samplers], unit: uid, from: { kind: 'point', x: at.x, z: at.z }, work: n * SAMPLE_WORK, prio: prioOf(s, 'sample', { lot: lot.id }), lot: lot.id });
      } else {
        const from = u.where as { kind: 'slot'; id: string };
        addTask(s, { kind: 'toSampling', roles: [...WMS.movers], veh: [...WMS.floor], unit: uid, from, toKind: 'sampling', work: 0, prio: prioOf(s, 'toSampling', { lot: lot.id }), lot: lot.id });
      }
    }
  }
}

/** Что сделала задача лаборатории, когда кончилась. Не задача лаборатории — `false`. */
export function labDone(db: ContentDb, s: PlantState, t: Task, notices: Notice[]): boolean {
  switch (t.kind) {
    case 'toSampling': {
      const u = s.units[t.unit!];
      putUnit(s, u, t.to!);
      const sm = sampleOf(s, t.lot!);
      const n = u.items.filter(c => sm.plan.includes(c)).length;
      // паллета ждёт в шлюзе пробоотборной, пробы берут под ламинаром в самой пробоотборной (docs/specs/2026-10-view.md, 2а)
      const at = planOf(db, s.plan).room[planOf(db, s.plan).roomOf.sampling];
      addTask(s, { kind: 'sample', roles: [...QC.samplers], unit: u.id, from: { kind: 'point', x: at.x, z: at.z }, work: n * SAMPLE_WORK, prio: prioOf(s, 'sample', t), lot: t.lot });
      return true;
    }
    case 'sample': {
      const lot = s.lots[t.lot!];
      const m = db.materials[lot.material];
      const sm = sampleOf(s, lot.id);
      const u = s.units[t.unit!];
      // проба — с каждой тары из плана на этой паллете: тара вскрыта, масса списана с неё
      for (const cid of u.items) {
        if (!sm.plan.includes(cid)) continue;
        const c = s.containers[cid];
        const q = Math.min(m.sample, c.qty);
        c.qty -= q;
        c.opened = true;
        lot.sampled += q;
        sm.qty += q;
      }
      sm.left = sm.left.filter(id => id !== u.id);
      // из пробоотборной — обратно в карантин; балк, отобранный на месте, остаётся где стоит
      if (u.where.kind === 'slot') addTask(s, { kind: 'fromSampling', roles: [...WMS.movers], veh: [...WMS.floor], unit: u.id, from: t.from, toKind: coldOf(db, s.plan, m.id) ? 'cold' : 'quarantine', work: 0, prio: prioOf(s, 'fromSampling', { lot: lot.id }), lot: lot.id });
      if (sm.left.length === 0) {
        sm.taken = s.t;
        setLotStatus(s, lot, 'sampled');
        addTask(s, { kind: 'handover', roles: [...QC.samplers], from: labPlace(planOf(db, s.plan)), work: HANDOVER_WORK, prio: prioOf(s, 'handover', { lot: lot.id }), lot: lot.id });
      }
      return true;
    }
    case 'fromSampling': {
      const u = s.units[t.unit!];
      putUnit(s, u, t.to!);
      // решение могло прийти, пока паллета ждала места: сразу дальше
      settleLot(db, s, s.lots[t.lot!], u);
      return true;
    }
    case 'handover': {
      // пробы приняты в лаборатории: испытания по спецификации, действующей при отборе пробы (Б3а), — в очередь, по
      // времени отбора; испытание помнит её редакцию
      const lot = s.lots[t.lot!];
      const sm = sampleOf(s, lot.id);
      setLotStatus(s, lot, 'testing');
      const spec = inForce(db, 'specs', db.materials[lot.material].spec, momentOf(s.start, sm.taken ?? s.t).day);
      for (const line of db.specs[spec].tests) {
        const m = db.tests[line.test];
        const q: LabTest = { id: nextId(s, 'Q'), sample: sm.id, method: m.id, spec, state: 'queued', v: 0 };
        if (line.min !== undefined) q.min = line.min;
        if (line.max !== undefined) q.max = line.max;
        s.tests[q.id] = q;
        sm.tests.push(q.id);
        addTask(s, { kind: 'prep', roles: [...QC.analysts], ...(m.inst ? { inst: [m.inst] } : {}), from: t.from, work: m.prep + (m.unattended ? 0 : m.run), prio: prioOf(s, 'prep', { test: q.id }), test: q.id });
      }
      return true;
    }
    case 'prep': {
      const q = s.tests[t.test!];
      const m = db.tests[q.method];
      if (m.unattended && m.run > 0) {
        // прибор работает сам — и ночью; аналитик свободен
        q.state = 'run';
        q.v++;
        schedule(s.agenda, s.t + m.run, { kind: 'run', test: q.id, v: q.v });
      } else measured(db, s, q);
      return true;
    }
    case 'review': {
      const q = s.tests[t.test!];
      q.checker = t.people[0];
      q.state = 'done';
      q.done = s.t;
      q.pass = within({ test: q.method, min: q.min, max: q.max }, q.result!);
      // испытание шага расследования (часть 4): в решение по партии не входит
      if (q.inv) {
        invTestDone(db, s, q, notices);
        return true;
      }
      const sm = s.samples[q.sample];
      if (sm.tests.every(id => s.tests[id].state === 'done')) addTask(s, { kind: 'decide', roles: [...QC.heads], from: t.from, work: DECIDE_WORK, prio: prioOf(s, 'decide', { lot: sm.lot }), lot: sm.lot });
      return true;
    }
    case 'decide': {
      // политика по умолчанию: все испытания в пределах — разрешить; иначе — отклонить и открыть отклонение
      const lot = s.lots[t.lot!];
      const sm = sampleOf(s, lot.id);
      const out = sm.tests.filter(id => !s.tests[id].pass);
      const model = modelFor(db, s, lot, out);
      // журнал решений (Б5а): начальник ОКК — по испытаниям пробы, с результатами и пределами; решил тот, кто сделал
      // работу (Б5в): начальник ОКК, а в его отпуске — заместитель по смежной профессии, «и. о.»
      const by = t.people[0] ? s.people[t.people[0]] : undefined;
      const who = by ? { p: by.id, ...((QC.heads as readonly string[]).includes(by.role) ? {} : { io: true as const }) } : undefined;
      const tests: TestWhy[] = sm.tests.map(id => {
        const q = s.tests[id];
        return { test: q.method, ...(q.result !== undefined ? { result: q.result } : {}), ...(q.min !== undefined ? { min: q.min } : {}), ...(q.max !== undefined ? { max: q.max } : {}), pass: !!q.pass };
      });
      if (out.length === 0) {
        setLotStatus(s, lot, 'released');
        stockChanged(s);
        note(s, 'qc', { kind: 'lot', lot: lot.id, verdict: 'release', why: { tests } }, undefined, undefined, who);
        notices.push({ kind: 'lotReleased', lot: lot.id });
        // пробная партия одобрения пары (Б6ж): заблокирована до решения по досье, дальше — аудит
        trialDecided(db, s, lot, true, notices);
      } else if (model) {
        // результат вне спецификации у своей продукции — расследование (часть 4): партия ждёт его решения
        const inv = openInvestigation(db, s, model, lot, out, notices);
        note(s, 'qc', { kind: 'lot', lot: lot.id, verdict: 'investigate', inv: inv.id, dev: inv.deviation, why: { tests } }, undefined, undefined, who);
        return true;
      } else {
        setLotStatus(s, lot, 'rejected');
        // партию отклонили — отклонение решено с ней, у балка — и открытые отклонения серии (Б1г): оценивать нечего. Класс
        // (Б5е); у купленной партии — материал для подписи повтора и причина «партия поставщика», у своей — «не
        // установлена»; начальник ООК посмотрит, нужна ли CAPA
        const own = lot.batch !== undefined;
        const method = s.tests[out[0]]?.method;
        const d: Deviation = { id: nextId(s, 'D'), opened: s.t, kind: 'oos', lot: lot.id, ...(own ? {} : { material: lot.material }), tests: out, ...(method ? { test: method } : {}), status: 'closed', cls: openClass('oos'), cause: own ? 'none' : 'lot', capaDue: 'rule' };
        if (lot.batch) for (const x of openDevs(s, s.batches[lot.batch])) x.status = 'closed';
        s.deviations[d.id] = d;
        defect(s, 'deviations');
        defect(s, lot.batch ? 'batches' : 'lots');
        if (lot.batch) batchLost(s, s.batches[lot.batch]);
        note(s, 'qc', { kind: 'lot', lot: lot.id, verdict: 'reject', dev: d.id, why: { tests } }, undefined, undefined, who);
        notices.push({ kind: 'lotRejected', lot: lot.id, deviation: d.id });
        // пробная партия одобрения пары (Б6ж): отклонили — одобрение кончилось
        trialDecided(db, s, lot, false, notices);
      }
      for (const u of unitsOfLot(s, lot.id)) settleLot(db, s, lot, u);
      return true;
    }
    default:
      return false;
  }
}

/** Событие: прибор кончил работать сам. Устаревшая версия — ничего. */
export function runDone(db: ContentDb, s: PlantState, id: string, v: number) {
  const q = s.tests[id];
  if (!q || q.v !== v || q.state !== 'run') return;
  measured(db, s, q);
}

/** Прибор кончил работу: результат из ветви прибора, прибор свободен, результат — на проверку второму лицу. */
function measured(db: ContentDb, s: PlantState, q: LabTest) {
  const m = db.tests[q.method];
  const lot = s.lots[s.samples[q.sample].lot];
  q.result = measure(s, `qc/${q.inst ?? m.id}`, lot.truth[m.attr] ?? 0, m.sd);
  // происшествие сценария (часть 4): грубая ошибка испытания и отметки у записи и прибора
  incidentMeasured(db, s, q);
  if (q.inst) delete s.instruments[q.inst].test;
  q.state = 'review';
  addTask(s, { kind: 'review', roles: [...QC.reviewers], not: q.by ? [q.by] : [], from: labPlace(planOf(db, s.plan)), work: REVIEW_WORK, prio: prioOf(s, 'review', { test: q.id }), test: q.id });
}

/**
 * Паллета решённой партии — на своё место: разрешённое — на стеллаж ближе к шлюзу для материалов (ABC прототипа), в
 * холоде — остаётся в холоде; отклонённое — в зону отклонённого. Паллету, которую уже везут, — когда довезут.
 */
export function settleLot(db: ContentDb, s: PlantState, lot: Lot, u: Unit) {
  if (lot.status !== 'released' && lot.status !== 'rejected' && lot.status !== 'blocked') return;
  if (u.where.kind !== 'slot' || Object.values(s.tasks).some(x => x.unit === u.id)) return;
  const plan = planOf(db, s.plan);
  const at = plan.slot[u.where.id];
  const from: Place = { kind: 'slot', id: at.id };
  // заблокированная пробная партия (Б6ж) ждёт решения по досье на стеллаже, как разрешённая
  if (lot.status === 'released' || lot.status === 'blocked') {
    if (at.kind === 'storage' || coldOf(db, s.plan, lot.material)) return;
    const gate = plan.byKind.staging[0];
    addTask(s, { kind: 'putaway', roles: [...WMS.movers], veh: [...WMS.floor], unit: u.id, from, toKind: 'storage', near: { x: gate.x, z: gate.z }, work: 0, prio: PRIO.putaway, lot: lot.id });
  } else if (at.kind !== 'rejected') {
    addTask(s, { kind: 'move', roles: [...WMS.movers], veh: [...WMS.floor], unit: u.id, from, toKind: 'rejected', work: 0, prio: PRIO.putaway, lot: lot.id });
  }
}
