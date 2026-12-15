// Обмен между потоком отрисовки и потоком расчёта (docs/02-architecture.md, §10; устройство — как у «Больницы», её
// src/sim/protocol.ts). Завод считается в Web Worker, отрисовка — в основном потоке. Туда — команды, ход часов и какие
// виды панелей открыты; обратно — упакованный срез (pack.ts), извещения и изменившиеся виды (views.ts, 3б). Сообщения —
// structured clone; массив среза передаётся без копии.
// Сохранение ходит строкой: состояние с истинными свойствами партий окно не разбирает (§9) — его пишет и читает поток
// расчёта, со своими миграциями (src/engine/save.ts).
import type { RushResult } from './lab';
import type { Ymd } from '../engine/core/calendar';
import type { Id, Plant } from '../content/types';
import { DAY } from '../engine/core/calendar';
import { MORNING } from '../engine/engine';
import type { Prediction } from '../engine/plan/execution';
import type { PlanImpact, RunSum } from '../engine/plan/run';
import type { Command, Notice } from '../engine/types';
import type { BatchLabel } from './plan';
import type { ViewOut, ViewQuery } from './views';

export type ToSim =
  /** новая партия по сценарию */
  | { kind: 'start'; scenario: Id; seed?: number }
  /** открыть сохранение — снимок состояния строкой (src/engine/save.ts) */
  | { kind: 'load'; json: string }
  /** действие игрока или руководителя — как `apply` */
  | { kind: 'command'; cmd: Command }
  /**
   * кадр: часам игры прибавилось `seconds` игровых секунд (пауза — 0); движку — `budgetMs` мс. Не успел — часы завода
   * отстают и догоняют в следующих кадрах. `stop` — ключи извещений автопауз игрока (Б2а, `stopKey`): на таком извещении
   * поток встаёт сразу за его событием, а недожитое время пропадает
   */
  | { kind: 'tick'; seconds: number; budgetMs: number; stop?: string[] }
  /** сохранить: вернуть снимок */
  | { kind: 'save' }
  /** открытые виды панелей — весь набор (docs/specs/2026-10-panels.md, 3б): собрать и прислать со срезом */
  | { kind: 'views'; views: ViewQuery[] };

/**
 * План здания (Б7а): окно строит сцену и номера вещей среза из него. Поток шлёт его со срезом, когда объект плана
 * сменился, — после старта и загрузки, с Б7б — после правки стройки.
 */
export interface World {
  plan: Plant;
  rev: number;
  /** сценарий завода (Б9): окно берёт его отсюда — после старта и загрузки */
  scenario: string;
  /** первая дата завода: от её полуночи — время `t`; у завода из прежнего сценария кампании (Б9, шаг 4) — его дата */
  start: Ymd;
}

export type FromSim =
  /**
   * после каждого `tick`, `command` и `views`: срез, извещения, на сколько часы завода отстают от часов игры (игровые
   * секунды); виды панелей, которые изменились; `tick` — это ответ на `tick` (клиент держит в пути не больше одного);
   * `stopped` — `tick` встал на извещении автопаузы: часы завода — на его событии, отставания нет; `fresh` — первый срез
   * нового завода (после `start` и `load`): в нём все паллеты, прежние окно забывает
   */
  | { kind: 'slice'; buf: Int32Array; notices: Notice[]; lag: number; views?: ViewOut[]; rush?: RushResult; tick?: true; stopped?: true; fresh?: true; world?: World }
  /** ответ на `save`: снимок состояния строкой */
  | { kind: 'saved'; json: string }
  | { kind: 'error'; message: string };

/**
 * Поток прогона плана (docs/specs/2026-10-plan-run.md): снимок состояния строкой — как сохранение, окно его не разбирает;
 * варианты — команды игрока; горизонт, сутки, и число зёрен.
 */
export type ToPlan = { kind: 'run'; id: number; json: string; variants: Command[][]; days: number; seeds: number };

export type FromPlan =
  /**
   * итог варианта `index`, когда он готов: мгновение снимка, подписи его серий (номер серии или задания — каким он был к
   * снимку), сколько миллисекунд считался
   */
  | { kind: 'variant'; id: number; index: number; at: number; sum: RunSum; impact?: PlanImpact; prediction?: Prediction; batches: Record<string, BatchLabel>; ms: number }
  /** зерно `k` варианта `index` готово (Б5г): ход прогона по зёрнам */
  | { kind: 'seed'; id: number; index: number; k: number; ms: number }
  /** все варианты готовы */
  | { kind: 'done'; id: number; ms: number }
  | { kind: 'error'; id: number; message: string };

/**
 * Ключ извещения для автопауз (Б2а): его вид, а у вышедшего срока актива (Б3в) — вид и род актива: чьё это дело, зависит
 * от того, оборудование это, прибор лаборатории или датчик склада; у сверхурочных года на исходе (Б4а) и заявления
 * об увольнении (Б4в) — вид и отдел; у предложения руководителя (Б5б) — пост отдела и «до планёрки»: такое предложение
 * ждёт планёрку; у «Некому решить» (Б5в) — пост отдела руководителя; у отклонения (Б5е) — незначительное отдельно: мир
 * встаёт на критическом и существенном.
 */
export function stopKey(n: Notice): string {
  if (n.kind === 'proposal') return `proposal/${n.seat}${n.t % DAY < MORNING ? '/early' : ''}`;
  if (n.kind === 'deviation' && n.cls === 'minor') return 'deviation/minor';
  if (n.kind === 'noOne') return `noOne/${n.seat}`;
  // письмо сценария (Б9): встаёт мир на письме наставника
  if (n.kind === 'letter') return `letter/${n.from}`;
  // «Просят решить» и ответ на записку (Б5д): у того, кого спросили, и у поста, с которого записка
  if (n.kind === 'ask') return `ask/${n.seat}`;
  if (n.kind === 'memoDone') return `memoDone/${n.seat ?? 'director'}`;
  // совещание S&OP (Б6г): встаёт только открытое — план, который утвердил коллега, лишь извещение
  if (n.kind === 'sop') return n.open ? 'sop' : 'sop/approved';
  return n.kind === 'assetExpired' ? `${n.kind}/${n.family}` : n.kind === 'overtimeLow' || n.kind === 'resign' ? `${n.kind}/${n.dept}` : n.kind;
}
