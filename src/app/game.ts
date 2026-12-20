// Игра в окне (docs/02-architecture.md, §10): база, поток расчёта, 3D-вид, часы и скорости, ввод, панели. Устройство —
// как у «Больницы» (её src/app/game.ts): окно не считает завод, оно шлёт ход часов и команды и рисует срез. Всё, что знает
// игра, — здесь; панели только читают хранилище и просят.
import { type Disk, gzip, listSlots, nextManual, pageDisk, readSlot, removeSlot, type SaveMeta, type ShellSaves, writeAuto, writeSlot } from './saves';
import { lettersOf } from '../engine/letters';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { ContentDb, Scenario } from '../content/types';
import { DAY, momentOf } from '../engine/core/calendar';
import { stableJson } from '../engine/core/hash';
import { MORNING } from '../engine/engine';
import { pointAlong } from '../engine/nav';
import { planOf, straight } from '../engine/plant';
import { isDisruption, type Disruption } from '../sim/disruption';
import type { Command, DeptMode, Head, Notice } from '../engine/types';
import type { Prediction } from '../engine/plan/execution';
import type { RunSum } from '../engine/plan/run';
import { dayText, durText, hText, type Lang, money, named, qtyText, setLang, T, whenText } from '../i18n';
import { chronicleText } from '../ui/Chronicle';
import { saveBlob, saveText, shotName } from './savetext';
import { bakeLook, lodOf, packPeople } from '../render/bake';
import type { ArtIndex } from '../render/blender';
import { AT, camDetail, type Detail, speedDetail, stepDetail, type Weights } from '../render/detail';
import { type Layout, layoutOf, levelY } from '../render/layout';
import type { PalletView } from '../render/loads';
import { Ghosts } from '../render/ghost';
import { Stage } from '../render/stage';
import { forkY } from '../render/vehicles';
import type { Quality } from '../render/view';
import type { WallMode } from '../render/world';
import type { Outline } from '../render/select';
import { type Slice, SimClient } from '../sim/client';
import { unpack } from '../sim/pack';
import { PlanClient } from '../sim/planClient';
import type { Thing, ViewQuery } from '../sim/views';
import { assetClass, workName } from '../ui/assets';
import { capaName, headText } from '../ui/capa';
import { useDb } from '../ui/db';
import { cancelsOf, commandsOf, draftKey, freshOf, ordersOf, prune, pruneDrop, pruneRoutes, routesOf, toggleDrop, upsert, upsertRoute } from '../ui/draft';
import { draftCommands, draftKey as policyKey, sameValue } from '../ui/policy';
import { canSave, restorePlans } from '../ui/recoveryPlans';
import { type Actions, campaignDay, combinedReady, hasDecisions, holds, type Hud, LIVE, LOAD_STEPS, NO_POLICY_RUN, NO_RUN, PLAN_RUN, POLICY_RUN, type Speed, type Store } from '../ui/store';
import { type ArtMode, loadArt } from './art';
import { Builder, type Cell, clsName, resultText, thingName, whyText } from './build';
import { Labels } from './labels';
import { keepFirsts, keptFirsts } from './firsts';
import { andonBoxes, andonMarks, barBoxes, DATA_LAYERS, midSpot, nextLayer, plateBoxes, platesOf } from './floor';
import { lossBoxes } from './losses';
import { fillsOf, Flows, lineArrows, moveArrows, movesOf, peopleMoves } from './flows';
import { type Movers, moversAt, taskIcons } from './movers';
import { stopKey, type World } from '../sim/protocol';
import { EVENT_CAP, type Go, goOf, keepOff, keptOff, stopKinds } from './pauses';
import { keepLess, keptLess, systemLess } from './motion';
import { keepLang } from './lang';
import { type Cue, keepLayer, keepSound, keptCaptions, keptLayer, keptVolume, LAYERS, noticeCue, Sound, sliceCue, volumeOf } from './sound';
import { ACCESS, applyContrast, keepFlag, sceneButton } from './access';
import { actionOf, bind, DEFAULT_KEYS, keepKeys, type Action } from './keys';
import { keep, windowKeep } from './preset';
import { applyScale, keepScale } from './scale';
import { type Box, machineBoxes, nearest, palletBoxes, pick, same, type Spot, truckBoxes, type V3 } from './pick';
import { carriedOf, dockFront, palletsOf, SceneState } from './scene';
import { type TruckPose, Yard } from './yard';

/** Сценарий части 0 (content/scenarios/proto.yaml) и его план. */
export const SCENARIO = 'scn.proto';

/** Игровых секунд в секунду на каждой скорости (геймдизайн, §2). */
export const RATE: Record<Speed, number> = { 0: 0, 1: 60, 2: 300, 3: 1200, 4: 7200, 5: 1 };

/** Промотка: кусок игровых секунд на кадр и предел отставания, при котором поток получает новый кусок. */
/** Окно расписания закрыли или открыли: черновик, отмены, срочные задания, окно времени, вкладка и отбор остаются. */
const ganttKept = (g: Hud['gantt']) => ({ savedPlans: g.savedPlans, ...(g.combo ? { combo: g.combo, source: g.source } : {}), days: g.days, draft: g.draft, urgent: g.urgent, drop: g.drop, ...(g.routes ? { routes: g.routes } : {}), ...(g.from !== undefined ? { from: g.from } : {}), ...(g.tab ? { tab: g.tab } : {}), ...(g.jobs ? { jobs: g.jobs } : {}) });

const FF_CHUNK = 1800;
/** Ответ на команду окна — извещение не позже стольких мс после неё (гипотеза: срез идёт каждые 50–250 мс) */
const ANSWER_MS = 3000;
const FF_LAG = 900;

/** Мост к оболочке Electron (electron/preload.cjs); в браузере его нет. */
export interface ShellBridge {
  save(json: string): Promise<string>;
  saveShot(name: string, dataUrl: string): Promise<string>;
  metrics(): Promise<{ workingSetMB: number; privateMB: number; byType: Record<string, number> }>;
  info(): Promise<Record<string, unknown>>;
  firstFrame(ms: number): void;
  relaunch(args: string[]): void;
  args(): Promise<string[]>;
  /** сохранения в папке игры (docs/specs/2026-10-vertical-slice.md, «Сохранения») */
  saves?: ShellSaves;
  /** окно закрывают: страница сохраняется и зовёт `closeNow` */
  onClosing?(cb: () => void): void;
  closeNow?(): void;
}

declare global {
  interface Window {
    shell?: ShellBridge;
    __game?: Game;
    /** переполнения окна сейчас (Б12, шаг 2; src/app/overflow.ts) — для сценария в браузере */
    __overflow?: () => string[];
    __ready?: boolean;
    /** итог и ошибка авто-бенча, снимки — для бенча в Chromium без окна (tools/app/bench.mjs) */
    __benchResult?: unknown;
    __benchError?: string;
    __shots?: { name: string; dataUrl: string }[];
    /** стартовый замер кадра (preset.ts): на каком пресете мерили, сколько кадров, медиана, что выбрали — для сценария */
    __preset?: { from: string; frames: number; median: number; to: string };
  }
}

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

const MODELS = './assets/models';
type ModelIndex = ArtIndex & { people: string[] };

/**
 * Люди — модели CC0 из assets/models/people (assets/LICENSES.md): загрузить, запечь анимации и упростить для дальнего
 * плана, как в «Больнице» (её src/app/game.ts).
 */
async function loadPeople(index: ModelIndex) {
  const base = MODELS;
  await MeshoptSimplifier.ready;
  const raws = await Promise.all(index.people.map(async n => bakeLook((await loader.loadAsync(`${base}/people/${n}.glb`)) as never, n)));
  return { people: packPeople(raws, raws.map(r => lodOf(r, 0.25, MeshoptSimplifier))), names: index.people };
}

export class Game {
  stage!: Stage;
  client!: SimClient;
  /** поток прогона плана (часть 5): заводится к первому прогону; номер последнего «Прогнать план» */
  readonly planner = new PlanClient('./plan.js');
  private planSeq = 0;
  /** чей прогон идёт в потоке прогона: расписания (часть 5) или политик (Б5г) */
  planFor: 'gantt' | 'policies' = 'gantt';
  private predictions = new Map<string, Prediction>();
  private predictionRevision = -1;
  /** «как сейчас» прогона политик (Б5г) на снимке: снимок тот же — итог тот же, его не считают заново */
  private policyBase?: { json: string; sum: RunSum; at: number };
  /** идущий прогон политик: снимок и считают ли с ним «как сейчас» */
  private policyRun?: { json: string; withBase: boolean };
  scenario!: Scenario;
  /** зерно завода из адреса (`?seed=`) — для сценария в браузере; нет — зерно сценария */
  seed?: number;
  /** план здания от потока расчёта (Б7а), по которому построена сцена, и номер его правки */
  private world!: World;
  layout!: Layout;
  /** стройка (Б7б): инструмент, его призраки и подписи помещений */
  builder!: Builder;
  private ghosts!: Ghosts;
  private labels!: Labels;
  /** что видно на полу: паллеты, фуры, помещения — из срезов */
  readonly view = new SceneState();
  private shownVersion = -1;
  /** паллеты, которые сейчас везут: их нет на местах, они на вилах */
  private moving = '';
  /** частоты перевозок между зонами — для стрелок участка (2г) */
  readonly flows = new Flows();
  /** слой «Потоки — люди» (Б1г): переходы людей между помещениями и где каждый был в прошлом срезе */
  readonly peopleFlows = new Flows();
  private peopleAt = new Map<number, string>();
  /** фуры двора: въезд, ожидание, отъезд — картинка по срезам (3а) */
  readonly yard = new Yard();
  /** выбранная вещь и что было на экране в последнем кадре — для выбора щелчком и рамки (3б) */
  selected: Thing | undefined;
  private backToRow?: () => Thing | undefined;
  /** паллеты на местах последнего кадра — для выбора щелчком и сценария в браузере */
  pallets: PalletView[] = [];
  private carriedNow: PalletView[] = [];
  private moversNow: Movers = { people: [], vehicles: [], carried: [] };
  private trucksNow: TruckPose[] = [];
  private machineBoxes: Box[] = [];
  /** набор видов, который поток уже получил: шлём заново, только если изменился */
  private viewsSent = '';
  /** планёрка (3в): мгновение последней, которую окно видело; скорость, которую включит «Продолжить» */
  private morningSeen = Number.NEGATIVE_INFINITY;
  private resume: Speed = 1;
  /** «Смотреть» (Б1б): какую работу — ключ строки «Сейчас» — и к какой скорости вернуться, когда она кончится */
  private watching?: { key: string; resume: Speed };
  /** крупность показа: уровень по высоте камеры (с запасом у порогов) и веса уровней на экране (detail.ts) */
  private camLevel: Detail = 1;
  detail: Weights = AT[1];
  /** уровень, к которому идёт показ, — для сценария в браузере */
  detailTarget: Detail = 1;
  /** авто-бенч (bench.ts): часы ведёт он сам; крючок кадра; паллеты сцены сверх учёта — только для нагрузки отрисовки */
  manual = false;
  onFrame: ((ts: number) => void) | null = null;
  extra: PalletView[] = [];
  speed: Speed = 1;
  /**
   * промотка: «До утра» — до ближайших 08:00, «До события» (Б2а) — до первого извещения автопаузы, не дольше `EVENT_CAP`;
   * `ffLeft` — сколько игровых секунд ещё отправить
   */
  ff = false;
  ffTo: 'morning' | 'event' = 'morning';
  /** звуки окна и событий (Б11, шаг 1; src/app/sound.ts): громкость — из хранилища окна; в «Авто-бенче» и со `shot` — нет */
  sound = (() => {
    const s = new Sound(keptVolume(windowKeep()));
    for (const l of LAYERS) s.setLayer(l, keptLayer(windowKeep(), l));
    return s;
  })();
  private ffLeft = 0;
  /** часы завода из последнего среза */
  t = 0;
  day = 0;
  lag = 0;
  firstFrameMs = 0;
  /** последние кадры: интервал и время отрисовки — для полосы отладки */
  readonly frames: { interval: number[]; draw: number[] } = { interval: [], draw: [] };
  private last = 0;
  private hudAt = 0;
  private notices: Hud['notices'] = [];
  private noticeId = 0;

  // Время события фиксируем сразу, слова обновляем только при смене словаря.
  private pushNotice(format: () => string, stop = false, go?: Go, sound?: Cue, event?: Disruption, at = this.t) {
    let lang = T;
    let text = format();
    const id = ++this.noticeId;
    this.notices.unshift({
      id, t: at, ...(event ? { signal: { id, at, event } } : {}),
      get text() {
        if (lang !== T) {
          lang = T;
          text = format();
        }
        return text;
      },
      ...(stop ? { stop: true as const } : {}), ...(go ? { go } : {}), ...(sound ? { sound } : {}),
    });
    if (this.notices.length > 30) this.notices.length = 30;
  }
  /** сохранения: папка игры в Electron, хранилище страницы в браузере; записи — строго по очереди */
  disk: Disk = pageDisk();
  private saving: Promise<unknown> = Promise.resolve();
  /** межсезонье (Б9, шаг 4): кусок времени отправлен, ответа ещё нет */
  private gapSent = false;
  /** сохранение, которое ждёт конца промотки и ответа потока */
  private saveDue?: SaveMeta['kind'];
  private mouse = { x: 0, y: 0, inside: false, drag: null as null | { x: number; y: number; moved: number; button: number }, keys: new Set<string>() };
  private gotSlice!: () => void;
  private firstSlice = new Promise<void>(r => (this.gotSlice = r));

  constructor(
    readonly db: ContentDb,
    readonly store: Store,
    readonly host: HTMLElement,
  ) {}

  /** что лежит в assets/models: люди и модели из Blender */
  private models!: ModelIndex;

  /** База, сцена, поток — и первый кадр после первого среза; `art` — модели из Blender или кодом (#109). */
  static async create(host: HTMLElement, store: Store, quality: Quality, art: ArtMode = 'blender', scn?: string, seed?: number): Promise<Game> {
    // первый экран (Б11, шаг 2): каждый шаг загрузки — в окно, прогресс растёт по ним
    const step = (done: number) => store.set({ load: { done, step: LOAD_STEPS[Math.min(done, LOAD_STEPS.length - 1)] } });
    step(0);
    await document.fonts?.load('13px "IBM Plex Sans"').catch(() => undefined);
    step(1);
    const db = (await (await fetch('./content.json')).json()) as ContentDb;
    useDb(db);
    step(2);
    const g = new Game(db, store, host);
    // сценарий (Б9): из адреса — сразу он; нет — экран «Кампания», а за ним стоит завод прототипа
    const id = scn && db.scenarios[scn] ? scn : SCENARIO;
    const sc = db.scenarios[id];
    if (!sc) throw new Error(`no scenario ${id}`);
    g.scenario = sc;
    if (seed !== undefined) g.seed = seed;
    // план здания — от потока расчёта (Б7а): поток запускается первым, сцена строится по плану первого среза
    g.client = new SimClient('./sim.js');
    g.client.onError = m => store.set({ error: m });
    const first = await new Promise<Slice>(done => {
      g.client.onSlice = done;
      g.client.start({ kind: 'start', scenario: id, ...(seed !== undefined ? { seed } : {}) });
    });
    if (!first.world) throw new Error('slice: no plan');
    step(3);
    g.world = first.world;
    store.set({ world: first.world.plan });
    g.layout = layoutOf(planOf(db, g.world.plan));
    g.machineBoxes = machineBoxes(db, g.layout);
    g.models = (await (await fetch(`${MODELS}/index.json`)).json()) as ModelIndex;
    const models = art === 'blender' ? await loadArt(loader, MODELS, g.models) : undefined;
    store.set({ art });
    step(4);
    // паллет в сцене — сколько мест в плане и ещё на фуры и в помещения
    g.stage = new Stage({ host, layout: g.layout, db, quality, capacity: g.layout.plan.slots.length + 256, art: models });
    const crowd = await loadPeople(g.models);
    g.stage.setPeople(crowd.people, crowd.names);
    step(5);
    // стройка (Б7б): призраки — в сцене, подписи — слоем страницы; команды — от игрока, на месте директора
    g.ghosts = new Ghosts();
    g.stage.scene.add(g.ghosts.group);
    g.labels = new Labels(g.stage);
    g.builder = new Builder({
      db,
      plan: () => g.world.plan,
      prices: () => sc.build,
      vat: () => db.profiles[sc.profile].vat.general,
      ghosts: () => g.ghosts,
      walls: m => {
        if (m) g.actions.setWalls(m);
        return g.stage.wallMode;
      },
      send: op => g.send({ kind: 'site', op }),
      equip: op => g.send({ kind: 'equip', op }),
    });
    g.client.onSlice = s => g.receive(s);
    g.receive(first);
    // один поток прогона на два окна: расписание (часть 5) и политики (Б5г) — чей прогон идёт, тому и итог
    g.planner.onVariant = m => {
      if (g.planFor === 'policies') return g.policyVariant(m.index, m.at, m.sum);
      if (m.prediction && g.predictionRevision === g.client.revision) g.predictions.set(m.prediction.key, m.prediction);
      const p = store.get().plan;
      const sums = [...p.sums];
      sums[m.index] = m.sum;
      const comparison = p.comparison && { ...p.comparison, impacts: [...p.comparison.impacts] };
      if (comparison) comparison.impacts[m.index] = m.impact;
      store.set({ plan: { ...p, at: m.at, sums, comparison, impact: comparison ? undefined : m.impact, batches: { ...p.batches, ...m.batches } } });
    };
    g.planner.onSeed = m => {
      if (g.planFor === 'policies') g.policySeed(m.index, m.k);
    };
    g.planner.onDone = m => {
      if (g.planFor === 'policies') store.set({ policies: { ...store.get().policies, run: { ...store.get().policies.run, running: false, progress: undefined, ms: m.ms } } });
      else store.set({ plan: { ...store.get().plan, running: false, ms: m.ms } });
    };
    g.planner.onError = message => {
      if (g.planFor === 'policies') store.set({ policies: { ...store.get().policies, run: { ...store.get().policies.run, running: false, progress: undefined, error: message } } });
      else store.set({ plan: { ...store.get().plan, running: false, error: message } });
    };
    await g.firstSlice;
    step(6);
    new ResizeObserver(() => g.stage.resize()).observe(host);
    g.bindInput();
    // «меньше движения» (правило 6 ADR 0023 устава): выбор игрока или, пока не выбирал, — как просит система
    const less = keptLess(windowKeep(), systemLess());
    g.applyLess(less);
    store.set({ ready: true, start: sc.start.date, quality, walls: g.stage.wallMode, less, sound: { volume: g.sound.volume, captions: keptCaptions(windowKeep()), layers: { ...g.sound.layers } }, pauses: { open: false, off: keptOff(windowKeep()) }, firsts: keptFirsts(windowKeep()) });
    // игра начинается с экрана «Кем вы будете» (3е): мир стоит, пока место не выбрано; «Взять» пустит его на ×1
    g.speed = 0;
    g.resume = 1;
    store.set({ scenario: id, ...(scn && db.scenarios[scn] ? { seats: { open: true, pick: [] } } : { campaign: { open: true } }) });
    g.sendViews();
    // сохранения (docs/specs/2026-10-vertical-slice.md, «Сохранения»): папка игры в Electron; закрывают окно — сохранение
    // «при выходе», затем окно закрывается
    if (window.shell?.saves) g.disk = window.shell.saves;
    window.shell?.onClosing?.(() => void g.save('exit').finally(() => window.shell?.closeNow?.()));
    requestAnimationFrame(g.loop);
    return g;
  }

  /**
   * Новый план от потока (стройка, Б7б): раскладка, сцена и щелчки по вещам — по нему; вид «Пол» — на новые столбики;
   * призрак стройки проверяется заново.
   */
  private relayout(world: World) {
    this.world = world;
    this.store.set({ world: world.plan });
    this.layout = layoutOf(planOf(this.db, world.plan));
    this.machineBoxes = machineBoxes(this.db, this.layout);
    this.stage.setLayout(this.layout);
    const f = this.store.get().floor;
    if (f.view) {
      this.stage.setFloor(f.view, f.pick);
      this.stage.plates.set(platesOf(this.layout, f.view));
    }
    this.builder.refresh();
    this.buildHud();
  }

  /** Панель стройки — из инструмента. */
  private buildHud() {
    this.store.set({ build: this.builder.hud() });
  }

  /** Клетка пола под точкой экрана: луч камеры — до пола (y = 0); за краем сетки — тоже клетка: корпус растёт туда. */
  /** Клетку стройки ведут стрелки (Б13, шаг 4), пока мышь не двинулась. */
  private keyCursor = false;

  /** Стрелка в стройке: клетка курсора — на шаг по осям плана; не было — середина экрана. */
  private keyCell(k: string) {
    const h = this.builder.hover ?? this.cellAt(window.innerWidth / 2, window.innerHeight / 2);
    if (!h) return;
    const [dx, dz] = k === 'ArrowLeft' ? [-1, 0] : k === 'ArrowRight' ? [1, 0] : k === 'ArrowUp' ? [0, -1] : [0, 1];
    this.keyCursor = true;
    this.builder.move([h[0] + dx, h[1] + dz]);
    this.buildHud();
  }

  private cellAt(clientX: number, clientY: number): Cell | undefined {
    const r = this.stage.ray(clientX, clientY);
    if (r.d[1] >= 0) return undefined;
    const t = -r.o[1] / r.d[1];
    return [Math.floor(r.o[0] + t * r.d[0]), Math.floor(r.o[2] + t * r.d[2])];
  }

  private receive(s: Slice) {
    // план здания (Б7а): после старта и загрузки — тот же план, сцена та же; другой план — номер правки или сам план
    // (стройка, Б7б) — сцена заново по нему, до разбора среза: номера вещей в срезе — номера его плана
    const relaid = !!s.world && (s.world.rev !== this.world.rev || stableJson(s.world.plan) !== stableJson(this.world.plan));
    if (s.world && relaid) this.relayout(s.world);
    // другой сценарий (Б9): после «Начать» на экране «Кампания» и после загрузки — даты, места и цели по нему
    if (s.world) this.store.set({ start: s.world.start });
    if (s.world && s.world.scenario !== this.scenario.id && this.db.scenarios[s.world.scenario]) {
      this.scenario = this.db.scenarios[s.world.scenario];
      this.store.set({ scenario: this.scenario.id, start: s.world.start, goals: { open: false }, letters: { open: false }, chronicle: { open: false, scale: 'day', back: 0 } });
      this.lettersShown = false;
      this.seenSent.clear();
      this.sendViews();
    }
    const sl = unpack(s.buf);
    // срез другой правки плана окно не разбирает
    if (sl.rev !== this.world.rev) return;
    // новый завод (после «Начать» и загрузки): паллеты прежнего окно забывает — иначе паллета, которой у нового завода нет,
    // оставалась бы на полу, и её карточка — «Этого больше нет на заводе»
    if (s.fresh) {
      this.predictions.clear();
      this.view.reset();
      this.backToRow = undefined;
      this.selected = undefined;
      this.notices.length = 0;
      const g = this.store.get().gantt;
      // Идентификаторы заданий могут повториться в другом сохранении.
      if (g.open || g.combo || g.savedPlans?.length || g.draft.length || g.urgent.length || g.drop.length || g.routes?.length || this.store.get().plan !== NO_RUN) {
        this.actions.stopPlan();
        this.store.set({ gantt: { open: false, days: g.days, draft: [], urgent: [], drop: [] }, plan: NO_RUN });
        this.sendViews();
      }
      this.morningSeen = Number.NEGATIVE_INFINITY;
      const { lab, journal, portfolio } = this.store.get();
      this.store.set({
        ...(journal.delivery ? { journal: { open: false, page: 0 } } : {}),
        ...(portfolio.open ? { portfolio: { open: true } } : {}),
        morning: { open: false }, pauseReason: undefined, selected: undefined, card: undefined, cardFocus: undefined,
        lab: { ...lab, rush: undefined, target: undefined, loadId: (lab.loadId ?? 0) + 1, view: undefined, chart: undefined },
      });
    }
    // перевозки — по прежним местам паллет окна, до того как срез их перепишет; места нового плана — другие: срез стройки
    // перевозок не даёт
    this.flows.step(sl.t, relaid || s.fresh ? [] : movesOf(this.layout.plan, this.view.units, this.view.trucks, sl));
    this.peopleFlows.step(sl.t, relaid || s.fresh ? [] : peopleMoves(this.layout, this.peopleAt, sl.people));
    this.t = sl.t;
    this.day = sl.day;
    this.lag = s.lag;
    // эта игра (обёртка): с первого среза — итог игры на планёрке и её минуты
    if (!this.store.get().session) this.store.set({ session: { from: sl.t, real: performance.now() } });
    this.view.apply(sl);
    // слой «Потоки — люди» (Б1г) — стрелки переходов людей вместо перевозок паллет и линии
    const arrows = this.store.get().layer === 'people' ? moveArrows(this.layout, this.peopleFlows) : [...moveArrows(this.layout, this.flows), ...lineArrows(this.db, this.layout, sl.lines)];
    this.stage.setOverlay(arrows, fillsOf(this.layout.plan, this.view.units.values()));
    this.showPallets();
    this.yard.update(this.view.trucks, d => dockFront(this.layout, d), sl.t);
    this.stage.setRooms(this.view.rooms);
    const hud = this.store.get();
    if (s.rush && hud.lab.open) this.store.set({ lab: { ...hud.lab, rush: s.rush } });
    for (const { data: d } of s.views ?? []) {
      if (d.view === 'stock') this.store.set({ stock: { ...this.store.get().stock, view: d } });
      // вид прежнего выбора или прежних суток, отправленный до нового запроса, не показываем
      else if (d.view === 'card') {
        if (same(d.thing, this.selected)) this.store.set({ card: d });
      } else if (d.view === 'morning') {
        if (hud.morning.open && hud.morning.day === d.day) this.store.set({ morning: { ...this.store.get().morning, view: d } });
      } else if (d.view === 'cash') {
        if (hud.cash.open) this.store.set({ cash: { ...this.store.get().cash, view: d } });
      } else if (d.view === 'lab') {
        if (hud.lab.open) this.store.set({ lab: { ...this.store.get().lab, view: d } });
      } else if (d.view === 'chart') {
        if (hud.lab.open) this.store.set({ lab: { ...this.store.get().lab, chart: d } });
      } else if (d.view === 'gantt') {
        // задания, которые тянуть уже нельзя, уходят из черновика сами
        const g = this.store.get().gantt;
        const draft = prune(g.draft, d.gone);
        const drop = pruneDrop(g.drop, d.gone);
        const routes = g.routes ? pruneRoutes(g.routes, d.routeGone) : g.routes;
        if (g.open || draft !== g.draft || drop !== g.drop || routes !== g.routes) this.store.set({ gantt: { ...g, ...(g.open ? { view: d } : {}), draft, drop, ...(routes ? { routes } : {}) } });
        if (draft !== g.draft || drop !== g.drop || routes !== g.routes) this.sendViews();
      } else if (d.view === 'inv') {
        if (hud.inv.open) this.store.set({ inv: { ...this.store.get().inv, view: d } });
      } else if (d.view === 'journal') {
        if (hud.journal.open) this.store.set({ journal: { ...this.store.get().journal, view: d } });
      } else if (d.view === 'po') {
        if (hud.po.open) this.store.set({ po: { ...this.store.get().po, view: d } });
      } else if (d.view === 'dossier') {
        const x = this.store.get().dossier;
        if (x.open && x.batch === d.batch && (d.gone || (x.history?.stage === d.history?.stage && x.history?.dev === d.history?.dev)))
          this.store.set({ dossier: { ...x, view: d } });
      } else if (d.view === 'ref') {
        if (hud.ref.open) this.store.set({ ref: { ...this.store.get().ref, view: d } });
      } else if (d.view === 'policies') {
        if (hud.policies.open) this.store.set({ policies: { ...this.store.get().policies, view: d } });
      } else if (d.view === 'portfolio') {
        if (hud.portfolio.open) this.store.set({ portfolio: { ...this.store.get().portfolio, view: d } });
      } else if (d.view === 'sop') {
        if (hud.sop.open) this.store.set({ sop: { ...this.store.get().sop, view: d } });
      } else if (d.view === 'mrp') {
        const g = this.store.get().gantt;
        if (g.open && g.tab === 'mrp') this.store.set({ gantt: { ...g, mrp: d } });
      } else if (d.view === 'shiftWeek') {
        const k = this.store.get().kpi;
        if (k.open && k.week === d.line) this.store.set({ kpi: { ...k, report: d } });
      } else if (d.view === 'kpi') {
        // окно «Показатели» (Б5ж): вид прежней вкладки или месяца, отправленный до нового запроса, не показываем
        const k = this.store.get().kpi;
        if (k.open && k.tab === d.tab && (d.month.closed ? d.month.from : undefined) === k.month) this.store.set({ kpi: { ...k, view: d } });
      } else if (d.view === 'now') {
        this.store.set({ now: { ...this.store.get().now, view: d } });
        // смотрели работу — её строки больше нет: работа кончилась, прежняя скорость
        if (this.watching && !d.rows.some(r => r.key === this.watching!.key)) this.actions.setSpeed(this.watching.resume);
      } else if (d.view === 'floor') {
        // вид «Пол» (Б1и): столбики и доски на полу, блок «Загрузка» в карточке, подсказка; таблички «Узких мест» (Б1к)
        this.store.set({ floor: { ...this.store.get().floor, view: d } });
        this.stage.setFloor(d, this.store.get().floor.pick);
        this.stage.plates.set(platesOf(this.layout, d));
      } else if (d.view === 'andon') {
        // вид «Андон» (Б1к): значки над вещами ставит кадр — фуры, паллеты и техника двигаются
        this.store.set({ andon: { view: d } });
      } else if (d.view === 'ghost') {
        // призрак того, что тянут сейчас; прежний запрос — не показываем
        const g = this.store.get().gantt;
        if (g.drag?.batch === d.batch && g.drag.notBefore === d.notBefore) this.store.set({ gantt: { ...g, ghost: d } });
      } else if (d.view === 'build') {
        // стройка (Б7б): шаги отмены, перестраиваемое, сносимое, занятое и касса — призраку и подписям
        this.builder.setView(d);
        this.buildHud();
      } else if (d.view === 'goals') {
        // цели сценария (Б9): полоса и окно целей; в конце срока — итог
        this.store.set({ goals: { ...this.store.get().goals, view: d } });
      } else if (d.view === 'chronicle' && d.scale === 'all') {
        // выгрузка хроники (Б10, шаг 2): вся хроника — текстом в файл; запрос — один раз
        const c = this.store.get().chronicle;
        if (c.exporting) {
          this.store.set({ chronicle: { ...c, exporting: false } });
          saveText(`${T.chronicle.file}-${this.scenario.id.replace(/^scn\./, '')}.txt`, chronicleText(d, this.store.get().start));
          this.sendViews();
        }
      } else if (d.view === 'chronicle') {
        // хроника завода (Б10): глава панели
        this.store.set({ chronicle: { ...this.store.get().chronicle, view: d } });
      } else if (d.view === 'letters') {
        // письма сценария (Б9): значок и панель; письмо, которое ждёт открытое окно, кончается
        this.store.set({ letters: { ...this.store.get().letters, view: d } });
        this.firstLetter();
        this.seenLetters();
      } else if (d.view === 'find') {
        // «Найти» (Б13, шаг 4): ответ на текст, что сейчас в поле
        const f = this.store.get().find;
        if (f.open && f.text === d.text) this.store.set({ find: { ...f, view: d } });
      } else this.store.set({ top: d });
    }
    // извещения автопауз игрока — вес «стоп» (13-art.md, §11): на таком поток встал; в полосе — оно, а не то, что пришло с
    // ним позже. Предложение руководителя (Б5б) в ту же минуту — под тем, что случилось: сначала событие, потом совет
    // стройка (Б7б): ответ движка — строкой под инструментами
    for (const n of s.notices) if (n.kind === 'site') this.builder.onResult(n);
    for (const n of s.notices) if (n.kind === 'equip') this.builder.onEquip(n);
    if (s.notices.some(n => n.kind === 'site' || n.kind === 'equip')) this.buildHud();
    // переход кампании (Б9, шаг 4): межсезонье — завод живёт сам до старта игрока, извещения не идут; на старте — экран мест
    const carried = s.notices.find(n => n.kind === 'carried');
    if (carried?.kind === 'carried') {
      const h = this.store.get();
      this.store.set({ gap: { from: sl.t, to: carried.start, t: sl.t }, goals: { ...h.goals, open: false }, letters: { ...h.letters, open: false }, menu: { ...h.menu, open: false } });
    }
    const gap = this.store.get().gap;
    if (gap) {
      this.gapSent = false;
      if (sl.t >= gap.to) {
        this.store.set({ gap: undefined, seats: { open: true, pick: [] } });
        this.speed = 0;
      } else this.store.set({ gap: { ...gap, t: sl.t } });
      this.hud();
      return;
    }
    const stops = new Set(this.stops());
    const stop = (n: Notice) => stops.has(stopKey(n));
    // звук среза (Б11, шаг 1): один, самый тяжёлый из звуков его извещений; найм, отказ и стройка — в ответ на команду окна
    const mine = performance.now() - this.client.commandAt < ANSWER_MS;
    const cue = sliceCue(s.notices.map(n => noticeCue(n, stop(n), mine)));
    const sounded = cue !== undefined && this.sound.play(cue) ? s.notices.find(n => noticeCue(n, stop(n), mine) === cue) : undefined;
    const of = (n: Notice) => (n === sounded ? cue : undefined);
    for (const n of s.notices) if (!stop(n)) this.notice(n, false, of(n));
    for (const n of s.notices) if (stop(n) && n.kind === 'proposal') this.notice(n, true, of(n));
    for (const n of s.notices) if (stop(n) && n.kind !== 'proposal') this.notice(n, true, of(n));
    const inspection = s.notices.some(n => n.kind === 'inspectionUpdate');
    // После промотки планёрка остаётся доступной с верхней панели, но не перекрывает заключение.
    if (s.notices.some(n => n.kind === 'morning')) this.morning(sl.t, !inspection);
    // утро — сохранение само: три последних утра; во время промотки — когда она кончится (запись снимка доживает время
    // завода до часов игры, и «До события» прошло бы мимо своего события)
    if (s.notices.some(n => n.kind === 'morning')) this.saveDue = 'auto';
    // конец срока сценария (Б9): окно целей с итогом открывается само
    if (inspection && !this.store.get().goals.open) this.actions.toggleGoals();
    else if (s.notices.some(n => n.kind === 'scenarioEnd')) this.store.set({ goals: { ...this.store.get().goals, open: true } });
    else if (this.scenario.firstDelivery && s.notices.some(n => n.kind === 'deliveryDone') && !this.store.get().portfolio.open) this.actions.togglePortfolio();
    // письмо наставника, на котором встал мир (Б9): панель писем открывается сама — на этом письме
    const letter = s.notices.find(n => n.kind === 'letter' && stop(n));
    if (letter && letter.kind === 'letter') {
      this.store.set({ letters: { ...this.store.get().letters, open: true } });
      this.actions.readLetter(letter.id);
    }
    // совещание S&OP (Б6г) открылось и ждёт игрока — окно совещания открывается само, как планёрка
    if (s.notices.some(n => n.kind === 'sop' && n.open) && !this.store.get().sop.open) this.actions.toggleSop();
    if (s.stopped) {
      this.store.set({ pauseReason: this.notices.find(n => n.t === this.t && n.stop)?.text });
      this.autopause();
    }
    this.gotSlice();
  }

  /**
   * Планёрка в 08:00 (3в): открывается сама; «До утра» кончается на ней паузой, а автопауза планёрки (по умолчанию) ставит
   * мир на паузу при любой скорости — поток встаёт ровно на 08:00 (геймдизайн, §2). Без автопаузы срез мог уйти дальше
   * 08:00: планёрка — последних 08:00 до среза.
   */
  private morning(t: number, open: boolean) {
    const at = Math.floor((t - MORNING) / DAY) * DAY + MORNING;
    this.morningSeen = at;
    if (this.ff && this.ffTo === 'morning') {
      if (this.speed !== 0) this.resume = this.speed;
      this.speed = 0;
      this.ff = false;
    }
    this.store.set({ morning: { open, day: momentOf(this.store.get().start, at).day } });
    this.sendViews();
    this.hud();
  }

  /**
   * Автопауза (Б2а): поток встал на извещении автопаузы игрока — мир на паузе, промотка и «Смотреть» кончились, секунды,
   * которые часы окна набрали сверх, не уходят в поток.
   */
  private autopause() {
    if (this.speed !== 0) this.resume = this.speed;
    this.speed = 0;
    this.ff = false;
    this.ffLeft = 0;
    this.client.drop();
    this.stopWatching();
    this.hud();
  }

  /** «До события» прожило `EVENT_CAP` и не встало: события автопаузы не было — пауза и извещение об этом. */
  private noEvent() {
    if (this.speed !== 0) this.resume = this.speed;
    this.speed = 0;
    this.ff = false;
    this.pushNotice(() => T.pauses.none(Math.round(EVENT_CAP / DAY)));
    this.hud();
  }

  /** Ключи извещений, на которых мир встаёт: включённые автопаузы мест игрока (pauses.ts). */
  private stops() {
    const h = this.store.get();
    return [...stopKinds(h.pauses.off, h.top?.seats), 'inspectionUpdate'];
  }

  /** Паллеты на местах — когда изменился учёт или то, какие паллеты сейчас везут. */
  private showPallets(moving: number[] = []) {
    const key = moving.join(',');
    if (this.view.version === this.shownVersion && key === this.moving) return;
    this.shownVersion = this.view.version;
    this.moving = key;
    const list = palletsOf(this.db, this.world.plan, this.view, new Set(moving));
    this.pallets = list;
    this.stage.setPallets(this.extra.length ? [...list, ...this.extra] : list);
  }

  /**
   * Люди и техника — где они в момент часов завода; паллеты на вилах. В «живом времени» срез приходит раз в игровую
   * секунду — люди шли бы рывками по метру; поэтому часы для них — часы среза и то, на сколько часы окна ушли вперёд, не
   * больше секунды.
   */
  private showMovers(ts: number) {
    const v = this.view;
    const t = this.speed === LIVE ? this.t + Math.min(1, this.client.ahead) : this.t;
    const mv = moversAt(this.db, this.layout.plan, v.tasks, v.people, v.vehicles, t);
    this.trucksNow = this.yard.at(t);
    this.stage.setTrucks(this.trucksNow);
    this.showPallets(mv.carried.map(c => c.unit).sort((a, b) => a - b));
    this.moversNow = mv;
    this.carriedNow = carriedOf(v, mv.carried, c => (c.placed ? levelY(c.level) : forkY(c.level)));
    this.stage.setMovers(mv, this.carriedNow, ts / 1000, taskIcons(v.tasks, v.people));
    this.stage.setSelection(this.outline());
  }

  /**
   * Команда игрока: своя — от игрока; пост её отдела не у игрока — служебная записка руководителю отдела (Б5д), кнопка уже
   * сказала, кому.
   */
  private send(cmd: Command, memo?: boolean) {
    this.client.command(memo ? { kind: 'memo', cmds: [cmd] } : ({ ...cmd, by: 'player' } as Command));
  }

  /**
   * `cue` — звук, что сыграл в этом срезе: подпись звука (Б11, шаг 1) — у строки того извещения, чей это звук; у прочих
   * строк среза её нет.
   */
  private notice(n: Notice, stop: boolean, cue?: Cue) {
    if (n.kind === 'inspectionWalk') {
      const length = n.path.reduce((sum, point, i) => sum + (i > 0 ? straight(n.path[i - 1], point) : 0), 0);
      this.inspectionWalk = { path: n.path, length, start: performance.now(), ms: Math.min(1600, n.seconds * 1000 / RATE[1]) };
      return;
    }
    const format = () =>
      n.kind === 'inspectionUpdate' ? T.inspection.phase[n.phase]
      : n.kind === 'morning' ? T.notices.morning(campaignDay(n.day, this.scenario.warm))
      : n.kind === 'ordered' ? T.notices.ordered
      // ускорение и отмена заказа поставщику (Б6д)
      : n.kind === 'poFast' ? T.notices.poFast(whenText(this.store.get().start, n.eta))
      : n.kind === 'poCancelled' ? T.notices.poCancelled
      // второй источник (Б6ж): заказ не пришёл к обещанному дню; шаг одобрения пары-кандидата
      : n.kind === 'poLate' ? T.notices.poLate(named(this.db.suppliers[n.supplier]?.name, n.supplier), whenText(this.store.get().start, n.eta))
      : n.kind === 'pairStep' ? T.notices.pairStep(n.pair.split('|').map((x, i) => named((i === 0 ? this.db.suppliers[x] : this.db.makers[x])?.name, x)).join(' — '), T.pairApp.steps[n.step] ?? n.step)
      // события коммерции (Б6е)
      : n.kind === 'bigOrder' ? T.notices.bigOrder(named(this.db.customers[n.customer]?.name, n.customer), named(this.db.skus[n.sku]?.name, n.sku), n.cases, whenText(this.store.get().start, n.due))
      : n.kind === 'demandCut' ? T.notices.demandCut(named(this.db.customers[n.customer]?.name, n.customer), named(this.db.skus[n.sku]?.name, n.sku), n.cases)
      : n.kind === 'truck' ? T.notices.truck
      : n.kind === 'lotReleased' ? T.notices.lotReleased
      : n.kind === 'lotRejected' ? T.notices.lotRejected
      : n.kind === 'batchBulk' ? T.notices.batchBulk
      : n.kind === 'batchPacked' ? T.notices.batchPacked
      : n.kind === 'batchReleased' ? T.notices.batchReleased
      : n.kind === 'batchRejected' ? T.notices.batchRejected
      : n.kind === 'batchHeld' ? (n.mine ? T.notices.batchHeldMine : T.notices.batchHeld)
      : n.kind === 'deviation' ? T.notices.deviation(T.morning.devKinds[n.what], n.code ? T.gantt.batch(n.code) : '', T.dev.clsLow[n.cls] ?? n.cls)
      : n.kind === 'devLate' ? T.notices.devLate(T.dev.no(Number(n.id.slice(1))), n.code ? T.gantt.batch(n.code) : '')
      : n.kind === 'capa' ? T.notices.capa(T.dev.no(Number(n.dev.slice(1))), capaName(n.action), headText(n.head))
      : n.kind === 'capaDone' ? T.notices.capaDone(T.dev.no(Number(n.dev.slice(1))), capaName(n.action), headText(n.head))
      : n.kind === 'capaCheck' ? T.notices.capaCheck(T.dev.no(Number(n.dev.slice(1))), n.ok, n.rep ? T.dev.no(Number(n.rep.slice(1))) : '')
      : n.kind === 'shipped' ? T.notices.shipped
      : n.kind === 'lateOrder' ? T.notices.lateOrder
      : n.kind === 'cashLow' ? T.notices.cashLow
      : n.kind === 'lineFlow' ? (n.resumed ? T.stops.flow : T.stops.halt) + ' · ' + this.machineNames(n.machine, '')[0]
      : n.kind === 'failure' ? T.notices.failure(...this.machineNames(n.machine, n.part))
      : n.kind === 'repaired' ? T.notices.repaired
      : n.kind === 'truckWait' ? T.notices.truckWait(named(this.db.suppliers[n.supplier]?.name, n.supplier))
      : n.kind === 'orderRisk'
        ? T.notices.orderRisk(named(this.db.customers[n.customer]?.name, n.customer), dayText(momentOf(this.store.get().start, n.due).day), n.missing)
      : n.kind === 'materialLate' ? this.lateText(n)
      : n.kind === 'investigation' ? T.notices.investigation(named(this.db.tests[n.method]?.name, n.method), n.code)
      : n.kind === 'invStep' ? T.notices.invStep
      : n.kind === 'concluded' ? T.notices.concluded(n.fate)
      : n.kind === 'assessed' ? T.notices.assessed(n.verdict, n.code)
      : n.kind === 'roomSignal' ? (T.roomTypes as Record<string, string>)[n.room] + ' · ' + T.handover[n.state]
      : n.kind === 'reviewPassed' ? T.handover.passed(n.test, whenText(this.store.get().start, n.until))
      : n.kind === 'qualDue' ? T.handover.due(n.tab, n.docs.join(', '), dayText(n.until))
      : n.kind === 'qualLost' ? T.notices.qualLost(named(this.db.roles[n.role]?.name, n.role), n.tab, n.doc)
      : n.kind === 'rostered'
        ? n.cancel
          ? T.notices.rosterCancel(T.card.person(named(this.db.roles[n.role]?.name, n.role), n.tab))
          : T.notices.rostered(T.card.person(named(this.db.roles[n.role]?.name, n.role), n.tab), named(this.db.shifts[n.shift]?.name, n.shift), dayText(n.from))
      : n.kind === 'vacancy' ? T.notices.vacancy(T.hire.vacancyWhat(this.roleName(n.role), named(this.db.shifts[n.shift]?.name, n.shift)), T.hire.via[n.via], n.by === 'colleague')
      : n.kind === 'candidates' ? T.notices.candidates(this.roleName(n.role), n.n)
      : n.kind === 'accepted' ? T.notices.accepted(this.roleName(n.role), dayText(n.day))
      : n.kind === 'hired' ? T.notices.hired(T.card.person(this.roleName(n.role), n.tab))
      : n.kind === 'resign' ? T.notices.resign(T.card.person(this.roleName(n.role), n.tab), dayText(n.last))
      : n.kind === 'dismissed' ? T.notices.dismissed(T.card.person(this.roleName(n.role), n.tab), T.hire.why[n.why], dayText(n.last))
      : n.kind === 'left' ? T.notices.left(T.card.person(this.roleName(n.role), n.tab), T.hire.why[n.why])
      : n.kind === 'leaveDraft' ? T.notices.leaveDraft(n.y, n.miss)
      : n.kind === 'leaveApproved' ? T.notices.leaveApproved(n.y)
      : n.kind === 'leaveNotice' ? T.notices.leaveNotice(T.card.person(this.roleName(n.role), n.tab), dayText(n.from), dayText(n.to), n.deputy && T.card.person(this.roleName(n.deputy.role), n.deputy.tab))
      : n.kind === 'leaveStart' ? T.notices.leaveStart(T.card.person(this.roleName(n.role), n.tab), dayText(n.to), n.deputy && T.card.person(this.roleName(n.deputy.role), n.deputy.tab))
      : n.kind === 'leaveEnd' ? T.notices.leaveEnd(T.card.person(this.roleName(n.role), n.tab))
      : n.kind === 'overtimeLow' ? T.notices.overtimeLow(named(this.db.roles[n.role]?.name, n.role), n.tab, durText(n.left), hText(this.db.profiles[this.scenario.profile].payroll.overtime.year))
      : n.kind === 'assetExpired' ? T.notices.assetExpired(workName(n, n.work), assetClass(n), T.assets.inv(n.inv))
      : n.kind === 'pairSuspended' ? T.notices.pairSuspended(named(this.db.suppliers[n.supplier]?.name, n.supplier), named(this.db.makers[n.maker]?.name, n.maker))
      : n.kind === 'setpoints' ? T.notices.setpoints(n.n)
      : n.kind === 'proposal' ? T.notices.proposal(T.journal.names[n.head] ?? n.head)
      : n.kind === 'sop' ? T.notices.sop(T.sop.month(n.m), n.open)
      : n.kind === 'policy' ? (n.policy === 'pol.plan.method' ? T.notices.policyFc(named(this.db.policies[n.policy]?.name, n.policy)) : T.notices.policy(T.journal.names[n.head] ?? n.head, named(this.db.policies[n.policy]?.name, n.policy)))
      : n.kind === 'visitMoved' ? T.notices.visitMoved(`${workName(n, n.work)} — ${assetClass(n)}, ${T.assets.inv(n.inv)}`, whenText(this.store.get().start, n.at))
      : n.kind === 'noOne' ? T.notices.noOne(T.journal.namesOf[n.head] ?? n.head)
      : n.kind === 'deputy' ? T.notices.deputy(T.journal.namesOf[n.head] ?? n.head, n.role && n.tab !== undefined ? T.card.person(this.roleName(n.role), n.tab) : undefined)
      : n.kind === 'memo' ? T.notices.memo(T.journal.namesTo[n.head] ?? n.head, n.at !== undefined ? whenText(this.store.get().start, n.at) : undefined)
      : n.kind === 'memoDone' ? T.notices.memoDone(T.journal.names[n.head] ?? n.head, n.ok, n.of)
      : n.kind === 'ask' ? T.notices.ask(T.journal.names[n.head] ?? n.head, T.journal.what.fork[n.fork] ?? n.fork)
      // стройка (Б7б): ответ на правку, отложенный снос прошёл или больше не годится
      : n.kind === 'site' ? resultText(this.db, this.world.plan, n).text
      : n.kind === 'siteGone' ? T.build.notice.gone(thingName(this.world.plan, n.id), money(n.refund))
      : n.kind === 'siteKept' ? T.build.notice.kept(n.id, whyText(this.db, this.world.plan, n.error))
      // оборудование (Б7в): ответ на команду, поставка, квалификация принята, поставщик опаздывает
      : n.kind === 'equip' ? (n.ok ? (n.later ? T.equip.result.later : n.op === 'cancel' ? T.equip.result.cancel : T.equip.result.buy(money(n.cost))) : T.equip.result.no(whyText(this.db, this.world.plan, n.error)))
      : n.kind === 'unitArrived' ? T.notices.unitArrived(`${clsName(this.db, n.type)} ${n.asset}`, n.late)
      // проект «Новый продукт» (Б7д): этап пройден
      : n.kind === 'project' ? T.notices.project(named(this.db.products[n.product]?.name, n.product), T.project.stages[n.stage] ?? n.stage)
      : n.kind === 'unitReady' ? T.notices.unitReady(`${clsName(this.db, n.type)} ${n.asset}`)
      : n.kind === 'unitLate' ? T.notices.unitLate(`${clsName(this.db, n.type)} ${n.asset}`)
      // письмо сценария (Б9): от кого и тема
      : n.kind === 'letter' ? T.letters.notice(T.letters.from[n.from] ?? n.from, T.letters.subject[n.id.replace(/^let\./, '')] ?? n.id)
      : n.kind === 'refused' && n.why === 'notYours' ? T.seats.notYours(T.seats.names[n.detail ?? ''] ?? n.detail ?? '')
      : n.kind === 'refused' && T.notices.why[n.why] ? `${T.notices.refused}: ${T.notices.why[n.why]}`
      : T.notices.refused;
    // щелчок ведёт на место: к машине, к фуре, в окно или на доску расследования
    const go = goOf(this.layout.plan.plant, n);
    this.pushNotice(format, stop, go, cue, isDisruption(n) ? n : undefined, n.kind === 'lineFlow' || n.kind === 'failure' ? n.at : undefined);
  }

  /** Письма, которых окно уже сказало «открыто» (Б9): команда `seen` — одна на письмо. */
  private seenSent = new Set<string>();
  /** панель писем уже открывалась сама — на первом письме сценария */
  private lettersShown = false;

  /**
   * Окно открыло то, что ждёт письмо (Б9): планёрку, лабораторию, цели, кассу, досье его серии, карточку — команда
   * `letter` со словом `seen`; поток кончит письмо.
   */
  private seenLetters() {
    const h = this.store.get();
    const v = h.letters.view;
    if (!v) return;
    const on: Record<string, boolean> = { lab: h.lab.open, morning: h.morning.open, goals: h.goals.open, cash: h.cash.open, dossier: h.dossier.open, card: !!this.selected, portfolio: h.portfolio.open };
    for (const r of v.rows) {
      if (!r.seen || !on[r.seen] || this.seenSent.has(r.id)) continue;
      if (r.seen === 'dossier' && r.go && 'dossier' in r.go && h.dossier.batch !== r.go.dossier) continue;
      this.seenSent.add(r.id);
      this.client.command({ kind: 'letter', op: 'seen', what: r.seen });
    }
  }

  /** Первое письмо сценария (Б9) — панель открывается сама, когда экраны «Кампания» и «Кем вы будете» закрыты. */
  private firstLetter() {
    const h = this.store.get();
    const v = h.letters.view;
    if (this.lettersShown || !v || v.unread === 0 || h.campaign.open || h.seats.open) return;
    this.lettersShown = true;
    this.store.set({ letters: { ...h.letters, open: true } });
    // письма, пришедшие до места игрока (прогрев сценария), звучат, когда панель открылась сама (Б11, шаг 1)
    this.sound.play('letter');
    this.actions.readLetter(v.rows[0].id);
    // автопауза письма наставника включена — мир ждёт, пока игрок прочтёт
    if (v.rows[0].from === 'mentor' && !h.pauses.off.includes('letter')) this.actions.setSpeed(0);
  }

  /** Роль словами. */
  private roleName(id: string): string {
    return named(this.db.roles[id]?.name, id);
  }

  /** Машина и узел — словами: машина линии или оборудование участка по имени в плане. */
  private machineNames(id: string, part: string): [string, string] {
    const plant = this.layout.plan.plant;
    const type = plant.lines.flatMap(l => l.machines).find(m => m.id === id)?.type ?? plant.equipment.find(e => e.id === id)?.type ?? id;
    const rec = this.db.machines[type] ?? this.db.equipment[type];
    return [named(rec?.name, type), named(rec?.parts.find(p => p.id === part)?.name, part)];
  }

  /** Материал не пришёл (Б2а): серия или задание, первый материал, которого не хватает, и сколько. */
  private lateText(n: Extract<Notice, { kind: 'materialLate' }>): string {
    const who = n.code ? T.gantt.batch(n.code) : T.gantt.order(Number(n.batch.slice(1)));
    const first = n.short[0];
    const mat = first ? this.db.materials[first.material] : undefined;
    const what = first ? `${named(mat?.name, first.material)}, ${mat ? qtyText(first.qty, mat.unit) : String(first.qty)}` : '';
    return T.notices.materialLate(who, what, n.pack === true, n.short.length);
  }

  // ---------------------------------------------------------------- кадр

  /** F12 нажата: снимок — после следующей отрисовки (Б11, шаг 2). */
  private shotWanted = false;
  /** сколько снимков сохранено (для сценария в браузере) */
  shots = 0;

  /** Снимок кадра сцены — PNG в загрузки, без панелей окна; имя — по часам завода. */
  // ---------------------------------------------------------------- сохранения (из bolnitsa: src/app/game.ts @ 15a7ad6)

  /** Вид окна в сохранение: камера. */
  private viewOf(): { camera: { x: number; z: number; half: number; yaw: number } } {
    const c = this.stage.cam;
    return { camera: { x: c.target.x, z: c.target.z, half: c.half, yaw: c.yaw } };
  }

  /** Вид из сохранения; чего нет или не то — остаётся как есть. */
  private applyView(v: unknown) {
    const c = (v as { camera?: { x: number; z: number; half: number; yaw: number } } | undefined)?.camera;
    if (c && [c.x, c.z, c.half, c.yaw].every(Number.isFinite)) {
      this.stage.cam.target.set(c.x, 0, c.z);
      this.stage.cam.half = c.half;
      this.stage.cam.setYawNow(c.yaw);
    }
  }

  /**
   * Сохранить: поток отдаёт снимок строкой (окно его не разбирает), окно сжимает его и кладёт в ячейку — утреннюю
   * (сдвигом), «при выходе» или новую свою — с шапкой по тому, что видит само. Записи — по очереди; не вышло — строка в
   * извещениях, игра идёт дальше. До выбора сценария и места сохранять нечего.
   */
  save(kind: SaveMeta['kind']): Promise<SaveMeta | null> {
    const h = this.store.get();
    if (h.campaign.open || h.seats.open) return Promise.resolve(null);
    const run = async () => {
      const json = await this.client.save();
      const meta: SaveMeta = { kind, savedAt: new Date().toISOString(), version: this.store.get().version ?? '', scenario: this.scenario.id, start: this.store.get().start, t: this.t, savedPlans: h.gantt.savedPlans, view: this.viewOf() };
      const bytes = await gzip(json);
      if (kind === 'auto') await writeAuto(this.disk, bytes, meta);
      else await writeSlot(this.disk, kind === 'exit' ? 'exit' : await nextManual(this.disk), bytes, meta);
      await this.refreshSaves();
      // утреннее — молча: строка извещений — о заводе, а ячейка видна в меню «Игра»
      if (kind === 'manual') this.pushNotice(() => T.saves.saved(whenText(meta.start, meta.t)));
      this.hud();
      return meta;
    };
    const p = this.saving.then(run, run).catch(e => {
      this.pushNotice(() => T.saves.failed(e instanceof Error ? e.message : String(e)));
      this.hud();
      return null;
    });
    this.saving = p;
    return p;
  }

  /** Открыть сохранение: поток разбирает снимок; завод, сценарий и вид — из него, часы — на паузе. */
  async loadSlot(slot: string): Promise<void> {
    const row = this.store.get().menu.rows.find(r => r.slot === slot);
    this.store.set({ menu: { ...this.store.get().menu, busy: true } });
    try {
      await this.saving;
      const json = await readSlot(this.disk, slot);
      const error = await this.client.load(json);
      if (error) {
        this.pushNotice(() => T.saves.problem(error));
      } else {
        this.speed = 0;
        this.ff = false;
        this.store.set({ campaign: { open: false }, seats: { open: false, pick: [] }, menu: { ...this.store.get().menu, open: false } });
        if (row?.meta?.view) this.applyView(row.meta.view);
        const savedPlans = restorePlans(row?.meta?.savedPlans);
        if (savedPlans.length) this.store.set({ gantt: { ...this.store.get().gantt, savedPlans, tab: 'recovery' } });
        this.pushNotice(() => T.saves.loaded(row?.meta ? whenText(row.meta.start, row.meta.t) : slot));
      }
    } catch (e) {
      this.pushNotice(() => T.saves.problem(e instanceof Error ? e.message : String(e)));
    }
    this.store.set({ menu: { ...this.store.get().menu, busy: false } });
    this.hud();
  }

  /** Список сохранений — для меню игры. */
  private async refreshSaves() {
    const rows = await listSlots(this.disk).catch(() => []);
    this.store.set({ menu: { ...this.store.get().menu, rows } });
  }

  private takeShot() {
    const m = momentOf(this.store.get().start, this.t);
    const name = shotName(m.date.y, m.date.m, m.date.d, m.sec);
    this.stage.renderer.domElement.toBlob(b => {
      if (!b) return;
      saveBlob(name, b);
      this.shots++;
      this.pushNotice(() => T.app.shot(name));
      this.hud();
    }, 'image/png');
  }

  /**
   * Рисовать ли кадр во время промотки: в сценарии браузера (`?fastff=1`) — нет, программная отрисовка WebGL съедает
   * время промотки; снимки — после неё. В игре — всегда да.
   */
  drawFF = true;
  private inspectionWalk?: Pick<Extract<Notice, { kind: 'inspectionWalk' }>, 'path'> & { length: number; start: number; ms: number };

  private followInspection(ts: number) {
    const walk = this.inspectionWalk;
    if (!walk) return;
    if (!this.store.get().goals.open) {
      this.inspectionWalk = undefined;
      return;
    }
    const cam = this.stage.cam;
    const fraction = cam.less ? 1 : Math.max(0, Math.min(1, (ts - walk.start) / walk.ms));
    const at = pointAlong(walk.path, walk.length * fraction);
    cam.target.set(at.x / 100, 0, at.z / 100);
    cam.half = Math.min(cam.half, 10);
    if (fraction === 1) this.inspectionWalk = undefined;
  }

  private loop = (ts: number) => {
    requestAnimationFrame(this.loop);
    const dt = this.last ? Math.min(0.1, (ts - this.last) / 1000) : 0;
    if (this.last) this.push(this.frames.interval, ts - this.last);
    this.last = ts;
    // промотка: столько, сколько поток успевает, — новый кусок, только когда прежний почти досчитан; «До утра» — не дальше
    // 08:00, «До события» — пока поток не встанет на автопаузе
    let game = RATE[this.speed] * dt;
    if (this.ff) {
      game = 0;
      if (!this.client.busy && this.lag < FF_LAG && this.ffLeft > 0) {
        game = Math.min(FF_CHUNK, this.ffLeft);
        this.ffLeft -= game;
      } else if (this.ffTo === 'event' && this.ffLeft <= 0 && !this.client.busy && this.lag === 0) this.noEvent();
    }
    // межсезонье (Б9, шаг 4): завод живёт сам кусками по две недели — окно показывает, докуда дошло
    const gap = this.store.get().gap;
    if (gap && !this.gapSent && !this.client.busy) {
      this.gapSent = true;
      this.client.command({ kind: 'advance', seconds: Math.max(1, Math.min(14 * DAY, gap.to - this.t)) });
    }
    if (this.saveDue && !this.ff && !this.client.busy && !gap) {
      const kind = this.saveDue;
      this.saveDue = undefined;
      void this.save(kind);
    }
    // автопаузы игрока — с каждым кадром: поток встанет ровно на событии (Б2а)
    if (!this.manual) this.client.frame(game, this.ff ? 14 : 8, this.stops());
    this.onFrame?.(ts);
    this.followInspection(ts);
    this.edgePan(dt);
    // стройка: клетка под курсором — и когда камера едет, а мышь стоит; подписи помещений — над ними
    if (this.builder.on && this.mouse.inside && !this.keyCursor) {
      const cell = this.cellAt(this.mouse.x, this.mouse.y);
      const h = this.builder.hover;
      if (cell?.[0] !== h?.[0] || cell?.[1] !== h?.[1]) {
        this.builder.move(cell);
        this.buildHud();
      }
    }
    this.labels.visible = this.builder.on;
    if (this.builder.on) this.labels.set(this.builder.labels());
    this.labels.frame();
    // крупность показа — по скорости и высоте камеры; веса доходят до нового уровня за 0,4 с, при «меньше движения» — сразу
    this.camLevel = camDetail(this.stage.cam.half, this.camLevel);
    this.detailTarget = Math.max(this.camLevel, speedDetail(this.speed, this.ff)) as Detail;
    this.detail = stepDetail(this.detail, this.detailTarget, dt, this.stage.cam.less);
    this.stage.setDetail(this.detail);
    const a = performance.now();
    if (this.ff && !this.drawFF) {
      if (ts - this.hudAt > 100) {
        this.hudAt = ts;
        this.hud();
      }
      return;
    }
    this.showMovers(ts);
    if (this.store.get().layer === 'andon') this.stage.andon.set(andonMarks(this.store.get().andon.view?.items ?? [], this.thingTop));
    this.stage.setMachines(this.view.lines, this.view.equipment, this.ff ? FF_CHUNK * 60 : RATE[this.speed]);
    this.stage.frame(dt, (((this.t % 86400) + 86400) % 86400) / 3600);
    // снимок для себя (Б11, шаг 2): кадр берётся сразу после отрисовки, пока буфер холста ещё цел
    if (this.shotWanted) {
      this.shotWanted = false;
      this.takeShot();
    }
    this.push(this.frames.draw, performance.now() - a);
    if (!this.firstFrameMs) {
      this.firstFrameMs = Math.round(performance.now());
      window.shell?.firstFrame(this.firstFrameMs);
      window.__ready = true;
    }
    if (ts - this.hudAt > 100) {
      this.hudAt = ts;
      this.hud();
    }
  };

  private push(a: number[], v: number) {
    a.push(v);
    if (a.length > 600) a.splice(0, a.length - 300);
  }

  /** Полоса сверху — 10 раз в секунду; окно расписания вслед за часами — с новой полуночью. */
  private hud() {
    if (this.store.get().gantt.open) this.sendViews();
    const iv = this.frames.interval.slice(-30);
    const mean = iv.reduce((x, y) => x + y, 0) / Math.max(1, iv.length);
    const draw = this.frames.draw.slice(-30);
    const gs = this.stage.gpu.samples.slice(-30);
    this.store.set({
      t: this.t,
      day: this.day,
      speed: this.speed,
      ff: this.ff,
      ffTo: this.ffTo,
      lag: Math.floor(this.lag / 60),
      // После отъезда фуры запись остаётся, открыть её карточку уже нельзя.
      notices: this.notices.map(n => {
        const t = n.go && 'thing' in n.go ? n.go.thing : undefined;
        return t?.kind === 'truck' && !this.view.trucks.some(x => x.truck === t.n && x.customer === t.customer)
          ? { ...n, go: undefined } : n;
      }),
      fps: Math.round(1000 / (mean || 1)),
      cpuMs: draw.reduce((x, y) => x + y, 0) / Math.max(1, draw.length),
      gpuMs: gs.length ? gs.reduce((x, y) => x + y, 0) / gs.length : null,
    });
  }

  /** Что показывают часы завода сейчас — для панелей и сценария в браузере. */
  moment() {
    return momentOf(this.store.get().start, this.t);
  }

  // ---------------------------------------------------------------- действия панелей

  readonly actions: Actions = {
    setSpeed: s => {
      // пока открыт экран «Кем вы будете», мир стоит
      if (this.store.get().seats.open) return;
      this.store.set({ pauseReason: undefined });
      this.speed = s;
      this.ff = false;
      // скорость сменили — смотреть перестали (сами или потому, что работа кончилась)
      this.stopWatching();
      this.hud();
    },
    untilMorning: () => {
      if (this.store.get().seats.open) return;
      this.stopWatching();
      // часы игры — это часы завода плюс отставание расчёта
      const now = this.t + this.lag;
      const day = Math.floor(now / 86400) * 86400;
      const target = now < day + MORNING ? day + MORNING : day + 86400 + MORNING;
      this.ffLeft = target - now;
      this.ff = this.ffLeft > 0;
      this.store.set({ pauseReason: T.morning.button });
      this.ffTo = 'morning';
      this.hud();
    },
    untilEvent: () => {
      if (this.store.get().seats.open) return;
      this.stopWatching();
      this.ffLeft = EVENT_CAP;
      this.ff = true;
      this.store.set({ pauseReason: undefined });
      this.ffTo = 'event';
      this.hud();
    },
    togglePauses: () => {
      const p = this.store.get().pauses;
      this.store.set({ pauses: { ...p, open: !p.open } });
    },
    setPause: (id, on) => {
      const p = this.store.get().pauses;
      const off = on ? p.off.filter(x => x !== id) : p.off.includes(id) ? p.off : [...p.off, id];
      this.store.set({ pauses: { ...p, off } });
      keepOff(windowKeep(), off);
    },
    go: (g: Go) => {
      if ('inv' in g) this.actions.openInv(g.inv);
      else if ('journal' in g) this.actions.openJournal(g.journal);
      else if ('thing' in g) this.actions.show(g.thing);
      else if (g.panel === 'shift') this.actions.showShift(0, g.watch, g.room);
      else if (g.panel === 'gantt') {
        if (!this.store.get().gantt.open) this.actions.toggleGantt();
      } else if (g.panel === 'lab') {
        if (!this.store.get().lab.open) this.actions.toggleLab();
      } else if (g.panel === 'policies') {
        if (!this.store.get().policies.open) this.actions.togglePolicies();
      } else if (g.panel === 'sop') {
        if (!this.store.get().sop.open) this.actions.toggleSop();
      } else if (g.panel === 'portfolio') {
        if (!this.store.get().portfolio.open) this.actions.togglePortfolio();
      } else if (g.panel === 'letters') {
        const l = this.store.get().letters;
        if (!l.open) this.store.set({ letters: { ...l, open: true } });
        this.actions.readLetter(g.letter);
      } else if (g.panel === 'ref') {
        // справочник на вкладке извещения: «Места» (Б3в), «Контрагенты» (Б3г), «Люди» (Б4в)
        if (!this.store.get().ref.open) this.actions.toggleRef();
        this.actions.setRefTab(g.tab);
      } else this.actions.openMorning();
    },
    setQuality: (q: Quality) => {
      this.stage.applyQuality(q);
      this.store.set({ quality: q });
    },
    setArt: (art: ArtMode) => {
      if (art === 'code') {
        this.stage.setArt(undefined);
        this.store.set({ art });
        return;
      }
      void loadArt(loader, MODELS, this.models).then(a => {
        this.stage.setArt(a);
        this.store.set({ art });
      });
    },
    pickQuality: (q: Quality) => {
      // выбор игрока — запоминается, стартовый замер его больше не трогает (preset.ts)
      this.actions.setQuality(q);
      keep(windowKeep(), q);
    },
    setWalls: (m: WallMode) => {
      this.stage.setWalls(m);
      this.store.set({ walls: m });
    },
    setLess: (on: boolean) => {
      // выбор игрока — запоминается и дальше не следует за системой (src/app/motion.ts)
      this.applyLess(on);
      this.store.set({ less: on });
      keepLess(windowKeep(), on);
    },
    setLang: (l: Lang) => {
      // язык на ходу (Б12, шаг 1): строки окна читаются при отрисовке; надписи сцены — таблички, зоны, столбики —
      // нарисованы словами, сцена собирается заново тем же планом
      const reason = this.store.get().pauseReason;
      const stopped = reason && this.notices.find(n => n.stop && n.text === reason);
      const morning = reason === T.morning.button;
      setLang(l);
      if (stopped || morning) this.store.set({ pauseReason: stopped ? stopped.text : T.morning.button });
      document.documentElement.lang = l;
      document.title = T.app.title;
      keepLang(windowKeep(), l);
      this.store.set({ lang: l, stock: { ...this.store.get().stock, query: { ...this.store.get().stock.query, lang: l } } });
      this.relayout(this.world);
      this.sendViews();
      this.hud();
    },
    toggleSettings: () => this.store.set({ settings: { ...this.store.get().settings, open: !this.store.get().settings.open } }),
    setScale: (k: number) => {
      applyScale(k);
      keepScale(windowKeep(), k);
      this.store.set({ settings: { ...this.store.get().settings, scale: k } });
    },
    setVolume: v => {
      const volume = volumeOf(v);
      this.sound.setVolume(volume);
      const sound = { ...this.store.get().sound, volume };
      this.store.set({ sound });
      keepSound(windowKeep(), volume, sound.captions);
    },
    setSoundLayer: (l, v) => {
      this.sound.setLayer(l, v);
      keepLayer(windowKeep(), l, this.sound.layers[l]);
      this.store.set({ sound: { ...this.store.get().sound, layers: { ...this.sound.layers } } });
    },
    setContrast: on => {
      applyContrast(on);
      keepFlag(windowKeep(), ACCESS.contrast, on);
      this.store.set({ settings: { ...this.store.get().settings, contrast: on } });
    },
    bindKey: (a: Action, code: string) => {
      const st = this.store.get().settings;
      const r = bind(st.keys, a, code);
      if (!r.map) return this.store.set({ settings: { ...st, keyNote: { action: a, code, ...(r.fixed ? { fixed: true as const } : {}), ...(r.taken ? { taken: r.taken } : {}) } } });
      keepKeys(windowKeep(), r.map);
      const { keyNote: _, ...rest } = st;
      this.store.set({ settings: { ...rest, keys: r.map } });
    },
    toggleFind: () => {
      const f = this.store.get().find;
      this.store.set({ find: f.open ? { open: false, text: '' } : { open: true, text: f.text } });
      this.sendViews();
    },
    findText: (text: string) => {
      this.store.set({ find: { ...this.store.get().find, text } });
      this.sendViews();
    },
    // окна — на место: делает слой панелей (main.tsx, windows.ts), у игры — ничего
    windowsHome: () => undefined,
    resetKeys: () => {
      keepKeys(windowKeep(), DEFAULT_KEYS);
      const { keyNote: _, ...rest } = this.store.get().settings;
      this.store.set({ settings: { ...rest, keys: { ...DEFAULT_KEYS } } });
    },
    setLeft: on => {
      keepFlag(windowKeep(), ACCESS.left, on);
      this.store.set({ settings: { ...this.store.get().settings, left: on } });
    },
    setCaptions: on => {
      const sound = { ...this.store.get().sound, captions: on };
      this.store.set({ sound });
      keepSound(windowKeep(), sound.volume, on);
    },
    toggleDebug: () => this.store.set({ debug: !this.store.get().debug }),
    bench: uncapped => {
      if (uncapped && window.shell) window.shell.relaunch(['--bench', '--uncapped']);
      else {
        // «Авто-бенч» из панели отладки — без звука (Б11, шаг 1)
        this.sound.silence();
        void import('./bench').then(m => m.runBench(this, {}));
      }
    },
    toggleStock: () => {
      const st = this.store.get().stock;
      // справа — одна панель: склад, касса или лаборатория
      this.store.set({ stock: { ...st, open: !st.open, query: { ...st.query, lang: this.store.get().lang } }, ...this.rightClosed('stock') });
      this.sendViews();
    },
    toggleGantt: () => {
      const g = this.store.get().gantt;
      // большое окно поверх карты во всю ширину: панели справа закрываются; закрыли — то, что тянули, отменено
      const open = !g.open;
      this.store.set({ gantt: { ...ganttKept(g), open }, ...(open ? { ...this.rightClosed(), inv: { open: false }, ref: { ...this.store.get().ref, open: false }, ...this.policiesClosed(), ...this.sopClosed(), ...this.portfolioClosed() } : {}) });
      this.sendViews();
    },
    setGanttDays: days => {
      this.store.set({ gantt: { ...this.store.get().gantt, days } });
      this.sendViews();
    },
    moveGantt: dir => {
      const g = this.store.get().gantt;
      const { from, days } = g;
      const { from: now } = this.ganttWindow(undefined, days);
      const start = from ?? now;
      // к сегодня — снова вслед за часами
      const next = dir === 0 ? undefined : start + dir * DAY;
      this.store.set({ gantt: { ...g, ...(next === undefined || next === now ? { from: undefined } : { from: next }) } });
      this.sendViews();
    },
    drag: (batch, notBefore) => {
      const g = this.store.get().gantt;
      if (g.drag?.batch === batch && g.drag.notBefore === notBefore) return;
      this.store.set({ gantt: { ...g, drag: { batch, notBefore }, ...(g.ghost?.batch === batch ? {} : { ghost: undefined }) } });
      this.sendViews();
    },
    drop: () => {
      // отпустили — строка черновика, не команда (часть 5); на утверждённый срок — строки нет
      const g = this.store.get().gantt;
      if (!g.drag) return;
      const draft = upsert(g.draft, g.drag, g.view?.batches[g.drag.batch]?.notBefore);
      this.store.set({ gantt: { ...g, drag: undefined, ghost: undefined, draft } });
      this.sendViews();
    },
    routeDraft: (batch, stage, unit) => {
      // перетащили стадию на строку помещения того же типа (Б7г) — строка черновика маршрута, не команда
      const g = this.store.get().gantt;
      this.store.set({ gantt: { ...g, drag: undefined, ghost: undefined, routes: upsertRoute(g.routes ?? [], { batch, stage, unit }) } });
      this.sendViews();
    },
    cancelDrag: () => {
      const g = this.store.get().gantt;
      if (!g.drag) return;
      this.store.set({ gantt: { ...g, drag: undefined, ghost: undefined } });
      this.sendViews();
    },
    approveDraft: () => {
      // утвердить — команды `shift` по строкам по порядку и срочные задания — команды `order` (Б1г); черновик пуст.
      // Расписание — команда производства (3е); пост не у игрока — черновик уходит планированию одной запиской (Б5д)
      const h = this.store.get();
      if (h.gantt.combo) {
        if (!combinedReady(h) || !hasDecisions(h.gantt.combo)) return;
        const key = JSON.stringify(h.gantt.combo);
        const name = h.gantt.savedPlans?.find(x => JSON.stringify(x.plan) === key)?.name;
        const prediction = this.client.revision === this.predictionRevision ? this.predictions.get(key) : undefined;
        const stop = h.gantt.source?.stop;
        this.client.command({ kind: 'recoverPlan', plan: h.gantt.combo, name, prediction, stop });
        this.actions.resetDraft();
        return;
      }
      const routes = h.gantt.routes ?? [];
      if (h.gantt.draft.length === 0 && h.gantt.urgent.length === 0 && h.gantt.drop.length === 0 && routes.length === 0) return;
      // отмены (Б6а) — первыми: их резерв нужен заданиям черновика; записку об отмене не пишут — пост отдали, пока
      // черновик ждал, — отмены уходят из него
      const own = holds(h, 'production');
      // маршрут (Б7г) — работа производства: пост у игрока — команды, иначе — в той же записке
      const cmds = [...(own ? cancelsOf(h.gantt.drop) : []), ...commandsOf(h.gantt.draft), ...ordersOf(h.gantt.urgent), ...routesOf(routes)];
      if (own) for (const cmd of cmds) this.client.command(cmd);
      else if (cmds.length > 0) this.client.command({ kind: 'memo', cmds: cmds.map(c => ({ ...c, by: undefined }) as Command) });
      this.store.set({ gantt: { ...h.gantt, source: undefined, draft: [], urgent: [], drop: [], routes: [] } });
      this.sendViews();
    },
    resetDraft: () => {
      const g = this.store.get().gantt;
      if (g.combo) {
        this.actions.stopPlan();
        this.store.set({ gantt: { ...g, combo: undefined, source: undefined, view: undefined }, plan: NO_RUN });
        this.sendViews();
        return;
      }
      if (g.draft.length === 0 && g.urgent.length === 0 && g.drop.length === 0 && (g.routes ?? []).length === 0) return;
      this.store.set({ gantt: { ...g, draft: [], urgent: [], drop: [], routes: [] } });
      this.sendViews();
    },
    runPlan: compare => {
      // «как сейчас» и черновик, если он есть, — на одних и тех же зёрнах; снимок — строкой от потока расчёта
      const h = this.store.get();
      if (h.plan.running || h.policies.run.running) return;
      const { combo } = h.gantt;
      const plans = compare ? h.gantt.savedPlans : undefined;
      if (compare && (!combo || !plans || plans.length < 2 ||
          (hasDecisions(combo) && !plans.some(x => JSON.stringify(x.plan) === JSON.stringify(combo))) ||
          !plans.every(x => h.gantt.view?.eligible?.includes(JSON.stringify(x.plan))))) return;
      if (combo && (!combinedReady(h) || !compare && !hasDecisions(combo))) return;
      this.planFor = 'gantt';
      this.predictions.clear();
      this.predictionRevision = this.client.revision;
      const { draft, urgent, drop } = h.gantt;
      const routes = h.gantt.routes ?? [];
      // отмены черновика (Б6а) — команды варианта, первыми; маршрут (Б7г) — последним
      const changes: Command[] = combo ? [{ kind: 'recoverPlan', plan: combo }] : [...cancelsOf(drop), ...commandsOf(draft), ...ordersOf(urgent), ...routesOf(routes)];
      const variants: Command[][] = plans
        ? [[], ...plans.map(({ plan }): Command[] => [{ kind: 'recoverPlan', plan }])]
        : [[], ...(changes.length > 0 ? [changes] : [])];
      this.store.set({ plan: { ...NO_RUN, running: true, variants: variants.length, comparison: plans ? { plans, impacts: [] } : undefined, key: combo ? JSON.stringify(combo) : draftKey(draft, urgent, drop, routes) } });
      const seq = ++this.planSeq;
      void this.client.save().then(json => {
        // прервали или прогнали заново, пока снимок шёл, — этого прогона нет
        if (seq === this.planSeq && this.store.get().plan.running) this.planner.run(json, variants, PLAN_RUN.days, PLAN_RUN.seeds);
      });
    },
    stopPlan: () => {
      if (!this.store.get().plan.running) return;
      this.planSeq++;
      this.planner.stop();
      this.store.set({ plan: NO_RUN });
    },
    toggleInv: () => {
      // большое окно поверх карты, как расписание: панели справа, расписание и справочник закрываются
      const open = !this.store.get().inv.open;
      this.store.set({ inv: { open }, ...(open ? { ...this.rightClosed(), ref: { ...this.store.get().ref, open: false }, kpi: { ...this.store.get().kpi, open: false }, ...this.policiesClosed(), ...this.sopClosed(), ...this.portfolioClosed() } : {}), ...(open && this.store.get().gantt.open ? this.ganttClosed() : {}) });
      this.sendViews();
    },
    openInv: id => {
      this.store.set({ inv: { open: true, id }, ...this.rightClosed(), ref: { ...this.store.get().ref, open: false }, kpi: { ...this.store.get().kpi, open: false }, ...this.policiesClosed(), ...this.sopClosed(), ...this.portfolioClosed(), ...(this.store.get().gantt.open ? this.ganttClosed() : {}) });
      this.sendViews();
    },
    // досье серии (Б1д) — поверх остальных окон: открыли из карточки, «Сейчас» или расписания — они остаются под ним
    openDossier: batch => {
      const x = this.store.get().dossier;
      this.store.set({ dossier: { open: true, batch, ...(x.batch === batch && x.view ? { view: x.view } : {}) } });
      this.sendViews();
    },
    reviewDossier: history => {
      const x = this.store.get().dossier;
      if (!x.open) return;
      this.store.set({ dossier: { ...x, history } });
      this.sendViews();
    },
    closeDossier: () => {
      this.store.set({ dossier: { open: false } });
      this.sendViews();
    },
    toggleRef: () => {
      // справочник — большое окно поверх карты, как доска расследования
      const r = this.store.get().ref;
      const open = !r.open;
      this.store.set({ ref: { ...r, open }, ...(open ? { ...this.rightClosed(), inv: { open: false }, kpi: { ...this.store.get().kpi, open: false }, ...this.policiesClosed(), ...this.sopClosed(), ...this.portfolioClosed() } : {}), ...(open && this.store.get().gantt.open ? this.ganttClosed() : {}) });
      this.sendViews();
    },
    setRefTab: tab => this.store.set({ ref: { ...this.store.get().ref, tab } }),
    toggleKpi: () => {
      // K открывает нынешний месяц; закрытый — рычаг «Итогов месяца», щелчок по столбику и стрелки у месяца
      const k = this.store.get().kpi;
      if (k.open) {
        this.store.set({ kpi: { ...k, open: false } });
        this.sendViews();
      } else this.actions.openKpi();
    },
    openKpi: (month, week) => {
      // окно «Показатели» (Б5ж) — большое, как справочник; открыли впервые — вкладка взятого места
      const k = this.store.get().kpi;
      const held = this.store.get().top?.seats?.[0];
      const tab = !k.view && held ? held : k.tab;
      const keep = k.view?.tab === tab && (k.view.month.closed ? k.view.month.from : undefined) === month;
      this.store.set({ kpi: { open: true, tab, ...(week !== undefined ? { week } : {}), ...(k.why ? { why: k.why } : {}), ...(month !== undefined ? { month } : {}), ...(keep ? { view: k.view } : {}) }, ...this.rightClosed(), inv: { open: false }, ref: { ...this.store.get().ref, open: false }, ...this.policiesClosed(), ...this.sopClosed(), ...this.portfolioClosed(), ...(this.store.get().gantt.open ? this.ganttClosed() : {}) });
      this.sendViews();
    },
    setKpiTab: tab => {
      const { view, ...k } = this.store.get().kpi;
      this.store.set({ kpi: { ...k, tab, ...(view?.tab === tab ? { view } : {}) } });
      this.sendViews();
    },
    kpiWhy: id => {
      const { why, ...rest } = this.store.get().kpi;
      this.store.set({ kpi: why === id ? rest : { ...rest, why: id } });
      this.sendViews();
    },
    setKpiMonth: month => {
      const { view, month: was, ...k } = this.store.get().kpi;
      if (was === month) return;
      this.store.set({ kpi: { ...k, ...(month !== undefined ? { month } : {}), ...(view ? { view } : {}) } });
      this.sendViews();
    },
    investigate: (inv, step) => this.client.command({ kind: 'investigate', inv, step, by: 'player' }),
    release: (batch, decision) => this.client.command({ kind: 'release', batch, decision }),
    assess: (deviation, verdict, cause) => this.client.command({ kind: 'assess', deviation, verdict, ...(cause !== undefined ? { cause } : {}), by: 'player' }),
    classify: (deviation, cls) => this.client.command({ kind: 'classify', deviation, cls, by: 'player' }),
    capa: (deviation, action) => this.client.command({ kind: 'capa', deviation, action, by: 'player' }),
    capaRun: capa => this.client.command({ kind: 'capaRun', capa, by: 'player' }),
    setpoint: x => this.client.command({ kind: 'setpoint', ...x, by: 'player' }),
    urgent: (recipe, sku, order, at) => {
      // срочное задание (Б1г) — строка черновика, его полосы — в расписании (0.0.39); «Прогнать план» — что оно изменит;
      // под заказ покупателя (Б6а) — со сроком заказа; из плана запуска (Б6б) — на день пунктирной клетки
      const g = this.store.get().gantt;
      if (g.combo) {
        if (!g.open) this.actions.toggleGantt();
        return;
      }
      this.store.set({ gantt: { ...g, urgent: [...g.urgent, { recipe, sku, ...(order ? { for: order } : {}), ...(at !== undefined ? { at } : {}) }] } });
      if (!g.open) this.actions.toggleGantt();
      else this.sendViews();
    },
    reviewExecution: () => {
      const g = this.store.get().gantt;
      if (g.combo) return;
      this.actions.closeMorning(false);
      if (!g.open) this.actions.toggleGantt();
      this.store.set({ gantt: { ...this.store.get().gantt, tab: 'recovery', reviewExecution: true } });
      this.sendViews();
    },
    ventilation: (room, eco) => {
      if (!holds(this.store.get(), 'director')) return;
      this.actions.setSpeed(0);
      this.client.command({ kind: 'ventilation', room, eco });
    },
    roomChoice: (line, at, action) => {
      if (!holds(this.store.get(), 'director')) return;
      this.actions.setSpeed(0);
      this.client.command({ kind: 'roomChoice', line, at, action });
    },
    stopChoice: (stop, choice) => {
      if (!holds(this.store.get(), 'director')) return;
      this.actions.setSpeed(0);
      this.client.command({ kind: 'stopChoice', stop, choice });
    },
    recoverNotice: id => {
      // После загрузки извещения могут исчезнуть. Идентичность отказа задаёт запись оборудования.
      const names = this.machineNames.bind(this);
      const row = typeof id === 'number' ? this.notices.find(n => n.id === id) : {
        signal: { id: ++this.noticeId, at: id.at, event: { kind: 'failure' as const, ...id } },
        get text() { return T.notices.failure(...names(id.machine, id.part)); },
        go: goOf(this.layout.plan.plant, { kind: 'failure', ...id }),
      };
      if (!row?.signal) return;
      this.actions.setSpeed(0);
      const g = this.store.get().gantt;
      if (this.store.get().morning.open) this.actions.closeMorning(false);
      if (this.store.get().letters.open) this.actions.toggleLetters();
      if (g.combo) {
        if (!g.open) this.actions.toggleGantt();
        return;
      }
      const existing = !!(g.draft.length || g.urgent.length || g.drop.length || g.routes?.length);
      const source = { existing, signal: row.signal, row };
      this.store.set({ ...this.rightClosed(), inv: { open: false }, ref: { ...this.store.get().ref, open: false },
        ...this.policiesClosed(), ...this.sopClosed(), ...this.portfolioClosed(),
        gantt: { ...ganttKept(g), open: true, tab: 'recovery', source } });
      this.sendViews();
    },
    recoverBatch: batch => {
      const g = this.store.get().gantt;
      this.store.set({ gantt: { ...g, recoverBatch: batch } });
      this.sendViews();
    },
    recoverDraft: () => {
      const h = this.store.get();
      const g = h.gantt;
      const preview = g.view?.recovery?.preview;
      if (!g.open || g.tab !== 'recovery' || !holds(h, 'production') || !preview || g.view?.now !== h.t ||
          g.draft.length || g.drop.length || g.urgent.length || g.routes?.length || g.drag) return;
      const r = g.view?.recovery;
      if (r?.incident?.id !== g.source?.signal.id || r?.selected !== (g.recoverBatch ?? '') || r?.incident?.active === false) return;
      const { change, proposed } = preview;
      if (proposed.kit === undefined || proposed.end === undefined || change.notBefore < h.t) return;
      this.store.set({ gantt: { ...g, recoverBatch: preview.pick.key, draft: [change], source: g.source && { ...g.source, existing: false } } });
      this.sendViews();
    },
    saveRecovery: name => {
      const h = this.store.get();
      const { combo, savedPlans = [] } = h.gantt;
      if (!combo || !combinedReady(h) || !hasDecisions(combo) || !canSave(savedPlans, name, combo)) return;
      this.actions.stopPlan();
      this.store.set({ gantt: { ...h.gantt, savedPlans: [...savedPlans, { name: name.trim(), plan: combo }] }, plan: NO_RUN });
      this.sendViews();
    },
    deleteRecovery: name => {
      const h = this.store.get();
      if (!holds(h, 'director') || !h.gantt.savedPlans) return;
      this.actions.stopPlan();
      this.store.set({ gantt: { ...h.gantt, savedPlans: h.gantt.savedPlans.filter(r => r.name !== name) }, plan: NO_RUN });
      this.sendViews();
    },
    openRecovery: name => {
      const h = this.store.get();
      const g = h.gantt;
      const item = g.savedPlans?.find(r => r.name === name);
      if (g.combo && hasDecisions(g.combo) && !g.savedPlans?.some(r => JSON.stringify(r.plan) === JSON.stringify(g.combo))) return;
      if (!item || !g.open || g.tab !== 'recovery' || !holds(h, 'director') || g.drag || g.draft.length || g.urgent.length ||
          g.drop.length || g.routes?.length || item.plan.at !== h.t || !g.view?.eligible?.includes(JSON.stringify(item.plan))) return;
      this.actions.setSpeed(0);
      this.actions.stopPlan();
      this.store.set({ gantt: { ...g, combo: item.plan, source: undefined }, plan: NO_RUN });
      this.sendViews();
    },
    combineRecovery: blank => {
      const h = this.store.get();
      const g = h.gantt;
      const incident = g.view?.recovery?.incident;
      const source = g.source && !g.source.existing && g.source.signal.id === incident?.id
        ? { ...g.source, stop: incident.stop } : g.source;
      if (blank && g.open && g.tab === 'recovery' && holds(h, 'director') && !g.drag && !g.combo && !g.draft.length &&
          !g.drop.length && !g.urgent.length && !g.routes?.length && g.view?.now === h.t) {
        this.actions.setSpeed(0);
        this.actions.stopPlan();
        this.store.set({ gantt: { ...g, source, combo: { at: h.t, shifts: [], fast: [] } }, plan: NO_RUN });
        this.sendViews();
        return;
      }
      const r = g.view?.recovery;
      const x = r?.preview;
      if (!g.open || g.tab !== 'recovery' || !holds(h, 'director') || g.combo || g.drag || (g.source?.existing && g.draft.length) ||
          !r || !x || r.incident?.active === false || r.incident?.id !== g.source?.signal.id ||
          r.selected !== (g.recoverBatch ?? '') || g.view?.now !== h.t || g.urgent.length || g.drop.length || g.routes?.length ||
          g.draft.length !== Number(r.inDraft) || (r.inDraft && (g.draft[0].batch !== x.change.batch || g.draft[0].notBefore !== x.change.notBefore)) ||
          x.change.notBefore < h.t || x.change.notBefore >= x.pick.approved) return;
      this.actions.setSpeed(0);
      this.actions.stopPlan();
      const combo = { at: h.t, shifts: [{ ...x.change, from: x.pick.approved }], fast: [] };
      this.store.set({ gantt: { ...g, source, combo, draft: [] }, plan: NO_RUN });
      this.sendViews();
    },
    editRecovery: combo => {
      const h = this.store.get();
      if (!combinedReady(h) || combo.at !== h.t) return;
      this.actions.stopPlan();
      this.store.set({ gantt: { ...h.gantt, combo }, plan: NO_RUN });
      this.sendViews();
    },
    ganttTab: tab => {
      const g = this.store.get().gantt;
      if (g.combo) return;
      this.store.set({ gantt: { ...g, tab, reviewExecution: undefined } });
      // план запуска (Б6б) считают, только пока открыта его вкладка
      this.sendViews();
    },
    ganttBars: (batch, at) => {
      const g = this.store.get().gantt;
      if (g.combo) return;
      const { from: now } = this.ganttWindow(undefined, g.days);
      // окно — с суток начала его полос, а если это нынешнее окно — снова вслед за часами
      const from = Math.floor(at / DAY) * DAY - (g.days > 1 ? DAY : 0);
      const { from: _f, ...rest } = g;
      this.store.set({ gantt: { ...rest, tab: undefined, focus: batch, ...(from === now ? {} : { from }) } });
      this.sendViews();
    },
    jobsFilter: f => {
      const g = this.store.get().gantt;
      this.store.set({ gantt: { ...g, jobs: f } });
    },
    dropJob: batch => {
      // «Отменить» в черновике (Б6а): прогон расписания и «Прогнать план» — без задания; «Утвердить» — команда `cancel`
      const g = this.store.get().gantt;
      this.store.set({ gantt: { ...g, drop: toggleDrop(g.drop, batch) } });
      this.sendViews();
    },
    fcKey: key => {
      const g = this.store.get().gantt;
      this.store.set({ gantt: { ...g, fcKey: key } });
      this.sendViews();
    },
    // правка прогноза (Б6в): своя — от игрока, с чужого поста — записка начальнику отдела планирования
    fcEdit: (sku, m, cases, memo) => this.send({ kind: 'forecast', sku, m, ...(cases !== undefined ? { cases } : {}) }, memo),
    // политики прогноза (Б6в) — команда поста; записки о политиках не пишут, у чужого поста кнопки погашены
    fcPolicy: (policy, value) => {
      if (holds(this.store.get(), 'production')) this.client.command({ kind: 'policy', policy, value, by: 'player' });
    },
    mrpOrder: (supplier, lines) => {
      // «Заказать» (Б6д): окно «Заказ поставщику» с поставщиком и строками плановых заказов — отправит игрок
      const po = this.store.get().po;
      this.store.set({ po: { ...po, open: true, supplier, lines: lines.map(l => ({ ...l })) } });
      this.sendViews();
    },
    expedite: (po, memo) => this.send({ kind: 'expedite', po }, memo),
    cancelPo: (po, memo) => this.send({ kind: 'cancelPo', po }, memo),
    routeUnit: (batch, stage, unit) => {
      if (holds(this.store.get(), 'production')) this.client.command({ kind: 'route', batch, stage, ...(unit ? { unit } : {}), by: 'player' });
    },
    cancelJob: batch => {
      // «Отменить» в карточке серии (Б6а): команда поста «Производство» или директора; записку об отмене не пишут —
      // у чужого поста кнопка погашена
      if (holds(this.store.get(), 'production')) this.client.command({ kind: 'cancel', batch, by: 'player' });
    },
    toggleFlows: () => this.actions.setLayer(this.store.get().layer === 'people' ? 'plain' : 'people'),
    setLayer: l => {
      // слой данных один (Б1и): с ним стрелки перевозок не проступают; «Потоки — люди» — стрелки переходов людей
      this.stage.forceLayer(l === 'people');
      this.stage.setDataLayer(DATA_LAYERS.has(l) ? (l as 'load' | 'bottle' | 'andon' | 'losses') : undefined);
      this.store.set({ layer: l, floor: { ...this.store.get().floor, hover: undefined } });
      this.sendViews();
    },
    nextLayer: () => this.actions.setLayer(nextLayer(this.store.get().layer)),
    setFloorWin: win => {
      this.store.set({ floor: { ...this.store.get().floor, win } });
      this.sendViews();
    },
    setLossPick: pick => {
      // вид потерь (Б1л) — тот же вид «Пол»: столбики заново, поток расчёта не спрашиваем
      const f = this.store.get().floor;
      this.store.set({ floor: { ...f, pick, hover: undefined } });
      this.stage.setFloor(f.view, pick);
    },
    setLossSpot: spot => this.store.set({ floor: { ...this.store.get().floor, spot } }),
    showSpot: spot => {
      // планёрка (Б1л): место главной потери — карточка его вещи с блоком «Потери» за вчера
      const at = this.stage.losses.spots.find(x => x.spot === spot);
      if (!at) return;
      this.store.set({ floor: { ...this.store.get().floor, win: 'yesterday', spot } });
      this.actions.closeMorning(false);
      this.actions.show(at.thing);
    },
    understood: kind => {
      const list = this.store.get().firsts;
      if (list.includes(kind)) return;
      const next = [...list, kind];
      keepFirsts(windowKeep(), next);
      this.store.set({ firsts: next });
    },
    conclude: (inv, cause, fate) => this.client.command({ kind: 'conclude', inv, cause, fate, by: 'player' }),
    pickScenario: id => {
      // экран «Кампания» (Б9): новый завод сценария; мир стоит до «Взять» на экране мест
      if (!this.db.scenarios[id] || !this.store.get().campaign.open) return;
      this.client.start({ kind: 'start', scenario: id, ...(this.seed !== undefined ? { seed: this.seed } : {}) });
      this.store.set({ campaign: { open: false }, seats: { open: true, pick: [] } });
    },
    nextScenario: () => {
      this.speed = 0;
      this.ff = false;
      this.client.command({ kind: 'next', by: 'player' });
    },
    toggleMenu: () => {
      const m = this.store.get().menu;
      this.store.set({ menu: { ...m, open: !m.open } });
      if (!m.open) void this.refreshSaves();
    },
    saveGame: () => {
      if (this.ff || this.client.busy) this.saveDue = 'manual';
      else void this.save('manual');
    },
    loadGame: slot => void this.loadSlot(slot),
    deleteGame: slot => void removeSlot(this.disk, slot).then(() => this.refreshSaves()),
    toggleGoals: () => {
      const g = this.store.get().goals;
      this.store.set({ goals: { ...g, open: !g.open }, ...(!g.open ? this.rightClosed('goals') : {}) });
      if (g.open) document.querySelector<HTMLButtonElement>('.departments [data-id=goals]')?.focus({ preventScroll: true });
      // Цели закрывают и другие панели. Без отписки повторное открытие на паузе
      // оставит пустую панель: поток уже отправлял тот же вид.
      this.sendViews();
      this.seenLetters();
    },
    selfInspection: cmd => this.client.command(cmd),
    toggleLetters: () => {
      const l = this.store.get().letters;
      this.store.set({ letters: { ...l, open: !l.open } });
      if (l.open) document.querySelector<HTMLButtonElement>('.departments [data-id=letters]')?.focus({ preventScroll: true });
      // открыли — письмо сверху (или то, что было открыто) прочитано
      const id = l.at ?? l.view?.rows[0]?.id;
      if (!l.open && id) this.actions.readLetter(id);
    },
    readLetter: id => {
      const l = this.store.get().letters;
      this.store.set({ letters: { ...l, at: id } });
      if (l.view?.rows.some(r => r.id === id && r.read === undefined)) this.client.command({ kind: 'letter', op: 'read', id });
    },
    showLetter: go => {
      // «Показать» (Б9): как щелчок по извещению — вещь, панель или досье серии
      if ('thing' in go) this.actions.show(go.thing);
      else if ('dossier' in go) this.actions.openDossier(go.dossier);
      else if (go.panel === 'lab' && go.target) {
        const lab = this.store.get().lab;
        this.store.set({
          ...this.rightClosed('lab'),
          lab: { ...lab, open: true, tab: 'queue', rush: undefined, target: go.target, view: lab.open && lab.tab === 'queue' ? lab.view : undefined },
        });
        this.sendViews();
        this.seenLetters();
      } else if (go.panel === 'goals') {
        if (!this.store.get().goals.open) this.actions.toggleGoals();
      } else this.actions.go({ panel: go.panel });
    },
    skipLetter: id => this.client.command({ kind: 'letter', op: 'skip', id }),
    toggleChronicle: () => {
      const c = this.store.get().chronicle;
      this.store.set({ chronicle: { ...c, open: !c.open, back: 0 } });
      this.sendViews();
    },
    chronicleAt: (scale, back) => {
      const c = this.store.get().chronicle;
      this.store.set({ chronicle: { ...c, scale, back: Math.max(0, back) } });
      this.sendViews();
    },
    showChronicle: (scale, back) => {
      // глава с планёрки — сутки до неё: планёрка закрывается, хроника — поверх
      if (this.store.get().morning.open) this.actions.closeMorning(false);
      this.store.set({ chronicle: { ...this.store.get().chronicle, open: true, scale, back } });
      this.sendViews();
    },
    exportChronicle: () => {
      this.store.set({ chronicle: { ...this.store.get().chronicle, exporting: true } });
      this.sendViews();
    },
    chronicleGo: go => {
      // щелчок по вещи записи (Б10): как по извещению — карточка вещи или досье серии
      if ('thing' in go) this.actions.show(go.thing);
      else this.actions.openDossier(go.dossier);
    },
    skipTutorial: () => this.client.command({ kind: 'letter', op: 'skipAll' }),
    openSeats: () => {
      // сменить место — на паузе; «Взять» пустит мир с прежней скоростью
      if (this.speed !== 0) this.resume = this.speed;
      this.speed = 0;
      this.ff = false;
      this.store.set({ seats: { open: true, pick: [...(this.store.get().top?.seats ?? [])] } });
      this.hud();
    },
    pickSeat: seat => {
      const h = this.store.get();
      if (!this.scenario.seats.includes(seat)) return;
      const pick = h.seats.pick.includes(seat) ? h.seats.pick.filter(x => x !== seat) : [...h.seats.pick, seat];
      this.store.set({ seats: { ...h.seats, pick } });
    },
    takeSeats: () => {
      const h = this.store.get();
      if (h.seats.pick.length === 0) return;
      this.client.command({ kind: 'seat', seats: h.seats.pick });
      // режимы отделов места (Б5б): выбранные на экране — командами `mode` уже со взятого места; тот же выбор — не шлём
      const kept = h.top?.modes ?? {};
      for (const [head, mode] of Object.entries(h.seats.modes ?? {}) as [Head, DeptMode][]) if (kept[head] !== mode) this.client.command({ kind: 'mode', head, mode, by: 'player' });
      this.store.set({ seats: { open: false, pick: [] } });
      this.actions.setSpeed(this.resume);
      this.firstLetter();
    },
    pickMode: (head, mode) => {
      const st = this.store.get().seats;
      this.store.set({ seats: { ...st, modes: { ...st.modes, [head]: mode } } });
    },
    closeSeats: () => {
      // в начале партии место нужно выбрать: закрыть экран нечем
      if (!this.store.get().top?.seats) return;
      this.store.set({ seats: { open: false, pick: [] } });
      this.firstLetter();
    },
    setStock: patch => {
      const st = this.store.get().stock;
      this.store.set({ stock: { ...st, query: { ...st.query, ...patch } } });
      this.sendViews();
    },
    select: t => {
      const back = this.backToRow;
      this.backToRow = undefined;
      if (!t && back) t = back();
      if (same(t, this.selected)) {
        if (back) this.store.set({ cardFocus: undefined });
        return;
      }
      this.selected = t;
      this.store.set({ selected: t, card: undefined, cardFocus: undefined });
      this.sendViews();
      this.seenLetters();
    },
    openMorning: () => {
      // последняя планёрка, которую окно видело; до первой — нечего открыть
      if (this.morningSeen === Number.NEGATIVE_INFINITY) return;
      this.store.set({ morning: { open: true, day: momentOf(this.store.get().start, this.morningSeen).day } });
      this.sendViews();
    },
    closeMorning: resume => {
      this.store.set({ morning: { open: false, day: this.store.get().morning.day } });
      document.querySelector<HTMLButtonElement>('.departments [data-id=morning]')?.focus({ preventScroll: true });
      if (resume && this.speed === 0) this.actions.setSpeed(this.resume);
      this.sendViews();
    },
    toggleCash: () => {
      const c = this.store.get().cash;
      this.store.set({ cash: { ...c, open: !c.open }, ...this.rightClosed('cash') });
      this.sendViews();
      // письмо, которое ждёт кассу (Б9), кончается сразу, а не со следующим срезом: на паузе его нет
      this.seenLetters();
    },
    toggleLab: () => {
      const l = this.store.get().lab;
      this.store.set({ lab: { ...l, target: undefined, rush: undefined, open: !l.open }, ...this.rightClosed('lab') });
      if (l.open) document.querySelector<HTMLButtonElement>('.departments [data-id=lab]')?.focus({ preventScroll: true });
      this.sendViews();
      this.seenLetters();
    },
    showShift: (shift, watch, room) => {
      if (this.store.get().morning.open) this.actions.closeMorning(false);
      const n = this.store.get().now;
      this.store.set({ ...this.rightClosed('now'), now: { ...n, open: true, shift, watch, room } });
      this.sendViews();
    },
    toggleNow: () => {
      const n = this.store.get().now;
      this.store.set({ now: { ...n, open: !n.open, shift: undefined }, ...this.rightClosed('now') });
      if (n.open) document.querySelector<HTMLButtonElement>('.departments [data-id=now]')?.focus({ preventScroll: true });
      this.sendViews();
    },
    toggleJournal: () => {
      // закрыли — запись, на которой открывали, больше не раскрыта; отбор остаётся
      const { focus, delivery, ...j } = this.store.get().journal;
      if (j.open && delivery) {
        this.store.set({ journal: { open: false, page: 0 }, portfolio: { open: true, returning: true } });
        this.sendViews();
        return;
      }
      const open = !j.open;
      this.store.set({ journal: { ...j, open, ...(open && focus !== undefined ? { focus } : {}) }, ...this.rightClosed('journal'), ...(open ? this.bigClosed() : {}) });
      this.sendViews();
    },
    openJournal: (focus, delivery) => {
      // «Почему?» (Б5а): журнал на этой записи — без отбора, чтобы она была видна; запись раскрыта. Досье серии — поверх
      // всего: его закрывают, к серии ведёт «К вещи»
      const j = this.store.get().journal;
      const keep = focus !== undefined ? { focus } : { ...(j.seat ? { seat: j.seat } : {}), ...(j.who ? { who: j.who } : {}) };
      this.store.set({ journal: { open: true, page: 0, ...keep, ...(delivery ? { delivery } : {}), ...(!delivery && j.view ? { view: j.view } : {}) }, ...this.rightClosed('journal'), ...this.bigClosed(), ...(this.store.get().dossier.open ? { dossier: { open: false } } : {}) });
      this.sendViews();
    },
    setJournal: patch => {
      const j = this.store.get().journal;
      const seat = patch.seat === null ? undefined : (patch.seat ?? j.seat);
      const who = patch.who === null ? undefined : (patch.who ?? j.who);
      this.store.set({ journal: { open: j.open, delivery: j.delivery, page: patch.page ?? 0, ...(seat ? { seat } : {}), ...(who ? { who } : {}), ...(j.view ? { view: j.view } : {}) } });
      this.sendViews();
    },
    watch: key => {
      const row = this.store.get().now.view?.rows.find(r => r.key === key);
      if (!row || this.store.get().seats.open) return;
      // прежняя скорость — та, что была до первого «Смотреть»: смотрят другую работу — к ней же и вернёмся
      const resume = this.watching?.resume ?? this.speed;
      if (row.thing) this.actions.show(row.thing);
      this.actions.setSpeed(1);
      this.watching = { key, resume };
      this.store.set({ watch: row });
      this.sendViews();
    },
    unwatch: () => {
      if (this.watching) this.actions.setSpeed(this.watching.resume);
    },
    setLabTab: tab => {
      this.store.set({ lab: { ...this.store.get().lab, target: undefined, tab } });
      this.sendViews();
    },
    setLabChart: (test, product) => {
      // прежняя карта — до новой: тот же вид поток второй раз не шлёт
      this.store.set({ lab: { ...this.store.get().lab, of: { test, ...(product ? { product } : {}) } } });
      this.sendViews();
    },
    passReview: (test, person) => this.client.command({ kind: 'passReview', test, person }),
    rush: lot => {
      this.store.set({ lab: { ...this.store.get().lab, rush: undefined } });
      this.client.command({ kind: 'rush', lot, by: 'player' });
    },
    overtime: (dept, mode) => this.client.command({ kind: 'overtime', dept, mode, by: 'player' }),
    waste: () => this.client.command({ kind: 'waste', by: 'player' }),
    answer: (n, ok) => this.client.command({ kind: ok ? 'accept' : 'decline', n }),
    setMode: (head, mode) => this.client.command({ kind: 'mode', head, mode, by: 'player' }),
    maintain: (machine, part) => this.client.command({ kind: 'maintain', machine, part }),
    // служебная записка (Б5д): команды чужого отдела — его руководителю; отозвать; ответ на «Просят решить»
    memo: cmds => this.client.command({ kind: 'memo', cmds }),
    withdraw: n => this.client.command({ kind: 'withdraw', n }),
    answerFork: (n, opt, day) => this.client.command({ kind: 'answer', n, opt, ...(day !== undefined ? { day } : {}) }),
    togglePolicies: () => {
      // окно «Политики» (Б5г) — большое, как справочник и показатели: панели справа и другие большие окна закрываются
      const p = this.store.get().policies;
      const open = !p.open;
      this.store.set({ policies: { ...p, open }, ...(open ? { ...this.rightClosed(), inv: { open: false }, ref: { ...this.store.get().ref, open: false }, kpi: { ...this.store.get().kpi, open: false }, ...this.sopClosed(), ...this.portfolioClosed() } : {}), ...(open && this.store.get().gantt.open ? this.ganttClosed() : {}) });
      this.sendViews();
    },
    setPolicyTab: head => this.store.set({ policies: { ...this.store.get().policies, tab: head } }),
    draftPolicy: (policy, of, value) => {
      // то же, что сейчас, — из черновика; `overtime` с отделом — сверхурочные отдела (Б4а)
      const p = this.store.get().policies;
      const key = policyKey(policy, of);
      const tabs = p.view?.tabs ?? [];
      const now = policy === 'overtime' ? tabs.flatMap(x => x.overtime).find(o => o.dept === of)?.mode : tabs.flatMap(x => x.rows).find(r => r.policy === policy && r.of === of)?.value;
      const draft = { ...p.draft };
      if (now !== undefined && sameValue(now, value)) delete draft[key];
      else draft[key] = value;
      this.store.set({ policies: { ...p, draft } });
    },
    runPolicies: () => {
      // «как сейчас» и черновик на одних и тех же зёрнах (Б5г); «как сейчас» снимка, уже посчитанное, — из запаса
      const h = this.store.get();
      const p = h.policies;
      const cmds = draftCommands(p.draft);
      if (p.run.running || h.plan.running || cmds.length === 0) return;
      this.planFor = 'policies';
      this.store.set({ policies: { ...p, run: { ...NO_POLICY_RUN, running: true, key: JSON.stringify(p.draft), progress: { index: 0, k: 0 } } } });
      const seq = ++this.planSeq;
      void this.client.save().then(json => {
        if (seq !== this.planSeq || !this.store.get().policies.run.running) return;
        const base = this.policyBase?.json === json ? this.policyBase : undefined;
        this.policyRun = { json, withBase: !base };
        if (base) {
          const q = this.store.get().policies;
          this.store.set({ policies: { ...q, run: { ...q.run, at: base.at, sums: [base.sum], progress: { index: 1, k: 0 } } } });
        }
        this.planner.run(json, base ? [cmds] : [[], cmds], POLICY_RUN.days, POLICY_RUN.seeds);
      });
    },
    stopPolicies: () => {
      const p = this.store.get().policies;
      if (!p.run.running) return;
      this.planSeq++;
      this.planner.stop();
      this.store.set({ policies: { ...p, run: NO_POLICY_RUN } });
    },
    applyPolicies: () => {
      // черновик — команды `policy` игрока по порядку; политики чужого поста окно не даёт задать, движок отказал бы (3е)
      const p = this.store.get().policies;
      const cmds = draftCommands(p.draft);
      if (cmds.length === 0) return;
      for (const cmd of cmds) this.client.command({ ...cmd, by: 'player' });
      this.store.set({ policies: { ...p, draft: {} } });
    },
    resetPolicies: () => {
      const p = this.store.get().policies;
      if (Object.keys(p.draft).length > 0) this.store.set({ policies: { ...p, draft: {} } });
    },
    toggleBuild: () => {
      // стройка (Б7б) — место директора: без него инструмента нет, движок не примет
      if (!this.builder.on && !holds(this.store.get(), 'director')) return;
      this.builder.toggle();
      this.buildHud();
      this.sendViews();
    },
    buildPick: patch => {
      this.builder.set(patch);
      this.buildHud();
      this.sendViews();
    },
    buildUndo: () => this.send({ kind: 'site', op: { op: 'undo' } }),
    buildDone: () => this.send({ kind: 'site', op: { op: 'done' } }),
    toggleSop: () => {
      // окно совещания S&OP (Б6г) — большое, как политики: панели справа и другие большие окна закрываются
      const p = this.store.get().sop;
      const open = !p.open;
      this.store.set({ sop: { ...p, open }, ...(open ? { ...this.rightClosed(), inv: { open: false }, ref: { ...this.store.get().ref, open: false }, kpi: { ...this.store.get().kpi, open: false }, ...this.policiesClosed(), ...this.portfolioClosed() } : {}), ...(open && this.store.get().gantt.open ? this.ganttClosed() : {}) });
      this.sendViews();
    },
    setSopCell: (product, i, days) => {
      // черновик — от показанного плана: клетка меняется, остальные — как в окне; совпал с показанным — черновика нет
      const p = this.store.get().sop;
      const shown = p.view?.cover;
      if (!shown || !shown[product]) return;
      const base = p.draft ?? shown;
      const draft = Object.fromEntries(Object.entries(base).map(([k, xs]) => [k, k === product ? xs.map((x, j) => (j === i ? days : x)) : [...xs]]));
      const same = p.view?.shown !== 'draft' && Object.entries(draft).every(([k, xs]) => xs.every((x, j) => x === shown[k]?.[j]));
      this.store.set({ sop: { ...p, draft: same ? undefined : draft } });
      this.sendViews();
    },
    resetSop: () => {
      const p = this.store.get().sop;
      if (!p.draft) return;
      this.store.set({ sop: { ...p, draft: undefined } });
      this.sendViews();
    },
    approveSop: () => {
      // «Утвердить» (Б6г): показанный план — черновик или лучший план совещания — команда `sop`; черновик больше не нужен
      const p = this.store.get().sop;
      const cover = p.view?.cover;
      if (!cover || !p.view?.open) return;
      this.client.command({ kind: 'sop', cover: Object.fromEntries(Object.entries(cover).map(([k, xs]) => [k, [...xs]])), by: 'player' });
      this.store.set({ sop: { ...p, draft: undefined } });
      this.sendViews();
    },
    togglePortfolio: () => {
      // окно «Портфель» (Б7д) — большое, как S&OP: панели справа и другие большие окна закрываются
      const p = this.store.get().portfolio;
      const open = !p.open;
      // закрыто — вида нет: открытое снова ждёт свежего, а не показывает прежний
      this.store.set({ portfolio: open ? { ...p, open } : { open }, ...(open ? { ...this.rightClosed(), inv: { open: false }, ref: { ...this.store.get().ref, open: false }, kpi: { ...this.store.get().kpi, open: false }, ...this.policiesClosed(), ...this.sopClosed() } : {}), ...(open && this.store.get().gantt.open ? this.ganttClosed() : {}) });
      this.sendViews();
      if (open) this.seenLetters();
    },
    projectStart: product => this.send({ kind: 'project', op: 'start', product }),
    projectStop: id => this.send({ kind: 'project', op: 'stop', id }),
    projectSell: (id, sell) => this.send({ kind: 'project', op: 'protocol', id, sell }),
    moveVisit: (asset, day) => this.client.command({ kind: 'visit', asset, day, by: 'player' }),
    equip: op => this.send({ kind: 'equip', op }),
    togglePo: () => {
      const po = this.store.get().po;
      this.store.set({ po: { ...po, open: !po.open } });
      this.sendViews();
    },
    setPo: patch => {
      const po = this.store.get().po;
      // другой поставщик — строки прежнего ему не годятся
      const lines = patch.lines ?? (patch.supplier !== undefined && patch.supplier !== po.supplier ? [] : po.lines);
      this.store.set({ po: { ...po, ...(patch.supplier !== undefined ? { supplier: patch.supplier } : {}), lines } });
      this.sendViews();
    },
    suggestPo: () => {
      // «Предложить» (Б5б): строки правила снабжения у этого поставщика — то, что он заказал бы сейчас
      const po = this.store.get().po;
      const v = po.view;
      const supplier = po.supplier ?? v?.supplier;
      const plan = v?.plan.find(x => x.supplier === supplier) ?? (po.supplier ? undefined : v?.plan[0]);
      if (!plan) return;
      this.store.set({ po: { ...po, supplier: plan.supplier, lines: plan.lines.map(l => ({ ...l })) } });
      this.sendViews();
    },
    sendPo: () => {
      const h = this.store.get();
      const po = h.po;
      const supplier = po.supplier ?? po.view?.supplier;
      if (!supplier || po.lines.length === 0) return;
      const cmd: Command = { kind: 'po', supplier, lines: po.lines.map(l => ({ material: l.material, qty: l.qty })) };
      // пост «Снабжение и склад» не у игрока — записка начальнику отдела снабжения (Б5д)
      this.client.command(holds(h, 'supply') ? { ...cmd, by: 'player' } : { kind: 'memo', cmds: [cmd] });
      this.store.set({ po: { ...po, lines: [] } });
      this.sendViews();
    },
    roster: (person, shift) => this.client.command({ kind: 'roster', person: `E${person}`, shift, by: 'player' }),
    vacancy: (role, shift, via, memo) => this.send({ kind: 'vacancy', role, shift, via }, memo),
    closeVacancy: (id, memo) => this.send({ kind: 'close', vacancy: id }, memo),
    approvePair: pair => this.send({ kind: 'pairApprove', pair }),
    hire: (candidate, trial, memo) => this.send({ kind: 'hire', candidate, trial }, memo),
    dismiss: (person, why) => this.client.command({ kind: 'dismiss', person: `E${person}`, why, by: 'player' }),
    leaveAdd: (person, from, days, memo) => this.send({ kind: 'leave', person: `E${person}`, op: 'add', from, days }, memo),
    leaveMove: (person, part, from, memo) => this.send({ kind: 'leave', person: `E${person}`, op: 'move', part, from }, memo),
    leaveDrop: (person, part, memo) => this.send({ kind: 'leave', person: `E${person}`, op: 'drop', part }, memo),
    leaveDeputy: (person, part, deputy, memo) => this.send({ kind: 'leave', person: `E${person}`, op: 'deputy', part, ...(deputy !== undefined ? { deputy: `E${deputy}` } : {}) }, memo),
    deputy: (head, person) => this.client.command({ kind: 'deputy', head, person: person === null ? null : `E${person}`, by: 'player' }),
    also: (person, role, on, memo) => this.send({ kind: 'also', person: `E${person}`, role, on }, memo),
    setCashPage: page => {
      this.store.set({ cash: { ...this.store.get().cash, page } });
      this.sendViews();
    },
    showUnit: n => this.actions.show({ kind: 'unit', n }),
    // Исходная панель остаётся смонтированной. Её фильтры и раскрытые записи сохраняет React.
    follow: (t, from, focus) => {
      const origin = this.viewOf();
      const selected = this.selected;
      const panel = from.closest('[role=dialog]');
      const scroll = panel?.scrollTop;
      this.actions.show(t, focus);
      if (!focus) this.store.set({ cardFocus: { section: 'title' } });
      this.backToRow = () => {
        if (!panel?.isConnected) return;
        this.applyView(origin);
        if (scroll !== undefined) panel.scrollTop = scroll;
        const target = from.isConnected ? from : panel.querySelector<HTMLElement>('.close');
        target?.focus({ preventScroll: true });
        return selected;
      };
    },
    show: (t, focus) => {
      this.inspectionWalk = undefined;
      const r = t.kind === 'room' ? this.layout.rooms[t.i] : undefined;
      const b =
        t.kind === 'unit'
          ? palletBoxes([...this.pallets, ...this.carriedNow]).find(x => same(x.thing, t))
          : t.kind === 'machine' || t.kind === 'equipment'
            ? this.machineBoxes.find(x => same(x.thing, t))
            : t.kind === 'truck'
              ? truckBoxes(this.trucksNow).find(x => same(x.thing, t))
              : r
              ? { min: [r.x, 0, r.z] as V3, max: [r.x + r.w, 0, r.z + r.d] as V3 }
              : undefined;
      if (b) {
        const cam = this.stage.cam;
        const el = this.stage.renderer.domElement;
        cam.target.set((b.min[0] + b.max[0]) / 2, 0, (b.min[2] + b.max[2]) / 2);
        cam.half = Math.min(cam.half, 8);
        // вещь — посреди части экрана, не закрытой панелью справа, и выше карточки (она снизу слева)
        const box = el.getBoundingClientRect();
        const panel = (document.getElementById('stock') ?? document.getElementById('cash') ?? document.getElementById('lab') ?? document.getElementById('now'))?.getBoundingClientRect();
        // слева — столбец слоёв: вещь — посреди просвета между ним и панелью
        const layers = document.querySelector('.layers')?.getBoundingClientRect();
        const left = layers && layers.right < (panel?.left ?? box.right) - 200 ? layers.right - box.left : 0;
        const right = panel ? Math.max(left, panel.left - box.left) : box.width;
        cam.pan((left + right) / 2 - box.width / 2, -0.2 * box.height, el.clientHeight);
        // матрицы камеры — сейчас, а не в следующем кадре: точка вещи на экране и луч щелчка сразу новые
        cam.update(0);
      }
      this.actions.select(t);
      if (focus === 'title' || (t.kind === 'dev' && focus)) this.store.set({ cardFocus: { section: focus } });
    },
  };

  /**
   * Большие окна во всю ширину — доска расследования и справочник — закрыты (Б5а): журнал справа открывают из них, а под
   * ними его не видно; к ним ведёт «К вещи».
   */
  private bigClosed(): Partial<Hud> {
    const h = this.store.get();
    return { ...(h.inv.open ? { inv: { open: false } } : {}), ...(h.ref.open ? { ref: { ...h.ref, open: false } } : {}), ...(h.kpi.open ? { kpi: { ...h.kpi, open: false } } : {}) };
  }

  private rightClosed(keep?: 'stock' | 'cash' | 'lab' | 'now' | 'journal' | 'goals'): Partial<Hud> {
    const h = this.store.get();
    return {
      ...(keep ? { ...this.bigClosed(), ...this.sopClosed(), ...this.policiesClosed(), ...this.portfolioClosed() } : {}),
      ...(keep !== 'goals' && h.goals.open ? { goals: { ...h.goals, open: false } } : {}),
      ...(keep !== 'stock' ? { stock: { ...h.stock, open: false } } : {}),
      ...(keep !== 'cash' ? { cash: { ...h.cash, open: false } } : {}),
      ...(keep !== 'lab' ? { lab: { ...h.lab, open: false, rush: undefined } } : {}),
      ...(keep !== 'now' ? { now: { ...h.now, open: false } } : {}),
      ...(keep !== 'journal' ? { journal: { ...h.journal, open: false, delivery: undefined } } : {}),
      ...(keep && h.gantt.open ? { gantt: { ...ganttKept(h.gantt), open: false } } : {}),
    };
  }

  /** «Меньше движения»: камера поворачивает без доворота, крупность меняется сразу, переходы страницы мгновенны. */
  private applyLess(on: boolean) {
    this.stage.cam.less = on;
    document.documentElement.dataset.motion = on ? 'less' : 'full';
  }

  /** Перестали смотреть работу: строка «Сейчас» больше не нужна, пока не открыта панель или карточка. */
  private stopWatching() {
    if (!this.watching) return;
    this.watching = undefined;
    this.store.set({ watch: undefined });
    this.sendViews();
  }

  /** Расписание закрыто: черновик и окно времени остаются. */
  /** Итог варианта прогона политик (Б5г): «как сейчас» — ещё и в запас снимка. */
  policyVariant(index: number, at: number, sum: RunSum) {
    const p = this.store.get().policies;
    const run = this.policyRun;
    const i = run?.withBase ? index : index + 1;
    if (run?.withBase && index === 0) this.policyBase = { json: run.json, sum, at };
    const sums = [...p.run.sums];
    sums[i] = sum;
    this.store.set({ policies: { ...p, run: { ...p.run, at, sums } } });
  }

  /** Ход прогона политик (Б5г): вариант и сколько его зёрен готово. */
  policySeed(index: number, k: number) {
    const p = this.store.get().policies;
    const i = this.policyRun?.withBase ? index : index + 1;
    this.store.set({ policies: { ...p, run: { ...p.run, progress: { index: i, k: k + 1 } } } });
  }

  /** Окно «Политики» закрыто (Б5г): черновик и прогон остаются — их видно, когда окно откроют снова. */
  private policiesClosed(): Partial<Hud> {
    const p = this.store.get().policies;
    return p.open ? { policies: { ...p, open: false } } : {};
  }

  /** Окно совещания S&OP закрыто (Б6г): черновик живёт до «Утвердить» или «Сбросить». */
  private sopClosed(): Partial<Hud> {
    const p = this.store.get().sop;
    return p.open ? { sop: { ...p, open: false } } : {};
  }

  /** Окно «Портфель» закрыто (Б7д). */
  private portfolioClosed(): Partial<Hud> {
    const p = this.store.get().portfolio;
    return p.open ? { portfolio: { open: false } } : {};
  }

  private ganttClosed(): Partial<Hud> {
    const g = this.store.get().gantt;
    return { gantt: { ...ganttKept(g), open: false } };
  }

  /** Окно расписания: с `from` или, вслед за часами, от полуночи — сегодняшней для суток, вчерашней для трёх суток и недели. */
  private ganttWindow(from: number | undefined, days: number): { from: number; to: number } {
    const start = from ?? Math.floor(this.t / DAY) * DAY - (days > 1 ? DAY : 0);
    return { from: start, to: start + days * DAY };
  }

  /**
   * Открытые виды панелей — потоку, если набор изменился: касса полосы — всегда; склад, карточка, планёрка, касса,
   * лаборатория, расписание и призрак того, что тянут, — оба с черновиком.
   */
  private sendViews() {
    const h = this.store.get();
    const st = h.stock;
    const list: ViewQuery[] = [{ id: 'top', view: 'top' }];
    // Цели нужны для верхней полосы, журнал самоинспекции — только для открытого окна подготовки.
    if (this.scenario.goals.length > 0 || this.scenario.firstDelivery || this.scenario.inspection) {
      list.push({ id: 'goals', view: 'goals', ...(this.scenario.inspection && h.goals.open ? { inspectionJournal: true } : {}) });
    }
    // письма сценария (Б9) — всегда, если они у сценария есть: значок писем вверху
    if (lettersOf(this.db, this.scenario.id).length > 0) list.push({ id: 'letters', view: 'letters' });
    // хроника завода (Б10) — пока панель открыта: глава её масштаба
    if (h.chronicle.open) list.push({ id: 'chronicle', view: 'chronicle', scale: h.chronicle.scale, back: h.chronicle.back });
    if (h.chronicle.exporting) list.push({ id: 'chronicle-all', view: 'chronicle', scale: 'all', back: 0 });
    if (st.open) list.push({ id: 'stock', ...st.query });
    if (this.selected) list.push({ id: 'card', view: 'card', thing: this.selected });
    if (h.morning.open && h.morning.day !== undefined) list.push({ id: 'morning', view: 'morning', day: h.morning.day, ...(h.session ? { since: h.session.from } : {}) });
    if (h.cash.open) list.push({ id: 'cash', view: 'cash', page: h.cash.page });
    if (h.lab.open) list.push(h.lab.tab === 'queue' ? { id: 'lab', view: 'lab' } : { id: 'chart', view: 'chart', test: h.lab.of?.test ?? 'test.ipc.mass', ...(h.lab.of?.product ? { product: h.lab.of.product } : {}) });
    // черновик: новые сроки заданий и новые срочные задания (0.0.39) — их полосы расписание показывает до «Утвердить»
    const draft = {
      ...(h.gantt.draft.length > 0 ? { draft: [...h.gantt.draft] } : {}),
      ...(h.gantt.urgent.length > 0 ? { fresh: freshOf(h.gantt.urgent) } : {}),
      ...(h.gantt.drop.length > 0 ? { drop: [...h.gantt.drop] } : {}),
      ...((h.gantt.routes ?? []).length > 0 ? { routes: [...h.gantt.routes!] } : {}),
    };
    if (h.gantt.open) list.push({ id: 'gantt', view: 'gantt', ...this.ganttWindow(h.gantt.from, h.gantt.days), ...draft, ...(h.gantt.tab === 'recovery' ? { combo: h.gantt.combo, savedPlans: h.gantt.savedPlans?.map(r => r.plan), recovery: h.gantt.recoverBatch ?? '', signal: h.gantt.source?.signal } : {}), ...(h.gantt.tab === 'launch' ? { launch: true as const } : {}), ...(h.gantt.tab === 'forecast' ? { forecast: h.gantt.fcKey ? { key: h.gantt.fcKey } : {} } : {}) });
    if (h.gantt.open && h.gantt.drag) list.push({ id: 'ghost', view: 'ghost', ...h.gantt.drag, ...draft });
    // вкладка «Материалы» (Б6д) — свой вид: потребность в материалах дорога, её собирают не чаще раза в секунду
    if (h.gantt.open && h.gantt.tab === 'mrp') list.push({ id: 'mrp', view: 'mrp' });
    if (h.inv.open) list.push({ id: 'inv', view: 'inv', ...(h.inv.id ? { inv: h.inv.id } : {}) });
    if (h.journal.open) list.push({ id: 'journal', view: 'journal', page: h.journal.page, ...(h.journal.seat ? { seat: h.journal.seat } : {}), ...(h.journal.who ? { who: h.journal.who } : {}), ...(h.journal.focus !== undefined ? { focus: h.journal.focus } : {}) });
    if (h.dossier.open && h.dossier.batch !== undefined) list.push({ id: 'dossier', view: 'dossier', batch: h.dossier.batch, history: h.dossier.history });
    if (h.ref.open) list.push({ id: 'ref', view: 'ref' });
    // «Найти» (Б13, шаг 4): пока окно открыто и в поле есть текст; названия типов помещений — на языке окна
    if (h.find.open && h.find.text.trim()) list.push({ id: 'find', view: 'find', text: h.find.text, rooms: T.roomTypes as Record<string, string> });
    if (h.po.open) list.push({ id: 'po', view: 'po', ...(h.po.supplier ? { supplier: h.po.supplier } : {}), lines: h.po.lines.map(l => ({ material: l.material, qty: l.qty })) });
    if (h.kpi.open && h.kpi.week !== undefined) list.push({ id: 'shiftWeek', view: 'shiftWeek', line: h.kpi.week });
    else if (h.kpi.open) list.push({ id: 'kpi', view: 'kpi', tab: h.kpi.tab, ...(h.kpi.why ? { why: h.kpi.why } : {}), ...(h.kpi.month !== undefined ? { month: h.kpi.month } : {}) });
    if (h.policies.open) list.push({ id: 'policies', view: 'policies' });
    if (h.portfolio.open) list.push({ id: 'portfolio', view: 'portfolio' });
    if (h.sop.open) list.push({ id: 'sop', view: 'sop', ...(h.sop.draft ? { draft: Object.fromEntries(Object.entries(h.sop.draft).map(([p, xs]) => [p, [...xs]])) } : {}) });
    // «Сейчас» — и при закрытой панели: карточке — для «Смотреть», смотрящему — чтобы знать, когда работа кончилась
    if (h.now.open || this.selected || this.watching) list.push({ id: 'now', view: 'now', ...(h.now.open && h.now.shift !== undefined ? { shift: true } : {}) });
    // «Пол» (Б1и) — пока включён слой «Загрузка», «Узкие места» (Б1к) или «Потери» (Б1л) и пока открыта карточка помещения
    // или машины: в ней блоки «Загрузка», «Узкие места» и «Потери»; «Андон» (Б1к) — пока включён слой «Проблемы»
    if (h.layer === 'load' || h.layer === 'bottle' || h.layer === 'losses' || this.selected?.kind === 'room' || this.selected?.kind === 'machine') list.push({ id: 'floor', view: 'floor', win: h.floor.win });
    if (h.layer === 'andon') list.push({ id: 'andon', view: 'andon' });
    if (h.build.on) list.push({ id: 'build', view: 'build' });
    const key = JSON.stringify(list);
    if (key === this.viewsSent) return;
    this.viewsSent = key;
    this.client.views(list);
  }

  /**
   * Точка экрана, щелчок в которую выбирает паллету: середина верха груза или одной из боковых граней — та, что не заслонена
   * ни соседями, ни панелями; для сценария в браузере. Паллету не видно — `undefined`.
   */
  clickPoint(n: number): { x: number; y: number } | undefined {
    const t: Thing = { kind: 'unit', n };
    const b = palletBoxes([...this.pallets, ...this.carriedNow]).find(x => same(x.thing, t));
    if (!b) return undefined;
    const [x0, y0, z0] = b.min;
    const [x1, y1, z1] = b.max;
    const [mx, my, mz] = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    const faces: V3[] = [[mx, y1 - 0.02, mz], [x0 + 0.02, my, mz], [x1 - 0.02, my, mz], [mx, my, z0 + 0.02], [mx, my, z1 - 0.02]];
    const canvas = this.stage.renderer.domElement;
    for (const [x, y, z] of faces) {
      const sp = this.stage.screen(x, y, z);
      if (sp && document.elementFromPoint(sp.x, sp.y) === canvas && same(this.thingAt(sp.x, sp.y), t)) return sp;
    }
    return undefined;
  }

  /** Что под курсором (pick.ts): люди и техника — по точке на экране, паллеты, машины и фуры — лучом, помещение — по полу. */
  private thingAt(clientX: number, clientY: number): Thing | undefined {
    // метки слоя данных — столбики, таблички, значки андона — первыми: щёлкают по ним, а не по человеку под ними
    const mark = nearest(this.stage.ray(clientX, clientY), this.markBoxes());
    if (mark) return mark.thing;
    const spots: Spot[] = [];
    const near = (x: number, y: number, z: number, thing: Thing) => {
      const sp = this.stage.screen(x, y, z);
      if (sp) spots.push({ thing, px: Math.hypot(sp.x - clientX, sp.y - clientY) });
    };
    // люди и техника видны, только пока их не скрыла крупность показа (2г)
    if (this.detail[2] < 0.5) {
      for (const f of this.moversNow.people) near(f.x, 0.9, f.z, { kind: 'person', n: f.person });
      for (const v of this.moversNow.vehicles) near(v.x, 1, v.z, { kind: 'vehicle', n: v.vehicle });
    }
    const boxes = [...palletBoxes([...this.pallets, ...this.carriedNow]), ...this.machineBoxes, ...truckBoxes(this.trucksNow)];
    return pick(spots, this.stage.ray(clientX, clientY), boxes, this.layout);
  }

  /**
   * Короба меток слоя данных: столбики «Загрузки» (Б1и), таблички «Узких мест» и значки андона (Б1к), столбики «Потерь» с
   * их местом (Б1л) — с высоты участка таблички и значки крупнее, короба тоже; слой не данных — пусто.
   */
  private markBoxes(): (Box & { spot?: string })[] {
    const l = this.store.get().layer;
    const k = 1 + Math.min(1, Math.max(0, this.stage.site));
    if (l === 'load') return barBoxes(this.stage.floor.spots);
    if (l === 'losses') return lossBoxes(this.stage.losses.bars);
    if (l === 'bottle') return plateBoxes(this.stage.plates.plates, k);
    if (l === 'andon') return andonBoxes(this.stage.andon.marks, k);
    return [];
  }

  /**
   * Метка слоя под курсором — для подсказки: часы частей столбика, ожидание у места, проблемы вещи, потери места (Б1л);
   * мимо — `undefined`.
   */
  private markAt(clientX: number, clientY: number): (Box & { spot?: string }) | undefined {
    const boxes = this.markBoxes();
    return boxes.length > 0 ? nearest(this.stage.ray(clientX, clientY), boxes) : undefined;
  }

  /**
   * Где вещь значка андона (Б1к) и высота её верха, м: помещение — точка у его середины, пол; оборудование и машина — середина
   * следа и высота вида; фура, паллета, техника — где они в этом кадре. Вещи на полу нет — `undefined`.
   */
  private thingTop = (t: Thing): [number, number, number] | undefined => {
    const mid = (b: Box | undefined): [number, number, number] | undefined => (b ? [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2] : undefined);
    switch (t.kind) {
      case 'room': {
        const at = midSpot(this.layout, t.i);
        return at ? [at.x, 0, at.z] : undefined;
      }
      case 'equipment':
      case 'machine':
        return mid(this.machineBoxes.find(x => same(x.thing, t)));
      case 'truck':
        return mid(truckBoxes(this.trucksNow).find(x => same(x.thing, t)));
      case 'unit':
        return mid(palletBoxes([...this.pallets, ...this.carriedNow]).find(x => same(x.thing, t)));
      case 'vehicle': {
        const v = this.moversNow.vehicles.find(x => x.vehicle === t.n);
        return v ? [v.x, 2.2, v.z] : undefined;
      }
      default:
        return undefined;
    }
  };

  /** Наведение на метку: подсказка — у курсора, где он был, когда навели; ушли с метки — подсказки нет. */
  private hover(clientX: number, clientY: number) {
    const f = this.store.get().floor;
    const m = this.markAt(clientX, clientY);
    if ((same(m?.thing, f.hover?.thing) && m?.spot === f.hover?.spot) || (!m && !f.hover)) return;
    this.store.set({ floor: { ...f, hover: m ? { thing: m.thing, x: clientX, y: clientY, ...(m.spot ? { spot: m.spot } : {}) } : undefined } });
  }

  /** Рамка выбранного в этом кадре: след паллеты, машины, фуры, помещения; круг у человека и техники. */
  private outline(): Outline | undefined {
    const t = this.selected;
    if (!t) return undefined;
    const rect = (b: Box): Outline => ({ rect: [b.min[0], b.min[2], b.max[0], b.max[2]], y: Math.max(0, b.min[1]) });
    switch (t.kind) {
      case 'unit': {
        const b = palletBoxes([...this.pallets, ...this.carriedNow]).find(x => same(x.thing, t));
        return b ? rect(b) : undefined;
      }
      case 'equipment':
      case 'machine': {
        const b = this.machineBoxes.find(x => same(x.thing, t));
        return b ? rect(b) : undefined;
      }
      case 'truck': {
        const b = truckBoxes(this.trucksNow).find(x => same(x.thing, t));
        return b ? { ...rect(b), y: 0 } : undefined;
      }
      case 'room': {
        const r = this.layout.rooms[t.i];
        return r ? { rect: [r.x, r.z, r.x + r.w, r.z + r.d], y: 0 } : undefined;
      }
      case 'person': {
        const f = this.moversNow.people.find(x => x.person === t.n);
        return f ? { circle: [f.x, f.z, 0.45], y: 0 } : undefined;
      }
      case 'vehicle': {
        const v = this.moversNow.vehicles.find(x => x.vehicle === t.n);
        return v ? { circle: [v.x, v.z, 1.1], y: 0 } : undefined;
      }
      case 'dev':
      case 'order':
        // отклонения и заказа покупателя на полу нет
        return undefined;
    }
  }

  /** Паллеты сцены заново — после того как бенч сменил `extra`. */
  refreshPallets() {
    this.shownVersion = -1;
    this.showPallets();
  }

  // ---------------------------------------------------------------- ввод (как в «Больнице»)

  private bindInput() {
    const el = this.stage.renderer.domElement;
    // звук (Б11, шаг 1): браузер даёт его после первого нажатия игрока; кнопка окна — щелчок
    const unlock = () => this.sound.unlock();
    window.addEventListener('pointerdown', unlock, { capture: true });
    window.addEventListener('keydown', unlock, { capture: true });
    document.addEventListener(
      'click',
      e => {
        const b = e.target instanceof Element ? e.target.closest('button') : null;
        if (b && !b.disabled) this.sound.play('click');
      },
      { capture: true },
    );
    el.addEventListener(
      'wheel',
      e => {
        e.preventDefault();
        this.stage.cam.zoom(Math.exp(e.deltaY * 0.0012));
      },
      { passive: false },
    );
    el.addEventListener('pointerdown', e => {
      // мышь «для левой руки» (Б13, шаг 2): в сцене левая и правая меняются местами
      const button = sceneButton(e.button, this.store.get().settings.left);
      if (button === 2 || button === 1) {
        this.mouse.drag = { x: e.clientX, y: e.clientY, moved: 0, button: button };
        el.setPointerCapture(e.pointerId);
      } else if (button === 0) {
        // стройка (Б7б): поставить, протянуть, снести
        if (this.builder.on) {
          el.setPointerCapture(e.pointerId);
          this.builder.down(this.cellAt(e.clientX, e.clientY));
          this.buildHud();
          return;
        }
        // ЛКМ — выбрать вещь под курсором; мимо — снять выбор (как в «Больнице»); у столбика «Потерь» (Б1л) — и его место:
        // блок «Потери» карточки раскроет его
        const spot = this.markAt(e.clientX, e.clientY)?.spot;
        if (spot) this.actions.setLossSpot(spot);
        this.actions.select(this.thingAt(e.clientX, e.clientY));
      }
    });
    el.addEventListener('pointermove', e => {
      // мышь двинулась — клетку стройки снова ведёт она, а не стрелки (Б13, шаг 4)
      this.keyCursor = false;
      this.mouse.x = e.clientX;
      this.mouse.y = e.clientY;
      this.mouse.inside = true;
      this.hover(e.clientX, e.clientY);
      if (!this.mouse.drag) return;
      const dx = e.clientX - this.mouse.drag.x;
      const dy = e.clientY - this.mouse.drag.y;
      this.stage.cam.pan(dx, dy, el.clientHeight);
      this.mouse.drag = { x: e.clientX, y: e.clientY, moved: this.mouse.drag.moved + Math.abs(dx) + Math.abs(dy), button: this.mouse.drag.button };
    });
    el.addEventListener('pointerup', e => {
      const button = sceneButton(e.button, this.store.get().settings.left);
      if (button === 0 && this.builder.on) {
        this.builder.up(this.cellAt(e.clientX, e.clientY));
        this.buildHud();
      }
      // ПКМ без протяжки — в стройке снять призрак, инструмент, стройку; иначе — снять выбор
      if (button === 2 && this.mouse.drag && this.mouse.drag.moved < 4) {
        if (this.builder.cancel()) this.buildHud();
        else this.actions.select(undefined);
      }
      if (this.mouse.drag?.button === button) this.mouse.drag = null;
    });
    el.addEventListener('pointerleave', () => {
      this.mouse.inside = false;
      if (this.store.get().floor.hover) this.store.set({ floor: { ...this.store.get().floor, hover: undefined } });
    });
    el.addEventListener('contextmenu', e => e.preventDefault());
    window.addEventListener('blur', () => {
      this.mouse.inside = false;
      this.mouse.keys.clear();
    });
    window.addEventListener('keydown', e => {
      const k = e.code;
      // снимок для себя (Б11, шаг 2) — с любого экрана
      if (k === 'F12') {
        e.preventDefault();
        this.shotWanted = true;
        return;
      }
      // экран «Кем вы будете» — поверх всего: клавиши мира молчат, Esc закрывает его, если место уже выбрано
      if (this.store.get().seats.open) {
        if (k === 'Escape') this.actions.closeSeats();
        return;
      }
      // «Найти» (Б13, шаг 4): Ctrl+F — с любого места, и из поля тоже
      if (k === 'KeyF' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.actions.toggleFind();
        return;
      }
      // в поле ввода — поиск справочника — клавиши пишут текст, а не командуют миром; Esc закрывает окно, как всегда
      if (k !== 'Escape' && (e.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
      // в окне расписания стрелки двигают задание, а не камеру (Gantt.tsx)
      if ((e.target as HTMLElement | null)?.closest?.('.gantt') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(k)) return;
      // Enter и пробел на кнопке или строке в фокусе (Б13, шаг 3) — нажимают её, а не командуют миром
      if ((k === 'Space' || k === 'Enter' || k === 'NumpadEnter') && (e.target as HTMLElement | null)?.closest?.('button, a, [role=button], [role=link], [tabindex]')) return;
      // стройка с клавиатуры (Б13, шаг 4): стрелки — клетка курсора, Enter — поставить или начать и кончить протяжку
      if (this.builder.on && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(k)) {
        e.preventDefault();
        this.keyCell(k);
        return;
      }
      if (this.builder.on && (k === 'Enter' || k === 'NumpadEnter')) {
        e.preventDefault();
        const cell = this.builder.hover;
        if (cell) {
          if (this.builder.drag) this.builder.up(cell);
          else this.builder.down(cell);
          this.buildHud();
        }
        return;
      }
      // клавиши — по карте действий (Б13, шаг 3; src/app/keys.ts): игрок мог их переназначить
      const act = e.ctrlKey || e.metaKey || e.altKey ? undefined : actionOf(this.store.get().settings.keys, k);
      if (act === 'pause') {
        e.preventDefault();
        this.actions.setSpeed(this.speed === 0 && !this.ff ? 1 : 0);
      } else if (act === 'live') this.actions.setSpeed(LIVE);
      else if (act === 'speed1') this.actions.setSpeed(1);
      else if (act === 'speed2') this.actions.setSpeed(2);
      else if (act === 'speed3') this.actions.setSpeed(3);
      else if (act === 'speed4') this.actions.setSpeed(4);
      else if (act === 'morning') this.actions.untilMorning();
      else if (act === 'event') this.actions.untilEvent();
      else if (act === 'turnLeft') this.stage.cam.rotate(-1);
      else if (act === 'turnRight') this.stage.cam.rotate(1);
      else if (act === 'debug') this.actions.toggleDebug();
      else if (act === 'gantt') this.actions.toggleGantt();
      else if (act === 'inv') this.actions.toggleInv();
      else if (act === 'now') this.actions.toggleNow();
      else if (act === 'journal') this.actions.toggleJournal();
      else if (act === 'chronicle') this.actions.toggleChronicle();
      else if (act === 'kpi') this.actions.toggleKpi();
      else if (act === 'policies') this.actions.togglePolicies();
      else if (act === 'sop') this.actions.toggleSop();
      else if (act === 'portfolio') this.actions.togglePortfolio();
      else if (act === 'layer') this.actions.nextLayer();
      // стройка (Б7б; геймдизайн, §12): B — стройка, R — повернуть, Ctrl+Z — отменить шаг
      else if (act === 'build') this.actions.toggleBuild();
      else if (act === 'rotate' && this.builder.on) {
        this.builder.rotate();
        this.buildHud();
      } else if (k === 'KeyZ' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (this.builder.on) this.actions.buildUndo();
      } else if (act === 'ref') {
        e.preventDefault();
        this.actions.toggleRef();
      } else if (act === 'stock') {
        e.preventDefault();
        this.actions.toggleStock();
      } else if (k === 'Escape') {
        // Esc: сначала то, что тянут в расписании, потом досье серии (оно поверх всего) и окно «Заказ поставщику» (поверх
        // склада, Б5б), меню автопауз, выбор, верхнее окно — расписание (оно поверх планёрки), планёрка, затем панель справа
        const h = this.store.get();
        if (this.builder.cancel()) this.buildHud();
        else if (h.gantt.drag) this.actions.cancelDrag();
        else if (h.dossier.open && h.dossier.history) this.actions.reviewDossier();
        else if (h.dossier.open) this.actions.closeDossier();
        else if (h.po.open) this.actions.togglePo();
        else if (h.pauses.open) this.actions.togglePauses();
        else if (h.menu.open) this.actions.toggleMenu();
        else if (h.find.open) this.actions.toggleFind();
        else if (h.settings.open) this.actions.toggleSettings();
        else if (this.selected) this.actions.select(undefined);
        else if (h.gantt.open) this.actions.toggleGantt();
        else if (h.inv.open) this.actions.toggleInv();
        else if (h.ref.open) this.actions.toggleRef();
        else if (h.kpi.open) this.actions.toggleKpi();
        else if (h.policies.open) this.actions.togglePolicies();
        else if (h.sop.open) this.actions.toggleSop();
        else if (h.portfolio.open) this.actions.togglePortfolio();
        else if (h.morning.open) this.actions.closeMorning(false);
        else if (h.cash.open) this.actions.toggleCash();
        else if (h.lab.open) this.actions.toggleLab();
        else if (h.now.open) this.actions.toggleNow();
        else if (h.journal.open) this.actions.toggleJournal();
        else if (h.chronicle.open) this.actions.toggleChronicle();
        else if (h.stock.open) this.actions.toggleStock();
        else if (h.goals.open) this.actions.toggleGoals();
        else if (h.letters.open) this.actions.toggleLetters();
        // закрывать больше нечего — окно «Настройки» (Б13), как меню паузы в играх
        else this.actions.toggleSettings();
      } else this.mouse.keys.add(k);
    });
    window.addEventListener('keyup', e => this.mouse.keys.delete(e.code));
  }

  /** Сдвиг краями окна (курсор ближе 10 точек к краю) и клавишами WASD и стрелками. */
  private edgePan(dt: number) {
    if (this.mouse.drag) return;
    const el = this.stage.renderer.domElement;
    const w = el.clientWidth;
    const h = el.clientHeight;
    const v = 700 * dt;
    let dx = 0;
    let dy = 0;
    const keys = this.mouse.keys;
    // камера — клавишами карты (Б13, шаг 3) и стрелками
    const km = this.store.get().settings.keys;
    if (keys.has(km.left) || keys.has('ArrowLeft')) dx += v;
    if (keys.has(km.right) || keys.has('ArrowRight')) dx -= v;
    if (keys.has(km.up) || keys.has('ArrowUp')) dy += v;
    if (keys.has(km.down) || keys.has('ArrowDown')) dy -= v;
    if (this.mouse.inside && !dx && !dy) {
      const m = 10;
      if (this.mouse.x < m) dx = v;
      else if (this.mouse.x > w - m) dx = -v;
      if (this.mouse.y < m) dy = v;
      else if (this.mouse.y > h - m) dy = -v;
    }
    if (dx || dy) this.stage.cam.pan(dx, dy, h);
  }
}
