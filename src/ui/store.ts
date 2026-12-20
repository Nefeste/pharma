// из bolnitsa: src/ui/store.ts @ e0a3491 — изменено: поля завода вместо больницы.
// Хранилище панелей: игра пишет сюда не чаще 10 раз в секунду, панели читают через `useSyncExternalStore`. Снимок
// неизменяемый: каждое `set` — новый объект.
import type { Signal } from '../sim/disruption';
import type { FindView } from '../sim/find';
import { type Action, DEFAULT_KEYS, type KeyMap } from '../app/keys';
import type { SaveRow } from '../app/saves';
import { useSyncExternalStore } from 'react';
import { type BuildHud, type BuildPick, NO_BUILD } from '../app/buildpick';
import type { EquipOp } from '../engine/equip';
import type { SelfInspectionCommand } from '../engine/inspection';
import type { Layer } from '../app/floor';
import type { Go, Pause } from '../app/pauses';
import type { Cue, Layer as SoundLayer } from '../app/sound';
import type { Dept, HeadId, Id, OvertimeMode, Plant, SeatId } from '../content/types';
import { DAY, type Ymd } from '../engine/core/calendar';
import { PLAN_DAYS } from '../engine/types';
import type { Command, DeptMode, EnvironmentAction, StopKey, ForkOpt, Head, PolicyValue, RecoveryPlan, Via } from '../engine/types';
import type { PlanImpact, RunSum } from '../engine/plan/run';
import type { Change, RouteChange } from '../engine/plan/schedule';
import type { Lang } from '../i18n';
import type { Quality } from '../render/view';
import type { WallMode } from '../render/world';
import type { DossierQuery, DossierView } from '../sim/dossier';
import type { MrpView } from '../sim/mrp';
import type { PortfolioView } from '../sim/portfolio';
import type { GoalsView } from '../sim/goals';
import type { ChronGo, ChronicleView, ChronScale } from '../sim/chronicle';
import type { LetterGo, LettersView } from '../sim/letters';
import type { SopView } from '../sim/sop';
import type { AndonView } from '../sim/andon';
import type { LossPick } from '../app/losses';
import type { FloorView, FloorWin } from '../sim/floor';
import type { InvView } from '../sim/inv';
import type { JournalView } from '../sim/journal';
import type { PoView } from '../sim/po';
import type { PoliciesView } from '../sim/policies';
import type { ShiftWeekView } from '../sim/shiftWeek';
import type { KpiView } from '../sim/kpi';
import type { ChartView, LabView, RushResult } from '../sim/lab';
import type { BatchLabel, GanttView, GhostView } from '../sim/plan';
import type { NowRow, NowView } from '../sim/now';
import type { RefView } from '../sim/ref';
import type { CashView, MorningView, TopView } from '../sim/report';
import type { CardView, StockQuery, StockView, Thing } from '../sim/views';
import type { Urgent } from './draft';

/** Шаги загрузки первого экрана (Б11, шаг 2) — по порядку `Game.create`: шрифт, база, первый срез потока, модели, люди, сцена. */
export const LOAD_STEPS = ['font', 'base', 'world', 'models', 'people', 'scene'] as const;
export type LoadStep = (typeof LOAD_STEPS)[number];

/** Отбор списка заданий (Б6а): в плане — до комплектовки; в работе; выпущены и отменены за 7 суток. */
export type JobsFilter = 'plan' | 'work' | 'done' | 'cancelled';

/** Скорости геймдизайна (§2): 0 — пауза; 1–4 — минута, 5 минут, 20 минут, 2 часа за секунду; 5 — «живое время» 1:1. */
export type Speed = 0 | 1 | 2 | 3 | 4 | 5;
export const LIVE: Speed = 5;

// Номер суток для игрока одинаков в ленте событий и у часов, без прогрева сценария.
export const campaignDay = (day: number, warm = 0) => 1 + Math.max(0, day - Math.round(warm / DAY));

export interface Hud {
  ready: boolean;
  error?: string;
  lang: Lang;
  version: string;
  /** план здания (Б7а): его присылает поток расчёта со срезом — после старта и загрузки */
  world?: Plant;
  /** дата начала и часы завода из последнего среза */
  start: Ymd;
  t: number;
  day: number;
  speed: Speed;
  /** промотка: «До утра» или «До события» (Б2а) */
  ff: boolean;
  ffTo: 'morning' | 'event';
  /** на сколько игровых минут расчёт отстаёт */
  lag: number;
  pauseReason?: string;
  /**
   * извещения; `stop` — на нём мир встал (автопауза, Б2а); `go` — куда ведёт щелчок: вещь, окно или доска расследования
   */
  notices: { id: number; t: number; text: string; stop?: true; go?: Go; sound?: Cue; signal?: Signal }[];
  debug: boolean;
  quality: Quality;
  /** модели машин и пол: детальные из Blender или простые кодом (#109) */
  art: 'blender' | 'code';
  /** стены: целые, срез у камеры, вниз */
  walls: WallMode;
  /** «меньше движения» (правило 6 ADR 0023 устава; src/app/motion.ts) */
  less: boolean;
  /**
   * звук (Б11, шаг 1; src/app/sound.ts): громкость 0–1 ступенями, «Подписи звуков» — звук извещения ещё и словом в полосе;
   * открыто ли меню; громкость и подписи запоминаются в окне
   */
  sound: { volume: number; captions: boolean; layers: Record<SoundLayer, number> };
  /** окно «Настройки» (Б13, шаг 1): открыто ли; масштаб интерфейса — 0,75…2 (src/app/scale.ts) */
  /** «Найти» (Б13, шаг 4): открыто ли, текст поля и ответ потока на него */
  find: { open: boolean; text: string; view?: FindView };
  settings: { open: boolean; scale: number; contrast: boolean; left: boolean; keys: KeyMap; keyNote?: { action: Action; code: string; fixed?: true; taken?: Action } };
  /** первый экран (Б11, шаг 2): сколько шагов загрузки прошло и какой идёт — настоящие шаги `Game.create` */
  load: { done: number; step: LoadStep };
  fps: number;
  cpuMs: number;
  gpuMs: number | null;
  /** строка состояния: авто-бенч и снимки */
  status: string;
  /** панель склада (3б): открыта ли, запрос и последний вид из потока расчёта */
  stock: { open: boolean; query: StockQuery; view?: StockView };
  /** выбранная вещь и её карточка (3б) */
  selected?: Thing;
  card?: CardView;
  cardFocus?: { section: 'capa' | 'title' };
  /** планёрка (3в): открыта ли, на какие сутки, вид */
  morning: { open: boolean; day?: number; view?: MorningView };
  /** эта игра (обёртка): мгновение завода и время окна (`performance.now`, мс) в начале — для итога игры на планёрке */
  session?: { from: number; real: number };
  /** автопаузы (Б2а): открыто ли меню; какие отключены — запоминается в окне (src/app/pauses.ts) */
  pauses: { open: boolean; off: Pause[] };
  /** панель кассы (3в): открыта ли, страница календаря, вид */
  cash: { open: boolean; page: number; view?: CashView };
  /** касса верхней полосы */
  top?: TopView;
  /** панель лаборатории (3г): открыта ли, вкладка; очередь и контрольная карта средней массы */
  lab: { rush?: RushResult; target?: Extract<LetterGo, { panel: 'lab' }>['target']; loadId?: number; open: boolean; tab: 'queue' | 'chart'; view?: LabView; chart?: ChartView; of?: { test: Id; product?: Id } };
  /** «Сейчас» (Б1б): открыта ли панель; вид — и при закрытой, пока открыта карточка или игрок смотрит работу */
  now: { open: boolean; shift?: number; room?: string; watch?: 'room' | 'due' | 'review'; view?: NowView };
  /**
   * журнал решений (Б5а): открыт ли; отбор по посту и автору; страница; запись, на которой открыли («Почему?»), — она
   * раскрыта; вид
   */
  journal: { open: boolean; delivery?: string; seat?: SeatId; who?: 'heads' | 'player' | 'memos'; page: number; focus?: number; view?: JournalView };
  /** окно «Заказ поставщику» (Б5б): открыто ли; поставщик и строки черновика — мг или шт.; вид */
  po: { open: boolean; supplier?: Id; lines: readonly { material: Id; qty: number }[]; view?: PoView };
  /** «Смотреть»: какую работу — строка «Сейчас» в мгновение, когда начали смотреть */
  watch?: NowRow;
  /**
   * расписание (3д): открыто ли; окно времени — с какого мгновения (нет — от полуночи, вслед за часами) и сколько суток;
   * вид; задание, которое тянут, и куда, — и его призрак; черновик (часть 5) — новые сроки заданий, ещё не команды: он
   * живёт и при закрытом окне
   */
  gantt: {
    open: boolean;
    from?: number;
    days: GanttDays;
    view?: GanttView;
    drag?: { batch: string; notBefore: number };
    ghost?: GhostView;
    draft: readonly Change[];
    /** срочные задания черновика (Б1г): командами `order` станут при «Утвердить» */
    urgent: readonly Urgent[];
    /** отмены черновика (Б6а): командами `cancel` станут при «Утвердить» */
    drop: readonly string[];
    /** маршрут черновика (Б7г): командами `route` станут при «Утвердить» */
    routes?: readonly RouteChange[];
    /** вкладка (Б6а): полосы расписания, список заданий или, с Б6б, план запуска, с Б6в — прогноз, с Б6д — материалы; отбор списка */
    tab?: 'jobs' | 'launch' | 'forecast' | 'mrp' | 'recovery';
    combo?: RecoveryPlan;
    savedPlans?: SavedRecovery[];
    reviewExecution?: boolean;
    recoverBatch?: string;
    source?: { stop?: StopKey; signal: Signal; row: { text: string; go?: Go }; existing: boolean };
    /** вид вкладки «Материалы» (Б6д): потребность в материалах — свой вид, дорогой, не чаще раза в секунду */
    mrp?: MrpView;
    /** «прогноз против факта» (Б6в): позиция или продукт; нет — первый продукт плана */
    fcKey?: string;
    jobs?: JobsFilter;
    /** чьи полосы подсвечены (Б6а): «Полосы» у строки вкладки «Задания» */
    focus?: string;
  };
  /** прогон плана (часть 5) */
  plan: PlanRun;
  /** доска расследования (часть 4б): открыта ли, какое расследование выбрано (нет — последнее открытое), вид */
  inv: { open: boolean; id?: string; view?: InvView };
  /** досье серии (Б1д): открыто ли, какая серия — номер `B<n>`, вид; окно — поверх остальных */
  dossier: { open: boolean; batch?: number; history?: DossierQuery['history']; view?: DossierView };
  /** экран «Кем вы будете» (3е): открыт ли, что отмечено */
  /** «Кем вы будете» (3е): открыт ли экран, отмеченные места и режимы их отделов, выбранные здесь (Б5б) */
  seats: { open: boolean; pick: SeatId[]; modes?: Partial<Record<Head, DeptMode>> };
  /** справочник завода (этап Б, Б1а): открыт ли, вкладка, вид */
  ref: { open: boolean; tab: RefTab; view?: RefView };
  /** окно «Показатели» (Б5ж): открыто ли, вкладка — место, у какого показателя открыт «Почему?», вид */
  kpi: { open: boolean; tab: SeatId; why?: string; month?: number; week?: number; report?: ShiftWeekView; view?: KpiView };
  /**
   * окно «Политики» (Б5г): открыто ли, вкладка — руководитель, вид; черновик — новые значения по ключу политики и вещи;
   * прогон черновика на 13 неделях
   */
  policies: { open: boolean; tab?: Head; view?: PoliciesView; draft: Readonly<Record<string, PolicyValue>>; run: PolicyRun };
  /**
   * окно совещания S&OP (Б6г): открыто ли; черновик игрока — цели по продуктам на 6 месяцев, пока не утверждён; вид
   */
  sop: { open: boolean; draft?: Readonly<Record<Id, readonly number[]>>; view?: SopView };
  /** окно «Портфель» (Б7д): продукты-проекты, этапы, чего нет заводу */
  portfolio: { open: boolean; returning?: boolean; view?: PortfolioView };
  /** сценарий завода (Б9) — из потока; экран «Кампания» до выбора места; цели и итог сценария */
  scenario?: string;
  campaign: { open: boolean };
  goals: { open: boolean; view?: GoalsView };
  /** меню «Игра» (сохранения): открыто ли, ячейки — новые сверху, запись или загрузка идёт */
  menu: { open: boolean; rows: SaveRow[]; busy?: boolean };
  /** межсезонье (Б9, шаг 4): завод живёт сам от `from` до старта игрока `to`; `t` — где он сейчас */
  gap?: { from: number; to: number; t: number };
  /** письма сценария (Б9): панель и вид потока; открытое письмо — его номер */
  letters: { open: boolean; view?: LettersView; at?: string };
  /** хроника завода (Б10): масштаб главы и сколько глав назад */
  chronicle: { open: boolean; scale: ChronScale; back: number; view?: ChronicleView; exporting?: boolean };
  /**
   * слой слева (Б1и; геймдизайн, §3.6, §18): обычный вид; «Загрузка и OEE» — столбики, числа, доски «План — факт»;
   * «Узкие места» и «Проблемы» (Б1к) — таблички над местами, где серии ждут, и значки андона; «Потери» (Б1л) — столбики
   * часов потерь у мест; «Потоки — люди» (Б1г) — стрелки переходов людей между помещениями вместо перевозок паллет
   */
  layer: Layer;
  /**
   * вид «Пол» (Б1и): окно слоя — сегодня, вчера, 7 суток; вид потерь (Б1л); место, чьи потери раскрыты в блоке «Потери»
   * карточки; последний вид; метка под курсором — у столбика «Потерь» с его местом — и где был курсор, когда на неё навели
   */
  floor: { win: FloorWin; pick: LossPick; spot?: string; view?: FloorView; hover?: { thing: Thing; x: number; y: number; spot?: string } };
  /** вид «Андон» (Б1к): что не работает сейчас — пока включён слой «Проблемы»; подсказка — у `floor.hover` */
  andon: { view?: AndonView };
  /** пояснения при первом событии (Б1г): виды, которые игрок уже понял, — запоминаются в окне (src/app/firsts.ts) */
  firsts: readonly string[];
  /** стройка (Б7б): включена ли, выбор в панели, строки призрака и ответа, шаги отмены, потрачено, перестраиваемое */
  build: BuildHud;
}

/** Вкладки справочника завода: продукты, карты, оборудование, лаборатория, люди, контрагенты. */
export const REF_TABS = ['products', 'materials', 'recipes', 'equipment', 'places', 'lab', 'people', 'partners', 'docs'] as const;
export type RefTab = (typeof REF_TABS)[number];

export type SavedRecovery = { name: string; plan: RecoveryPlan };

export function hasDecisions(p: RecoveryPlan) {
  return !!(p.shifts.length || p.fast.length || p.measures?.length);
}

export function combinedReady(h: Hud) {
  const { combo, view, open } = h.gantt;
  return !!(open && combo && combo.at === h.t && view?.combined?.valid &&
    view.combined.key === JSON.stringify(combo) && holds(h, 'director'));
}

/**
 * Держит ли игрок место, чьи команды нужны: места не выбраны — всё можно, как до 3е; директор в прототипе отвечает за
 * всё. Окно гасит чужое, движок отказывает (src/engine/seats.ts, `foreign`).
 */
export function holds(h: Hud, seat: SeatId): boolean {
  const mine = h.top?.seats;
  return !mine || mine.includes('director') || mine.includes(seat);
}

/**
 * Прогон плана в окне (docs/specs/2026-10-plan-run.md): идёт ли; сколько вариантов — «как сейчас» и, если был черновик,
 * «черновик»; черновик, с которым прогнали, строкой — изменился с тех пор, и итог говорит о прежнем; мгновение снимка; итоги
 * вариантов по порядку; подписи серий снимка; сколько миллисекунд считал поток; ошибка.
 */
export interface PlanRun {
  running: boolean;
  variants: number;
  key?: string;
  at?: number;
  sums: (RunSum | undefined)[];
  impact?: PlanImpact;
  comparison?: { plans: SavedRecovery[]; impacts: (PlanImpact | undefined)[] };
  batches: Record<string, BatchLabel>;
  ms?: number;
  error?: string;
}

export const NO_RUN: PlanRun = { running: false, variants: 0, sums: [], batches: {} };

/**
 * Прогон политик (Б5г): идёт ли; ход — вариант и сколько зёрен готово; черновик, с которым прогнали, строкой; мгновение
 * снимка; итоги «как сейчас» и с черновиком; ошибка.
 */
export interface PolicyRun {
  running: boolean;
  progress?: { index: number; k: number };
  key?: string;
  at?: number;
  sums: (RunSum | undefined)[];
  ms?: number;
  error?: string;
}

export const NO_POLICY_RUN: PolicyRun = { running: false, sums: [] };

/** Прогон политик (Б5г): 13 недель × 5 зёрен — на 13 неделях политика видна (замер спецификации, «Б5г»). */
export const POLICY_RUN = { days: 91, seeds: 5 };

/** Прогон плана в прототипе: 14 суток × 5 зёрен (спецификация прототипа, часть 5; геймдизайн, §9.5). */
export const PLAN_RUN = { days: PLAN_DAYS, seeds: 5 };

/** Окно расписания, суток: сегодня; вчера, сегодня и завтра; вчера, сегодня и неделя вперёд. */
export type GanttDays = 1 | 3 | 9;

/** Запрос склада по умолчанию: все партии по номеру, первая страница. */
export const STOCK: StockQuery = { view: 'stock', status: [], kinds: [], sort: 'code', desc: false, page: 0, lang: 'ru' };

export const initial: Hud = {
  ready: false,
  lang: 'ru',
  version: '',
  start: { y: 2027, m: 9, d: 1 },
  t: 0,
  day: 0,
  speed: 1,
  ff: false,
  ffTo: 'morning',
  lag: 0,
  notices: [],
  debug: false,
  quality: 'medium',
  art: 'code',
  walls: 'cut',
  less: false,
  sound: { volume: 0.7, captions: false, layers: { ui: 1, notices: 1 } },
  find: { open: false, text: '' },
  settings: { open: false, scale: 1, contrast: false, left: false, keys: { ...DEFAULT_KEYS } },
  load: { done: 0, step: 'font' },
  fps: 0,
  cpuMs: 0,
  gpuMs: null,
  status: '',
  stock: { open: false, query: STOCK },
  morning: { open: false },
  pauses: { open: false, off: [] },
  cash: { open: false, page: 0 },
  lab: { open: false, tab: 'queue' },
  now: { open: false },
  journal: { open: false, page: 0 },
  po: { open: false, lines: [] },
  gantt: { open: false, days: 3, draft: [], urgent: [], drop: [] },
  plan: NO_RUN,
  inv: { open: false },
  dossier: { open: false },
  seats: { open: false, pick: [] },
  ref: { open: false, tab: 'recipes' },
  kpi: { open: false, tab: 'director' },
  policies: { open: false, draft: {}, run: NO_POLICY_RUN },
  sop: { open: false },
  portfolio: { open: false },
  campaign: { open: false },
  goals: { open: false },
  menu: { open: false, rows: [] },
  letters: { open: false },
  chronicle: { open: false, scale: 'day', back: 0 },
  layer: 'plain',
  floor: { win: 'today', pick: 'all' },
  andon: {},
  firsts: [],
  build: NO_BUILD,
};

export interface Actions {
  setSpeed(s: Speed): void;
  /** промотка до 08:00 (5); до первого события автопаузы (6, Б2а) */
  untilMorning(): void;
  untilEvent(): void;
  /** меню автопауз: открыть или закрыть; включить или отключить автопаузу — запоминается в окне */
  togglePauses(): void;
  setPause(p: Pause, on: boolean): void;
  /** щелчок по извещению: к вещи, в окно или на доску расследования */
  go(g: Go): void;
  setQuality(q: Quality): void;
  /** пресет, выбранный игроком: применить и запомнить (src/app/preset.ts) */
  pickQuality(q: Quality): void;
  setWalls(m: WallMode): void;
  /** «меньше движения»: включить или выключить — запоминается в окне (src/app/motion.ts) */
  setLess(on: boolean): void;
  /** меню звука: открыть или закрыть; громкость и «Подписи звуков» — запоминаются в окне (src/app/sound.ts) */
  toggleSettings(): void;
  /** масштаб интерфейса (Б13, шаг 1): ступень 0,75…2 — на ходу, запоминается в окне (src/app/scale.ts) */
  setScale(k: number): void;
  /** повышенный контраст и мышь «для левой руки» (Б13, шаг 2) — запоминаются в окне (src/app/access.ts) */
  setContrast(on: boolean): void;
  setLeft(on: boolean): void;
  /** клавиши (Б13, шаг 3): дать действию клавишу — или отказ в `keyNote`; все по умолчанию */
  bindKey(a: Action, code: string): void;
  resetKeys(): void;
  /** все окна — на место (Б13, шаг 3): второй путь у двойного щелчка по заголовку */
  windowsHome(): void;
  /** «Найти» (Б13, шаг 4): открыть или закрыть (Ctrl+F); текст поля */
  toggleFind(): void;
  findText(text: string): void;
  /** громкость слоя звука (Б13, шаг 2) — доля общей */
  setSoundLayer(l: SoundLayer, v: number): void;
  /** язык окна (Б12, шаг 1): RU или EN — на ходу, запоминается в окне (src/app/lang.ts) */
  setLang(l: Lang): void;
  setVolume(v: number): void;
  setCaptions(on: boolean): void;
  /** модели: детальные из Blender или простые кодом — машины и пол пересобираются */
  setArt(a: 'blender' | 'code'): void;
  toggleDebug(): void;
  /** авто-бенч; без vsync — перезапуск оболочки с ключом `--uncapped` */
  bench(uncapped: boolean): void;
  /** панель склада: открыть или закрыть; сменить фильтр, сортировку, страницу */
  toggleStock(): void;
  setStock(patch: Partial<Omit<StockQuery, 'view'>>): void;
  /** выбрать вещь (`undefined` — снять выбор) */
  select(t: Thing | undefined): void;
  /** камера — к паллете, паллета — выбрана */
  showUnit(n: number): void;
  /** камера — к вещи (паллета, машина, оборудование, фура во дворе), вещь — выбрана */
  show(t: Thing, focus?: 'capa' | 'title'): void;
  follow(t: Thing, from: HTMLElement, focus?: 'capa'): void;
  /** планёрка: открыть последнюю; закрыть — и включить скорость, что была до паузы планёрки */
  openMorning(): void;
  closeMorning(resume: boolean): void;
  /** панель кассы: открыть или закрыть; страница календаря */
  toggleCash(): void;
  setCashPage(page: number): void;
  /** панель лаборатории: открыть или закрыть; вкладка; поднять пробу партии — команда `rush` */
  toggleLab(): void;
  /** «Сейчас»: открыть или закрыть (N) */
  toggleNow(): void;
  showShift(line?: number, watch?: Hud['now']['watch'], room?: string): void;
  /**
   * журнал решений (Б5а): открыть или закрыть (J); открыть на записи — «Почему?» в карточке и на планёрке; отбор по посту и
   * автору, страница
   */
  toggleJournal(): void;
  openJournal(focus?: number, delivery?: string): void;
  setJournal(patch: { seat?: SeatId | null; who?: 'heads' | 'player' | 'memos' | null; page?: number }): void;
  /**
   * служебная записка (Б5д): команды чужого отдела — его руководителю, ответ в его час; отозвать записку без ответа;
   * ответ на «Просят решить» — вариант и, у переноса визита, день
   */
  memo(cmds: Command[]): void;
  withdraw(n: number): void;
  answerFork(n: number, opt: ForkOpt, day?: number): void;
  /** «Смотреть» работу по ключу строки «Сейчас»: камера к месту, ×1, пока работа не кончится; затем — прежняя скорость */
  watch(key: string): void;
  unwatch(): void;
  setLabTab(tab: 'queue' | 'chart'): void;
  /** карта лаборатории: методика и у испытания балка — продукт (Д1) */
  setLabChart(test: Id, product?: Id): void;
  passReview(test: string, person?: string): void;
  rush(lot: string): void;
  /** политика отдела «Сверхурочные» (Б4а) — команда `overtime` */
  overtime(dept: Dept, mode: OvertimeMode): void;
  /** заказать вывоз отклонённого (Б1з) — команда `waste` */
  waste(): void;
  /** ответ на предложение руководителя (Б5б): «Принять» или «Отклонить» записи журнала `n` */
  answer(n: number, ok: boolean): void;
  /** режим отдела руководителя (Б5б) — команда `mode` */
  setMode(head: Head, mode: DeptMode): void;
  /** «Заменить» узел машины вне отказа (Б5б) — команда `maintain`: машина и узел по именам плана */
  maintain(machine: string, part: string): void;
  /**
   * окно «Заказ поставщику» (Б5б): открыть или закрыть; поставщик и строки черновика; «Предложить» — строки правила
   * снабжения у этого поставщика; «Отправить» — команда `po`
   */
  togglePo(): void;
  /** режим отдела места на экране «Кем вы будете» (Б5б): команды `mode` уйдут с «Взять» */
  pickMode(head: Head, mode: DeptMode): void;
  setPo(patch: { supplier?: Id; lines?: readonly { material: Id; qty: number }[] }): void;
  suggestPo(): void;
  sendPo(): void;
  /** перевод человека на другой график (Б4б): номер человека, как в срезе */
  roster(person: number, shift: Id): void;
  /**
   * найм и увольнение (Б4в): открыть вакансию — роль, график, канал; закрыть её; принять кандидата с испытанием
   * на столько месяцев; уволить — по соглашению, не выдержал испытание или отпустить раньше
   */
  vacancy(role: Id, shift: Id, via: Via, memo?: boolean): void;
  closeVacancy(id: string, memo?: boolean): void;
  /** «Одобрить пару» (Б6ж): пара-кандидат — документы, пробная партия, аудит, изменение досье */
  approvePair(pair: string): void;
  hire(candidate: string, trial: number, memo?: boolean): void;
  dismiss(person: number, why: 'agree' | 'trial' | 'early'): void;
  /**
   * отпуска (Б4г): часть — добавить с дня на столько дней, перенести на другой день, убрать, сменить или снять
   * заместителя (номер человека); смежная профессия — обучить или снять. `memo` — пост отдела роли не у игрока: команда
   * уходит служебной запиской его руководителю (Б5д)
   */
  leaveAdd(person: number, from: number, days: number, memo?: boolean): void;
  leaveMove(person: number, part: string, from: number, memo?: boolean): void;
  leaveDrop(person: number, part: string, memo?: boolean): void;
  leaveDeputy(person: number, part: string, deputy?: number, memo?: boolean): void;
  also(person: number, role: Id, on: boolean, memo?: boolean): void;
  /** заместитель руководителя (Б5в): назначить — номер человека, снять — `null`; команда `deputy` */
  deputy(head: HeadId, person: number | null): void;
  /**
   * расписание: открыть или закрыть; окно — сутки, трое, неделя; на сутки назад, вперёд, к сегодня (0); тянуть задание —
   * призрак с новым сроком; отпустить — строка черновика; отменить; утвердить черновик — команды `shift`; сбросить его
   */
  toggleGantt(): void;
  setGanttDays(days: GanttDays): void;
  moveGantt(dir: -1 | 0 | 1): void;
  drag(batch: string, notBefore: number): void;
  drop(): void;
  /** маршрут (Б7г): стадию серии — на единицу в черновик */
  routeDraft(batch: string, stage: number, unit: string): void;
  /** маршрут (Б7г) из досье: единица стадии или «решит правило» — команда поста производства или директора */
  routeUnit(batch: string, stage: number, unit?: string): void;
  cancelDrag(): void;
  approveDraft(): void;
  resetDraft(): void;
  /** прогон плана: «как сейчас» и черновик, если он есть, — во втором потоке; прервать */
  runPlan(compare?: boolean): void;
  stopPlan(): void;
  /**
   * доска расследования: открыть или закрыть; открыть на расследовании; шаг — команда `investigate`; решение — команда
   * `conclude`
   */
  toggleInv(): void;
  openInv(id: string): void;
  /** досье серии `B<n>` — поверх остальных окон; закрыть */
  openDossier(batch: number): void;
  reviewDossier(history?: DossierQuery['history']): void;
  closeDossier(): void;
  /** справочник завода: открыть или закрыть (F1), вкладка */
  toggleRef(): void;
  setRefTab(tab: RefTab): void;
  /**
   * окно «Показатели» (Б5ж): открыть или закрыть (K), вкладка, «Почему?» показателя — тот же ещё раз закрывает; месяц —
   * закрытый по мгновению начала, нет — нынешний; открыть на месяце — рычаг «Итогов месяца»
   */
  toggleKpi(): void;
  /**
   * окно «Политики» (Б5г): открыть или закрыть (P), вкладка руководителя; новое значение — в черновик (то же, что сейчас, —
   * из черновика); прогнать черновик и «как сейчас» на 13 неделях, прервать; применить — команды `policy`; сбросить
   */
  togglePolicies(): void;
  setPolicyTab(head: Head): void;
  draftPolicy(policy: Id, of: string | undefined, value: PolicyValue): void;
  runPolicies(): void;
  stopPolicies(): void;
  applyPolicies(): void;
  resetPolicies(): void;
  /**
   * окно совещания S&OP (Б6г): открыть или закрыть (O); цель клетки — продукт, месяц по порядку и сутки — в черновик;
   * сбросить черновик; «Утвердить» — команда `sop` с показанным планом
   */
  toggleSop(): void;
  /** окно «Портфель» (Б7д) и команды проекта директора: начать, остановить, решение протокола */
  togglePortfolio(): void;
  projectStart(product: Id): void;
  projectStop(id: string): void;
  projectSell(id: string, sell: boolean): void;
  /**
   * стройка (Б7б): включить или выйти (B; выход — «Готово»); выбор в панели — инструмент, тип и класс, дверь, зона, ряд
   * стеллажа; отменить шаг (Ctrl+Z); «Готово» — перестраиваемое помещение снова работает
   */
  toggleBuild(): void;
  buildPick(patch: Partial<BuildPick>): void;
  buildUndo(): void;
  buildDone(): void;
  setSopCell(product: Id, i: number, days: number): void;
  resetSop(): void;
  approveSop(): void;
  /** перенести визит подрядчика к активу на день (Б5г) — команда `visit` */
  moveVisit(asset: string, day: number): void;
  /** оборудование (Б7в) — команда `equip` места директора */
  equip(op: EquipOp): void;
  setKpiTab(tab: SeatId): void;
  kpiWhy(id: string): void;
  setKpiMonth(month?: number): void;
  openKpi(month?: number, week?: number): void;
  investigate(inv: string, step: string): void;
  conclude(inv: string, cause: string, fate: 'reject' | 'release'): void;
  /**
   * решение по серии на выпуске (Б1г) — команда `release`; оценка влияния отклонения — команда `assess`; срочное
   * задание позиции — в черновик расписания, расписание открывается; слой «Потоки — люди» — включить или снять;
   * пояснение при первом событии — «Понятно»
   */
  release(batch: string, decision: 'release' | 'reject' | 'hold'): void;
  assess(dev: string, verdict: 'none' | 'reject', cause?: string): void;
  /**
   * отклонения и CAPA (Б5е): класс отклонения — команда `classify`; CAPA из каталога — `capa`; выполнить CAPA отдела, чей
   * пост у игрока, — `capaRun`
   */
  classify(dev: string, cls: 'critical' | 'major' | 'minor'): void;
  capa(dev: string, action: string): void;
  capaRun(capa: string): void;
  /** уставка режима стадии карты или скорости блистерной позиции (Б1ж) — команда `setpoint` */
  setpoint(x: { recipe: Id; stage: string; param: string; value: number } | { sku: Id; value: number }): void;
  /** срочное задание черновика (Б1г); под заказ покупателя (Б6а) */
  urgent(recipe: Id, sku: Id, order?: string, at?: number): void;
  /** задания на серию (Б6а): вкладка окна расписания, отбор списка, «Отменить» в черновике, отмена из карточки */
  ganttTab(tab?: Hud['gantt']['tab']): void;
  reviewExecution(): void;
  ventilation(room: string, eco: boolean): void;
  roomChoice(line: string, at: number, action: EnvironmentAction): void;
  stopChoice(stop: StopKey, choice: 'keep' | 'priority'): void;
  recoverNotice(id: number | StopKey): void;
  recoverBatch(batch: string): void;
  recoverDraft(): void;
  combineRecovery(blank?: boolean): void;
  saveRecovery(name: string): void;
  openRecovery(name: string): void;
  deleteRecovery(name: string): void;
  editRecovery(plan: RecoveryPlan): void;
  /**
   * прогноз продаж (Б6в): позиция или продукт «прогноза против факта»; правка прогноза планирования — команда `forecast`
   * (без ящиков — снять), с чужого поста — записка начальнику отдела планирования; политика способа или спроса — `policy`
   */
  fcKey(key: string): void;
  fcEdit(sku: Id, m: number, cases?: number, memo?: boolean): void;
  fcPolicy(policy: Id, value: string): void;
  /** полосы задания в расписании (Б6а): вкладка полос, окно — с их начала, сами — подсвечены */
  ganttBars(batch: string, at: number): void;
  jobsFilter(f: JobsFilter): void;
  dropJob(batch: string): void;
  cancelJob(batch: string): void;
  /** «Заказать» вкладки «Материалы» (Б6д): окно «Заказ поставщику» со строками плановых заказов поставщика */
  mrpOrder(supplier: Id, lines: readonly { material: Id; qty: number }[]): void;
  /** «Ускорить» и «Отменить» заказ поставщику в пути (Б6д): команда поста «Снабжение и склад» или записка */
  expedite(po: string, memo?: boolean): void;
  cancelPo(po: string, memo?: boolean): void;
  toggleFlows(): void;
  /** слой слева (Б1и): выбрать; следующий по кругу — клавиша L; окно слоя данных */
  setLayer(l: Layer): void;
  nextLayer(): void;
  setFloorWin(w: FloorWin): void;
  /** вид потерь слоя «Потери» (Б1л) */
  setLossPick(p: LossPick): void;
  /** раскрыть место в блоке «Потери» карточки (Б1л) */
  setLossSpot(spot: string): void;
  /** планёрка (Б1л): к месту главной потери — его карточка с блоком «Потери» за вчера */
  showSpot(spot: string): void;
  understood(kind: string): void;
  /** экран «Кем вы будете»: открыть — мир на паузе; отметить место; взять отмеченные — команда `seat`; закрыть без смены */
  /** экран «Кампания» (Б9): начать сценарий; окно целей сценария — открыть или закрыть */
  pickScenario(id: string): void;
  toggleGoals(): void;
  selfInspection(cmd: SelfInspectionCommand): void;
  /** меню «Игра»: сохранить, загрузить, удалить (docs/specs/2026-10-vertical-slice.md, «Сохранения») */
  toggleMenu(): void;
  /** переход кампании (Б9, шаг 4): завод — в следующий сценарий, межсезонье — до его старта */
  nextScenario(): void;
  saveGame(): void;
  loadGame(slot: string): void;
  deleteGame(slot: string): void;
  /** письма (Б9): панель; открыть письмо — прочитано; «Показать», «Пропустить», «Пропустить обучение» */
  toggleLetters(): void;
  toggleChronicle(): void;
  chronicleAt(scale: ChronScale, back: number): void;
  /** открыть хронику на главе (Б10): строка планёрки — вчерашние сутки */
  showChronicle(scale: ChronScale, back: number): void;
  chronicleGo(go: ChronGo): void;
  /** «Сохранить хронику» (шаг 2): вся хроника текстовым файлом */
  exportChronicle(): void;
  readLetter(id: string): void;
  showLetter(go: LetterGo): void;
  skipLetter(id: string): void;
  skipTutorial(): void;
  openSeats(): void;
  pickSeat(seat: SeatId): void;
  takeSeats(): void;
  closeSeats(): void;
}

export class Store {
  private state: Hud = initial;
  private listeners = new Set<() => void>();

  get = () => this.state;

  set(patch: Partial<Hud>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
}

export function useHud(store: Store): Hud {
  return useSyncExternalStore(store.subscribe, store.get);
}
