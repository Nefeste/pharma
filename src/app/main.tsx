// Страница игры (docs/02-architecture.md, §10): панели React и 3D-вид. Параметры адреса — для проверок:
//   ?q=low|medium|high — пресет качества; ?lang=en — язык; ?bench=1 (&secs=15&warm=3&qualities=low,high&shots=0) —
//   авто-бенч сцены (docs/specs/2026-10-view.md, 2г), &layer=load — со слоем «Загрузка и OEE» (Б1и), bottle и andon —
//   «Узкие места» и «Проблемы» (Б1к), losses — «Потери» (Б1л); ?art=code — машины кодом, без моделей из Blender (#109). В
//   Electron — те же ключи:
//   --q low, --bench, --secs 15, --layer load, --art code. ?scale=1.5 — масштаб интерфейса (Б13), без записи в окно.
import { windows } from './windows';
import { createRoot } from 'react-dom/client';
import { setLang, systemLang, T, type Lang } from '../i18n';
import type { Quality } from '../render/view';
import { App } from '../ui/App';
import { type Actions, Store } from '../ui/store';
import { Game } from './game';
import { kept, medianFrame, PRESET, pickPreset, keep as remember, windowKeep } from './preset';
import { langOf } from './lang';
import { applyScale, keptScale, SCALES } from './scale';
import { ACCESS, applyContrast, keptFlag, systemContrast } from './access';
import { keptKeys } from './keys';
import { measure, overflows } from './overflow';

declare const __VERSION__: string;

const q = new URLSearchParams(location.search);
// язык (Б12, шаг 1): из адреса, иначе выбор игрока в окне, иначе — системы
const lang: Lang = langOf(q.get('lang'), windowKeep(), systemLang());
setLang(lang);
document.documentElement.lang = lang;
document.title = T.app.title;

// масштаб интерфейса (Б13, шаг 1): из адреса (проверки), иначе выбор игрока в окне, иначе — по высоте окна
const want = Number(q.get('scale'));
const scale = (SCALES as readonly number[]).includes(want) ? want : keptScale(windowKeep(), window.innerWidth, window.innerHeight);
applyScale(scale);

const store = new Store();
// повышенный контраст (Б13, шаг 2): выбор игрока, иначе — как просит система; мышь «для левой руки» — выбор игрока
const contrast = keptFlag(windowKeep(), ACCESS.contrast, systemContrast());
applyContrast(contrast);
const left = keptFlag(windowKeep(), ACCESS.left, false);
store.set({ lang, version: __VERSION__, settings: { open: false, scale, contrast, left, keys: keptKeys(windowKeep()) } });
let game: Game | undefined;
const later = <K extends keyof Actions>(k: K) => ((...a: unknown[]) => (game?.actions[k] as (...x: unknown[]) => void)?.(...a)) as Actions[K];
const actions: Actions = {
  setSpeed: later('setSpeed'),
  untilMorning: later('untilMorning'),
  untilEvent: later('untilEvent'),
  togglePauses: later('togglePauses'),
  setPause: later('setPause'),
  toggleBuild: later('toggleBuild'),
  buildPick: later('buildPick'),
  buildUndo: later('buildUndo'),
  buildDone: later('buildDone'),
  go: later('go'),
  setQuality: later('setQuality'),
  pickQuality: later('pickQuality'),
  setWalls: later('setWalls'),
  setLess: later('setLess'),
  toggleSettings: later('toggleSettings'),
  setScale: later('setScale'),
  setContrast: later('setContrast'),
  setLeft: later('setLeft'),
  bindKey: later('bindKey'),
  resetKeys: later('resetKeys'),
  toggleFind: later('toggleFind'),
  findText: later('findText'),
  // окна — на место: у слоя панелей, не у игры (src/app/windows.ts); ставится, когда слой подключён
  windowsHome: () => undefined,
  setSoundLayer: later('setSoundLayer'),
  setLang: later('setLang'),
  setVolume: later('setVolume'),
  setCaptions: later('setCaptions'),
  setArt: later('setArt'),
  toggleDebug: later('toggleDebug'),
  bench: later('bench'),
  toggleStock: later('toggleStock'),
  setStock: later('setStock'),
  select: later('select'),
  showUnit: later('showUnit'),
  show: later('show'),
  follow: later('follow'),
  release: later('release'),
  assess: later('assess'),
  classify: later('classify'),
  capa: later('capa'),
  capaRun: later('capaRun'),
  setpoint: later('setpoint'),
  urgent: later('urgent'),
  ganttTab: later('ganttTab'),
  reviewExecution: later('reviewExecution'),
  ventilation: later('ventilation'),
  roomChoice: later('roomChoice'),
  stopChoice: later('stopChoice'),
  recoverNotice: later('recoverNotice'),
  recoverBatch: later('recoverBatch'),
  recoverDraft: later('recoverDraft'),
  combineRecovery: later('combineRecovery'),
  saveRecovery: later('saveRecovery'),
  openRecovery: later('openRecovery'),
  deleteRecovery: later('deleteRecovery'),
  editRecovery: later('editRecovery'),
  ganttBars: later('ganttBars'),
  jobsFilter: later('jobsFilter'),
  dropJob: later('dropJob'),
  cancelJob: later('cancelJob'),
  mrpOrder: later('mrpOrder'),
  expedite: later('expedite'),
  cancelPo: later('cancelPo'),
  fcKey: later('fcKey'),
  fcEdit: later('fcEdit'),
  fcPolicy: later('fcPolicy'),
  toggleFlows: later('toggleFlows'),
  setLayer: later('setLayer'),
  nextLayer: later('nextLayer'),
  setFloorWin: later('setFloorWin'),
  setLossPick: later('setLossPick'),
  setLossSpot: later('setLossSpot'),
  showSpot: later('showSpot'),
  understood: later('understood'),
  openMorning: later('openMorning'),
  closeMorning: later('closeMorning'),
  toggleCash: later('toggleCash'),
  setCashPage: later('setCashPage'),
  toggleLab: later('toggleLab'),
  toggleNow: later('toggleNow'),
  showShift: later('showShift'),
  toggleJournal: later('toggleJournal'),
  openJournal: later('openJournal'),
  setJournal: later('setJournal'),
  watch: later('watch'),
  unwatch: later('unwatch'),
  setLabTab: later('setLabTab'),
  setLabChart: later('setLabChart'),
  passReview: later('passReview'),
  rush: later('rush'),
  overtime: later('overtime'),
  waste: later('waste'),
  answer: later('answer'),
  setMode: later('setMode'),
  maintain: later('maintain'),
  memo: later('memo'),
  withdraw: later('withdraw'),
  answerFork: later('answerFork'),
  togglePo: later('togglePo'),
  pickMode: later('pickMode'),
  setPo: later('setPo'),
  suggestPo: later('suggestPo'),
  sendPo: later('sendPo'),
  roster: later('roster'),
  vacancy: later('vacancy'),
  closeVacancy: later('closeVacancy'),
  approvePair: later('approvePair'),
  hire: later('hire'),
  dismiss: later('dismiss'),
  leaveAdd: later('leaveAdd'),
  leaveMove: later('leaveMove'),
  leaveDrop: later('leaveDrop'),
  leaveDeputy: later('leaveDeputy'),
  deputy: later('deputy'),
  also: later('also'),
  toggleGantt: later('toggleGantt'),
  setGanttDays: later('setGanttDays'),
  moveGantt: later('moveGantt'),
  drag: later('drag'),
  drop: later('drop'),
  routeDraft: later('routeDraft'),
  routeUnit: later('routeUnit'),
  cancelDrag: later('cancelDrag'),
  approveDraft: later('approveDraft'),
  resetDraft: later('resetDraft'),
  runPlan: later('runPlan'),
  stopPlan: later('stopPlan'),
  toggleInv: later('toggleInv'),
  toggleRef: later('toggleRef'),
  setRefTab: later('setRefTab'),
  toggleKpi: later('toggleKpi'),
  togglePolicies: later('togglePolicies'),
  toggleSop: later('toggleSop'),
  togglePortfolio: later('togglePortfolio'),
  projectStart: later('projectStart'),
  projectStop: later('projectStop'),
  projectSell: later('projectSell'),
  setSopCell: later('setSopCell'),
  resetSop: later('resetSop'),
  approveSop: later('approveSop'),
  setPolicyTab: later('setPolicyTab'),
  draftPolicy: later('draftPolicy'),
  runPolicies: later('runPolicies'),
  stopPolicies: later('stopPolicies'),
  applyPolicies: later('applyPolicies'),
  resetPolicies: later('resetPolicies'),
  moveVisit: later('moveVisit'),
  equip: later('equip'),
  setKpiTab: later('setKpiTab'),
  kpiWhy: later('kpiWhy'),
  setKpiMonth: later('setKpiMonth'),
  openKpi: later('openKpi'),
  openInv: later('openInv'),
  openDossier: later('openDossier'),
  reviewDossier: later('reviewDossier'),
  closeDossier: later('closeDossier'),
  investigate: later('investigate'),
  conclude: later('conclude'),
  pickScenario: later('pickScenario'),
  toggleGoals: later('toggleGoals'),
  selfInspection: later('selfInspection'),
  toggleMenu: later('toggleMenu'),
  nextScenario: later('nextScenario'),
  saveGame: later('saveGame'),
  loadGame: later('loadGame'),
  deleteGame: later('deleteGame'),
  toggleLetters: later('toggleLetters'),
  toggleChronicle: later('toggleChronicle'),
  chronicleAt: later('chronicleAt'),
  showChronicle: later('showChronicle'),
  chronicleGo: later('chronicleGo'),
  exportChronicle: later('exportChronicle'),
  readLetter: later('readLetter'),
  showLetter: later('showLetter'),
  skipLetter: later('skipLetter'),
  skipTutorial: later('skipTutorial'),
  openSeats: later('openSeats'),
  pickSeat: later('pickSeat'),
  takeSeats: later('takeSeats'),
  closeSeats: later('closeSeats'),
};
createRoot(document.getElementById('ui')!).render(<App store={store} actions={actions} />);
// окна: наверх по щелчку, тащить за заголовок (по игре владельца 20.11.2026)
const homeAll = windows(document.getElementById('ui')!);
actions.windowsHome = homeAll;

const asked = (['low', 'medium', 'high'] as Quality[]).find(x => x === q.get('q'));
// пресет: из адреса (проверки) — как есть; иначе запомненный; первый запуск — средний, замер решит (preset.ts)
const quality = asked ?? kept(windowKeep()) ?? 'medium';

/** Промежутки между кадрами за `ms` мс; окно скрывали — `undefined`: замер не в счёт. */
function frameIntervals(ms: number): Promise<number[] | undefined> {
  return new Promise(done => {
    const out: number[] = [];
    let last = 0;
    let first = 0;
    let hid = false;
    const hide = () => {
      if (document.visibilityState !== 'visible') hid = true;
    };
    document.addEventListener('visibilitychange', hide);
    const step = (ts: number) => {
      if (last) out.push(ts - last);
      else first = ts;
      last = ts;
      if (ts - first < ms) requestAnimationFrame(step);
      else {
        document.removeEventListener('visibilitychange', hide);
        done(hid ? undefined : out);
      }
    };
    requestAnimationFrame(step);
  });
}

/** Первый запуск: кадр на среднем пресете дольше 33 мс — низкий; итог запоминается. Игрок успел выбрать сам — его выбор. */
async function firstPreset(g: Game) {
  await new Promise(r => setTimeout(r, PRESET.warm));
  if (document.visibilityState !== 'visible') return;
  const iv = await frameIntervals(PRESET.measure);
  const pick = iv && pickPreset(iv);
  if (!iv || !pick || kept(windowKeep())) return;
  window.__preset = { from: g.stage.quality, frames: iv.length, median: Math.round(medianFrame(iv) ?? 0), to: pick };
  if (pick !== g.stage.quality) g.actions.setQuality(pick);
  remember(windowKeep(), pick);
}

// модели: из Blender (#109) или кодом — `?art=code`; у Electron — `--art code` (после запуска, тем же переключателем)
Game.create(document.getElementById('view')!, store, quality, q.get('art') === 'code' ? 'code' : 'blender', q.get('scn') ?? undefined, /^\d+$/.test(q.get('seed') ?? '') ? Number(q.get('seed')) : undefined)
  .then(async g => {
    game = g;
    window.__game = g;
    // переполнения окна (Б12, шаг 2) — для сценария в браузере
    window.__overflow = () => overflows(measure());
    const args = window.shell ? await window.shell.args() : [];
    const has = (k: string) => q.get(k) === '1' || args.includes(`--${k}`);
    const val = (k: string) => q.get(k) ?? (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : null);
    if (val('art') === 'code' && g.store.get().art !== 'code') g.actions.setArt('code');
    // звука нет в «Авто-бенче» и в снимках сценария браузера (Б11, шаг 1)
    if (has('bench') || has('shot')) g.sound.silence();
    // сценарий браузера: промотка без отрисовки кадров (снимки — после неё)
    if (has('fastff')) g.drawFF = false;
    if (has('bench')) {
      // бенч сцены — директором: экран «Кем вы будете» не заслоняет снимки
      // В упакованной игре нет параметра scn. Закрываем экран кампании, как при явном выборе сцены.
      store.set({ campaign: { open: false } });
      g.actions.pickSeat('director');
      g.actions.takeSeats();
      const { BENCH_LAYERS, runBench } = await import('./bench');
      const num = (k: string) => (val(k) ? Number(val(k)) : undefined);
      const qs = val('qualities')?.split(',') as Quality[] | undefined;
      await runBench(g, { secs: num('secs'), warm: num('warm'), qualities: qs, shots: val('shots') !== '0', ...(BENCH_LAYERS.some(l => l === val('layer')) ? { layer: val('layer') as (typeof BENCH_LAYERS)[number] } : {}) });
    } else if (!asked && !kept(windowKeep())) void firstPreset(g);
  })
  .catch(e => {
    store.set({ error: String(e) });
    console.error(e);
  });
