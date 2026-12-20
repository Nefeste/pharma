// Места игрока (docs/specs/2026-10-panels.md, 3е; геймдизайн, §29.2–29.4): директор и четыре поста. Игрок берёт одно
// место или несколько из тех, что даёт сценарий; у каждого поста свои команды, чужая команда игрока — отказ с причиной.
// Работа отделов идёт по правилам движка: место даёт команды, мерило и режимы своих отделов (Б5б, heads.ts). Журнал мест —
// кто и когда что держал: по нему считают итог поста за время на месте.
import { type ContentDb, type Dept, SEATS, type SeatId } from '../content/types';
import { staleAsks } from './heads';
import { HEAD_SEAT, recordOf } from './journal';
import { colleagueTargets } from './modes';
import { policyHead } from './policies';
import type { Command, Notice, PlantState } from './types';

/** Чья команда — пост, к которому она относится; ход времени и выбор места — ничьи; политика отдела — пост отдела. */
export const OWNER: Partial<Record<Command['kind'], SeatId>> = {
  next: 'director',
  order: 'production',
  shift: 'production',
  recoverPlan: 'director',
  ventilation: 'director',
  roomChoice: 'director',
  stopChoice: 'director',
  cancel: 'production',
  // правка прогноза планирования (Б6в) — пост планирования
  forecast: 'production',
  // план S&OP (Б6г) — директор или пост планирования
  sop: 'production',
  pack: 'production',
  maintain: 'production',
  passReview: 'quality',
  rush: 'quality',
  release: 'quality',
  investigate: 'quality',
  conclude: 'quality',
  assess: 'quality',
  setpoint: 'quality',
  po: 'supply',
  // ускорить и отменить заказ поставщику (Б6д)
  expedite: 'supply',
  cancelPo: 'supply',
  waste: 'supply',
  visit: 'production',
  classify: 'quality',
  capa: 'quality',
  // одобрить пару-кандидата (Б6ж) — пост «Качество» или директор
  pairApprove: 'quality',
  // стройка (Б7б) — только директор
  site: 'director',
  // оборудование (Б7в) — тоже
  equip: 'director',
  // проект «Новый продукт» (Б7д) — тоже
  project: 'director',
};

/** Пост отдела (Б4а): производство, линию и техслужбу ведёт «Производство», ОКК и ООК — «Качество», склад — «Снабжение и склад». */
export const DEPT_SEAT: Record<Dept, SeatId> = { mes: 'production', line: 'production', maint: 'production', qc: 'quality', qa: 'quality', wms: 'supply' };

/**
 * Пост команды: у политики отдела — пост этого отдела, у режима и политики руководителя (Б5б, Б5г) — пост его отдела, у
 * перевода на другой график (Б4б), команд найма и увольнения (Б4в), частей отпуска и смежной профессии (Б4г) — пост
 * отдела роли (`dept`), у остальных — по виду команды.
 */
export function ownerOf(cmd: Command, dept?: Dept): SeatId | undefined {
  if (cmd.kind === 'overtime') return DEPT_SEAT[cmd.dept];
  if (cmd.kind === 'mode') return HEAD_SEAT[cmd.head];
  if (cmd.kind === 'deputy') return HEAD_SEAT[cmd.head];
  if (cmd.kind === 'policy') {
    const head = policyHead(cmd.policy);
    return head && HEAD_SEAT[head];
  }
  if (cmd.kind === 'roster' || cmd.kind === 'vacancy' || cmd.kind === 'agency' || cmd.kind === 'close' || cmd.kind === 'hire' || cmd.kind === 'dismiss' || cmd.kind === 'leave' || cmd.kind === 'also') return dept && DEPT_SEAT[dept];
  return OWNER[cmd.kind];
}

/** Роль, о которой команда найма (Б4в), перевода (Б4б) или отпуска (Б4г): её отдел — чей пост. */
export function roleOf(s: PlantState, cmd: Command): string | undefined {
  switch (cmd.kind) {
    case 'roster':
    case 'dismiss':
    case 'leave':
    case 'also':
      return s.people[cmd.person]?.role;
    case 'vacancy':
      return cmd.role;
    case 'close':
    case 'agency':
      return s.hiring.vacancies[cmd.vacancy]?.role;
    case 'hire':
      return s.hiring.candidates[cmd.candidate]?.role;
    default:
      return undefined;
  }
}

/**
 * Держит ли игрок пост отдела `dept` (или директора) — тогда коллега этого поста ждёт его решений (Б4в); места не
 * выбраны — ведут коллеги.
 */
export function playerHolds(s: PlantState, dept: Dept): boolean {
  const h = held(s);
  return !!h && (h.includes('director') || h.includes(DEPT_SEAT[dept]));
}

/** Ведёт ли расследование игрок (Б5д): ответил «Веду сам» и держит «Качество» или место директора. */
export function playerLeads(s: PlantState, inv: { lead?: 'player' }): boolean {
  const h = held(s);
  return inv.lead === 'player' && !!h && (h.includes('director') || h.includes('quality'));
}

/** Места, которые игрок держит сейчас; ещё не выбирал — `undefined`. */
export function held(s: PlantState): SeatId[] | undefined {
  return s.seats?.filter(x => x.to === undefined).map(x => x.seat);
}

/**
 * Чьё место нужно, чтобы игрок отдал команду, если сейчас оно не его; можно — `undefined`. Ничья команда — можно всегда;
 * места не выбраны — можно всё, как до 3е; директор в прототипе отвечает за всё. Команды сценария и коллег не проверяются.
 */
export function foreign(s: PlantState, cmd: Command, db?: ContentDb): SeatId | undefined {
  const role = roleOf(s, cmd);
  const own = cmd.kind === 'accept' || cmd.kind === 'decline' ? askOwner(s, cmd.n) : cmd.kind === 'answer' ? forkOwner(s, cmd.n) : cmd.kind === 'capaRun' ? capaOwner(s, cmd.capa) : ownerOf(cmd, role ? db?.roles[role]?.dept : undefined);
  if (!own || ('by' in cmd && cmd.by !== undefined && cmd.by !== 'player')) return undefined;
  const h = held(s);
  return !h || h.includes('director') || h.includes(own) ? undefined : own;
}

/** Пост ответа на предложение (Б5б): пост отдела руководителя, который предложил; записи нет — ничей, отказ даст команда. */
function askOwner(s: PlantState, n: number): SeatId | undefined {
  const r = recordOf(s, n);
  return r && r.by !== 'player' ? HEAD_SEAT[r.by] : undefined;
}

/** Пост исполнения CAPA (Б5е): пост отдела её исполнителя; CAPA нет — ничей, отказ даст команда. */
export function capaOwner(s: PlantState, capa: string): SeatId | undefined {
  const c = s.capas?.[capa];
  return c ? HEAD_SEAT[c.head] : undefined;
}

/** Пост ответа на вопрос «Просят решить» (Б5д): кого спросили — пост развилки или директор; вопроса нет — ничей. */
function forkOwner(s: PlantState, n: number): SeatId | undefined {
  return recordOf(s, n)?.q?.to;
}

/**
 * Команда «место»: набор мест игрока целиком. Записи мест, которых в наборе нет, закрываются этой минутой; новые
 * открываются в порядке мест; то же место — та же запись. Отказы: пустой набор, место, которого сценарий не даёт.
 */
export function seatCommand(db: ContentDb, s: PlantState, cmd: Extract<Command, { kind: 'seat' }>, notices: Notice[]) {
  const want = new Set(cmd.seats);
  if (want.size === 0) return notices.push({ kind: 'refused', cmd: 'seat', why: 'empty' });
  const offered = db.scenarios[s.scenario].seats;
  const bad = [...want].find(x => !SEATS.includes(x) || !offered.includes(x));
  if (bad) return notices.push({ kind: 'refused', cmd: 'seat', why: 'noSeat', detail: bad });
  const had = playerHolds(s, 'qa');
  const log = (s.seats ??= []);
  for (const x of log) if (x.to === undefined && !want.has(x.seat)) x.to = s.t;
  for (const id of SEATS) if (want.has(id) && !log.some(x => x.seat === id && x.to === undefined)) log.push({ seat: id, from: s.t });
  // игрок ушёл с поста «Качество и технология» — коллега технологии держит цель (Б1ж) или оставляет уставки (Б5г)
  if (had && !playerHolds(s, 'qa')) colleagueTargets(db, s, notices);
  // пост отпущен (Б5б): открытые предложения его руководителей устарели — они решат в свой час
  staleAsks(s);
}
