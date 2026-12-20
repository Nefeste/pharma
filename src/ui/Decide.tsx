// Что делать в карточке (Б1г; docs/specs/2026-10-vertical-slice.md, «Б1г»): карточка отклонения — что вышло за предел,
// что это значит, какие испытания покажут влияние, оценка и срок; решение по серии на выпуске — условия и три кнопки;
// режимы стадии в карточке помещения и оборудования; пояснение при первом событии. Виды — из потока расчёта
// (src/sim/devs.ts) без истины; здесь — слова и щелчок.
import { type ReactNode, useState } from 'react';
import { type Ymd, momentOf } from '../engine/core/calendar';
import { HEAD_SEAT } from '../engine/journal';
import { dayText, named, num, qtyText, T, whenText } from '../i18n';
import type { DevCard, Knobs, Regimes, ReleaseView } from '../sim/devs';
import type { SpeedView } from '../sim/views';
import { capaName, causeText, clsText, headText, priceText, thingText } from './capa';
import { db } from './db';
import { WhoList } from './Journal';
import type { Command } from '../engine/types';
import { actOf, actOn } from './memo';
import { type Actions, holds, type Hud } from './store';
import { attrText, paramNum, paramText } from './units';

type Param = { unit: Parameters<typeof paramText>[0]; target: number; range: [number, number] };

const rangeText = (p: Param) => `${paramNum(p.unit, p.range[0])}–${paramText(p.unit, p.range[1])}`;
const paramName = (id: string) => T.ref.params[id] ?? id;
const testName = (id: string) => named(db?.tests[id]?.name, id);
const devList = (ns: readonly number[]) => ns.map(n => T.dev.no(n)).join(', ');

/** Пределы МОК словами: «97,0–103,0 %», «не меньше 60 Н». */
function limitsText(test: string, min?: number, max?: number): string {
  const attr = db?.tests[test]?.attr;
  if (!attr) return '';
  return T.dev.limits(min !== undefined ? attrText(attr, min) : '', max !== undefined ? attrText(attr, max) : '');
}

/** Пояснение при первом событии вида `kind`: абзац и «Понятно»; понятое не показываем. */
export function First({ kind, hud, actions }: { kind: string | undefined; hud: Hud; actions: Actions }) {
  if (!kind || hud.firsts.includes(kind) || !T.first[kind]) return null;
  return (
    <div className="first" data-test="card-first">
      <div>{T.first[kind]}</div>
      <button type="button" onClick={() => actions.understood(kind)} data-test="first-ok">
        {T.first.ok}
      </button>
    </div>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Что вышло за предел — строками по виду отклонения. */
function whatRows(c: DevCard, start: Ymd): string[] {
  const out: string[] = [];
  if (c.environment) {
    const { temp, guide, restored } = c.environment;
    out.push(T.roomEvent.title + ' · ' + num(temp / 10, 1) + ' °C · ' + T.roomEvent.limit + ' ≤ ' + num(guide / 10) + ' °C');
    out.push(restored === undefined ? T.roomEvent.stopped : T.roomEvent.restored + ' · ' + whenText(start, restored));
  }
  if (c.param) out.push(T.dev.param(paramName(c.param.id), paramText(c.param.unit, c.param.value), paramText(c.param.unit, c.param.target), rangeText(c.param)));
  if (c.ipc) out.push(`${T.dev.ipc(testName(c.ipc.test), c.ipc.out, c.ipc.n)}; ${limitsText(c.ipc.test, c.ipc.min, c.ipc.max)}`);
  if (c.yield) out.push(T.dev.yield(num(c.yield.units), num(c.yield.nominal), `${num(c.yield.alarm / 100)} %`));
  if (c.recon) {
    const m = db?.materials[c.recon.material];
    const q = (n: number) => (m ? qtyText(n, m.unit) : num(n));
    out.push(T.dev.recon(named(m?.name, c.recon.material), q(c.recon.issued), q(c.recon.used), q(c.recon.spoiled), q(c.recon.returned)));
  }
  if (c.tests?.length) out.push(`${T.dev.oos}: ${c.tests.map(x => testName(x.method)).join(', ')}`);
  return out;
}

/** Связанное испытание словами: МОК — точки и сколько вне пределов; испытание балка — результат или «ещё не готово». */
function linkedText(x: DevCard['linked'][number]): string {
  if (!x.done) return T.dev.notYet(testName(x.test));
  if (x.kind === 'ipc') return T.dev.ipcTest(testName(x.test), x.n, x.out);
  return T.dev.labTest(testName(x.test), x.result !== undefined ? attrText(x.attr, x.result) : '', x.out === 0);
}

/** Карточка отклонения: тело. Решать — посту качества; чужой пост — кнопки гаснут, рядом подпись. */
export function DevBody({ c, start, hud, actions, embedded }: { embedded?: boolean; c: DevCard; start: Ymd; hud: Hud; actions: Actions }) {
  const mine = holds(hud, 'quality');
  const late = c.status === 'open' && hud.t > c.due;
  const due = dayText(momentOf(start, c.due).day);
  const people = c.people.map(p => T.card.person(named(db?.roles[p.role]?.name, p.role), p.tab));
  const machines = c.equipment.map(id => named(db?.equipment[id]?.name ?? db?.machines[id]?.name, id));
  const means = c.status === 'assessed' ? T.dev.meansAssessed : c.status === 'closed' ? T.dev.meansClosed : c.block === 'devInv' ? T.dev.meansInv : T.dev.meansOpen;
  const why = (r: string) => T.notices.why[r] ?? r;
  const noneNo = c.block ? why(c.block) : c.none ? `${why(c.none.why)}: ${testName(c.none.test)}` : undefined;
  const who = (colleague: boolean) => (colleague ? T.dev.who_.colleague : T.dev.who_.player);
  // причина при оценке (Б5е): выбор игрока из причин с признаком или «не установлена»; по умолчанию — правило ООК
  const [pick, setPick] = useState<string | undefined>(undefined);
  const cause = pick !== undefined && (pick === 'none' || c.signs.includes(pick)) ? pick : (c.signs[0] ?? 'none');
  return (
    <>
      <dl>
        <Row k={T.card.state}>
          <span className={c.status === 'open' ? 'warn' : ''} data-test="dev-state">
            {T.dev.state[c.status]}
          </span>
        </Row>
        <Row k={T.dev.opened}>{whenText(start, c.opened)}</Row>
        {c.batch ? (
          <Row k={T.card.batch}>
            <span data-test="dev-batch">{c.batch.code}</span>
            {c.batch.held ? <span className="warn"> · {T.dev.held}</span> : null}{' '}
            {!embedded && <button type="button" onClick={() => actions.openDossier(c.batch!.n)} title={T.dossier.hint} data-test="dev-dossier">
              {T.dossier.button}
            </button>}
          </Row>
        ) : null}
        {c.lot ? (
          <Row k={T.card.lot}>
            {named(db?.materials[c.lot.material]?.name, c.lot.material)} <span className="mono">{T.lotCode(...c.lot.code)}</span>
          </Row>
        ) : null}
        {c.stage ? (
          <Row k={T.dev.stage}>
            {T.stages[c.stage] ?? c.stage}
            {c.at ? <span className="muted"> · {whenText(start, c.at.from)}</span> : null}
          </Row>
        ) : null}
        <Row k={T.dev.clsTitle}>
          <span className={c.cls === 'minor' ? '' : 'warn'} title={T.dev.clsHint[c.cls]} data-test="dev-cls" data-cls={c.cls}>
            {clsText(c.cls)}
          </span>
          <span className="muted"> · {c.clsBy ? T.dev.clsMine : T.dev.clsRule}</span>
        </Row>
        {c.status === 'open' ? (
          <Row k={T.dev.due}>
            <span className={late ? 'bad' : ''} data-test="dev-due">
              {late ? T.dev.overdue(due) : T.dev.dueText(due)}
            </span>
          </Row>
        ) : null}
        <Row k={T.dev.cause}>
          <span data-test="dev-cause">{causeText(c.cause)}</span>
        </Row>
      </dl>
      {mine && c.status !== 'closed' ? (
        <div className="cbtns" data-test="dev-cls-set">
          <span className="muted">{T.dev.clsSet}:</span>{' '}
          {(['critical', 'major', 'minor'] as const)
            .filter(x => x !== c.cls)
            .map(x => (
              <button key={x} type="button" title={T.dev.clsHint[x]} onClick={() => actions.classify(`D${c.dev}`, x)} data-test={`dev-cls-${x}`}>
                {clsText(x)}
              </button>
            ))}
        </div>
      ) : null}
      <div className="csec">{T.dev.what}</div>
      <ul className="why" data-test="dev-what">
        {whatRows(c, start).map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ul>
      {people.length + machines.length > 0 ? (
        <>
          <div className="csec">{T.dev.who}</div>
          <div data-test="dev-who">{[...machines, ...people].join(', ')}</div>
        </>
      ) : null}
      <div className="csec">{T.dev.means}</div>
      <div data-test="dev-means">{means}</div>
      <div className="csec" title={T.dev.linkedHint}>
        {T.dev.linked}
      </div>
      {c.linked.length === 0 ? (
        <div className="muted">{T.dev.noLinked}</div>
      ) : (
        <ul className="why" data-test="dev-linked">
          {c.linked.map((x, i) => (
            <li key={i} className={x.done && x.out > 0 ? 'bad' : x.done ? '' : 'muted'}>
              {linkedText(x)}
            </li>
          ))}
        </ul>
      )}
      <div className="csec">{T.dev.signs}</div>
      {c.signs.length === 0 ? (
        <div className="muted" data-test="dev-signs">
          {T.dev.noSigns}
        </div>
      ) : (
        <ul className="why" data-test="dev-signs">
          {c.signs.map(x => (
            <li key={x}>{causeText(x)}</li>
          ))}
        </ul>
      )}
      <div className="csec" id={embedded ? 'history-assess' : undefined} tabIndex={embedded ? -1 : undefined}>{T.dev.assess}</div>
      {c.assess ? (
        <div data-test="dev-assess">{c.assess.done === undefined ? T.dev.assessing(c.assess.verdict, who(c.assess.colleague)) : T.dev.assessed(c.assess.verdict, who(c.assess.colleague), whenText(start, c.assess.done))}</div>
      ) : c.status === 'open' ? (
        <div className="cbtns" data-test="dev-buttons">
          {mine && !c.inv ? (
            <div data-test="dev-cause-pick">
              <span className="muted">{T.dev.causePick}:</span>{' '}
              {[...c.signs, 'none'].map(x => (
                <label key={x} className="pick">
                  <input type="radio" name={`${embedded ? 'history-' : ''}cause-${c.dev}`} checked={cause === x} onChange={() => setPick(x)} data-test={`dev-cause-${x}`} /> {causeText(x)}
                </label>
              ))}
            </div>
          ) : null}
          <button type="button" disabled={!mine || noneNo !== undefined} title={noneNo ?? T.dev.noneWhat} onClick={() => actions.assess(`D${c.dev}`, 'none', c.inv ? undefined : cause)} data-test="dev-none">
            {T.dev.none}
          </button>
          <button type="button" disabled={!mine || c.block !== undefined} title={c.block ? why(c.block) : T.dev.rejectWhat} onClick={() => actions.assess(`D${c.dev}`, 'reject', c.inv ? undefined : cause)} data-test="dev-reject">
            {T.dev.reject}
          </button>
          {c.inv ? (
            <button type="button" onClick={() => { if (embedded) actions.closeDossier(); actions.openInv(c.inv!); }} data-test="dev-inv">
              {T.dev.board}
            </button>
          ) : null}
          <div className="muted">{noneNo ?? T.dev.work}</div>
          {!mine ? <div className="warn">{T.levers.seat(T.seats.names.quality)}</div> : null}
        </div>
      ) : null}
      <CapaBlock embedded={embedded} c={c} start={start} hud={hud} actions={actions} />
      <WhoList rows={c.who} start={start} actions={actions} />
    </>
  );
}

/**
 * CAPA отклонения (Б5е): назначенные — действие, вещь, исполнитель, кто назначил, срок, выполнена или чего ждёт, проверка
 * эффективности; «Выполнить» — у CAPA отдела, чей пост у игрока. Действия каталога — с вещью, исполнителем и ценой,
 * «Назначить CAPA» — посту «Качество».
 */
function CapaBlock({ c, start, hud, actions, embedded }: { embedded?: boolean; c: DevCard; start: Ymd; hud: Hud; actions: Actions }) {
  const mine = holds(hud, 'quality');
  const day = (t: number) => dayText(momentOf(start, t).day);
  const by = (x: string) => T.dev.capaBy[x] ?? headText(x as Parameters<typeof headText>[0]);
  const why = (r: string) => T.notices.why[r] ?? r;
  return (
    <>
      <div className="csec" id={embedded ? 'history-capa' : 'card-capa'} tabIndex={-1}>{T.dev.capa}</div>
      {c.capas.length === 0 ? <div className="muted">{T.dev.capaNone}</div> : null}
      <ul className="why" data-test="dev-capas">
        {c.capas.map(x => {
          const run = x.done === undefined && holds(hud, HEAD_SEAT[x.head]);
          const thing = thingText(x);
          return (
            <li key={x.n} data-test="dev-capa" data-capa={x.n} data-action={x.action} data-done={x.done !== undefined ? '1' : '0'}>
              <div>{T.dev.capaRow(x.n, capaName(x.action), headText(x.head), by(x.by), whenText(start, x.t))}</div>
              {thing ? <div className="muted">{thing}</div> : null}
              {x.done !== undefined ? (
                <div>
                  {T.dev.capaDone(whenText(start, x.done), by(x.doneBy ?? x.head))}
                  {x.check ? (
                    <span className={x.check.ok ? '' : 'bad'} data-test="dev-capa-check" data-ok={x.check.ok ? '1' : '0'}>
                      {' · '}
                      {x.check.ok ? T.dev.capaOk(day(x.check.t)) : T.dev.capaNo(day(x.check.t), x.check.dev !== undefined ? T.dev.no(x.check.dev) : '')}
                    </span>
                  ) : x.checkAt !== undefined ? (
                    <span className="muted">
                      {' · '}
                      {T.dev.capaCheckAt(day(x.checkAt))}
                    </span>
                  ) : null}
                </div>
              ) : (
                <div className={x.why ? 'warn' : 'muted'}>
                  {x.why ? T.dev.capaWait(why(x.why)) : T.dev.capaWaiting}
                  {' · '}
                  <span className={hud.t > x.due ? 'bad' : ''}>{T.dev.capaDue(day(x.due))}</span>
                  {run ? (
                    <>
                      {' '}
                      <button type="button" title={T.dev.capaRunHint(headText(x.head))} onClick={() => actions.capaRun(`G${x.n}`)} data-test="dev-capa-run">
                        {T.dev.capaRun}
                      </button>
                    </>
                  ) : null}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {c.status !== 'closed' || c.options.length > 0 ? (
        c.options.length === 0 ? (
          <div className="muted" data-test="dev-capa-none">
            {T.dev.capaNoOption}
          </div>
        ) : (
          <ul className="why" data-test="dev-capa-options">
            {c.options.map(o => {
              const thing = thingText(o);
              return (
                <li key={o.action} data-test="dev-capa-option" data-action={o.action}>
                  <span>{capaName(o.action)}</span>
                  {thing ? <span className="muted"> · {thing}</span> : null}
                  <span className="muted">
                    {' · '}
                    {headText(o.head)} · {priceText(o)}
                  </span>{' '}
                  <button type="button" disabled={!mine || !!o.open} title={o.open ? T.dev.capaOpen : !mine ? T.levers.seat(T.seats.names.quality) : capaName(o.action)} onClick={() => actions.capa(`D${c.dev}`, o.action)} data-test="dev-capa-assign">
                    {T.dev.capaAssign}
                  </button>
                </li>
              );
            })}
          </ul>
        )
      ) : null}
    </>
  );
}

/** Решение по серии на выпуске: условия выпуска галочками и три кнопки; «Выпустить» говорит, чего не хватает. */
export function ReleaseBlock({ r, hud, actions }: { r: ReleaseView; hud: Hud; actions: Actions }) {
  const mine = holds(hud, 'quality');
  const no = r.open.length > 0 ? T.notices.why.devOpen : r.reject.length > 0 ? T.notices.why.devReject : undefined;
  const mark = (ok: boolean) => (ok ? '✓' : '✗');
  const devLink = (ns: readonly number[]) =>
    ns.map((n, i) => (
      <span key={n}>
        {i > 0 ? ', ' : ''}
        <span className="go" role="link" tabIndex={0} onClick={() => actions.select({ kind: 'dev', n })} onKeyDown={e => e.key === 'Enter' && actions.select({ kind: 'dev', n })} data-test="release-dev">
          {T.dev.no(n)}
        </span>
      </span>
    ));
  return (
    <div className="release" data-test="card-release">
      <div className="csec">{T.release.title}</div>
      {r.held ? <div className="warn">{T.release.held}</div> : null}
      <ul className="checks">
        <li className={r.tests ? '' : 'bad'}>
          {mark(r.tests)} {r.tests ? T.release.tests : T.release.testsNo}
        </li>
        <li className={r.review === 'done' ? '' : 'muted'}>
          {r.review === 'done' ? '✓' : '…'} {T.release.review[r.review]}
        </li>
        <li className={r.open.length + r.reject.length > 0 ? 'bad' : ''} data-test="release-devs">
          {mark(r.open.length + r.reject.length === 0)}{' '}
          {r.open.length > 0 ? (
            <>
              {T.release.devsOpen('')}
              {devLink(r.open)}
            </>
          ) : r.reject.length > 0 ? (
            T.release.devsReject(devList(r.reject))
          ) : (
            T.release.devsOk
          )}
        </li>
        <li className={r.recon !== undefined ? 'bad' : ''}>
          {mark(r.recon === undefined)} {r.recon !== undefined ? T.release.reconDev(T.dev.no(r.recon)) : T.release.reconOk}
        </li>
      </ul>
      {T.release.qp[r.qp] ? <div className="muted">{T.release.qp[r.qp]}</div> : null}
      <div className="cbtns">
        <button type="button" disabled={!mine || no !== undefined} title={no ?? T.release.releaseWhat} onClick={() => actions.release(r.batch, 'release')} data-test="release-release">
          {T.release.release}
        </button>
        <button type="button" disabled={!mine} title={T.release.rejectWhat} onClick={() => actions.release(r.batch, 'reject')} data-test="release-reject">
          {T.release.reject}
        </button>
        <button type="button" disabled={!mine} title={T.release.holdWhat} onClick={() => actions.release(r.batch, 'hold')} data-test="release-hold">
          {T.release.hold}
        </button>
      </div>
      {no ? <div className="muted">{no}</div> : null}
      {r.review !== 'done' ? <div className="muted">{T.release.later}</div> : null}
      {!mine ? <div className="warn">{T.levers.seat(T.seats.names.quality)}</div> : null}
    </div>
  );
}

/**
 * Режимы стадии: во время стадии — цель и диапазон по карте и уставка, с которой она началась; после — уставка и факт
 * из досье, вне диапазона — с отклонением (Б1г, Б1ж).
 */
export function RegimesBlock({ g, start, actions }: { g: Regimes; start: Ymd; actions: Actions }) {
  const stage = T.stages[g.stage] ?? g.stage;
  return (
    <>
      <div className="csec">{T.regimes.title}</div>
      <div className="muted">{g.now ? T.regimes.now(stage, g.batch) : T.regimes.fact(stage, g.batch, whenText(start, g.end ?? 0))}</div>
      <ul className="why" data-test="card-regimes">
        {g.list.map(p => (
          <li key={p.id} className={p.dev !== undefined ? 'bad' : ''}>
            {p.value === undefined ? T.regimes.target(paramName(p.id), paramText(p.unit, p.target), rangeText(p)) : T.regimes.value(paramName(p.id), paramText(p.unit, p.value), paramText(p.unit, p.target), rangeText(p))}
            {' · '}
            {T.regimes.sp(paramText(p.unit, p.sp))}
            {!g.now && p.value === undefined ? ` · ${T.regimes.noFact}` : null}
            {p.dev !== undefined ? (
              <>
                {' · '}
                <span className="go" role="link" tabIndex={0} onClick={() => actions.select({ kind: 'dev', n: p.dev! })} onKeyDown={e => e.key === 'Enter' && actions.select({ kind: 'dev', n: p.dev! })} data-test="regime-dev">
                  {T.dev.no(p.dev)}
                </span>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}

/** «−» и «+» уставки шагом в пределах диапазона: у края — почему дальше нельзя; без поста — погашены. */
function Steps({ set, step, range, edge, mine, memo, label, apply, test }: { set: number; step: number; range: [number, number]; edge: string; mine: boolean; memo?: string; label: (v: number) => string; apply: (v: number) => void; test: string }) {
  const less = set - step;
  const more = set + step;
  return (
    <>
      {' '}
      <button type="button" disabled={!mine || less < range[0]} title={less < range[0] ? edge : T.regimes.stepTo(label(less))} onClick={() => apply(less)} data-test={`${test}-less`} data-memo={memo}>
        {T.regimes.less}
      </button>{' '}
      <button type="button" disabled={!mine || more > range[1]} title={more > range[1] ? edge : T.regimes.stepTo(label(more))} onClick={() => apply(more)} data-test={`${test}-more`} data-memo={memo}>
        {T.regimes.more}
      </button>
    </>
  );
}

/**
 * Уставки на следующую стадию (Б1ж): у каждой карты, чьи стадии с режимами идут здесь, — режимы с уставкой и «−» и «+»
 * с шагом режима на посту технолога; без поста — записка главному технологу (Б5д).
 */
export function KnobsBlock({ list, hud, actions }: { list: Knobs[]; hud: Hud; actions: Actions }) {
  // чужой пост (Б5д): уставка — запиской главному технологу
  const act = actOf(hud, 'quality', { kind: 'setpoint', sku: '', value: 0 });
  const mine = actOn(act);
  const set = (c: Extract<Command, { kind: 'setpoint' }>) => (act.mine ? actions.setpoint(c) : actions.memo([c]));
  return (
    <>
      <div className="csec">{T.regimes.knobs}</div>
      {list.map(k => (
        <div key={`${k.recipe}/${k.stage}`} data-test="card-knobs" data-recipe={k.recipe} data-stage={k.stage}>
          <div className="muted">{`${named(db?.recipes[k.recipe]?.name, k.recipe)} · ${T.stages[k.stage] ?? k.stage}`}</div>
          <ul className="why">
            {k.list.map(x => (
              <li key={x.id} data-test={`knob-${x.id}`}>
                {T.regimes.knob(paramName(x.id), paramText(x.unit, x.set))}
                {' · '}
                {x.set === x.target ? T.regimes.atTarget : T.regimes.offTarget(paramText(x.unit, x.target))}
                <Steps set={x.set} step={x.step} range={x.range} edge={T.regimes.edge} mine={mine} memo={act.memo} label={v => paramText(x.unit, v)} apply={value => set({ kind: 'setpoint', recipe: k.recipe, stage: k.stage, param: x.id, value })} test={`knob-${x.id}`} />
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="muted">{T.regimes.knobsWhy}</div>
      {!act.mine ? <div className="warn">{act.memo ? act.title : T.levers.seat(T.seats.names.quality)}</div> : null}
    </>
  );
}

/**
 * Скорость блистерной машины в её карточке (Б1ж): паспорт, с какой идёт задание на линии; у каждой позиции — уставка,
 * цель и диапазон инструкции и «−» и «+» с шагом на посту технолога.
 */
export function SpeedBlock({ v, hud, actions }: { v: SpeedView; hud: Hud; actions: Actions }) {
  // чужой пост (Б5д): скорость — запиской главному технологу
  const act = actOf(hud, 'quality', { kind: 'setpoint', sku: '', value: 0 });
  const mine = actOn(act);
  const per = (n: number) => T.ref.perMin(num(n), T.ref.items.blister ?? '');
  return (
    <>
      <div className="csec">{T.speed.title}</div>
      <div className="muted">{T.speed.rated(per(v.rated))}</div>
      {v.job ? <div className="muted">{T.speed.job(named(db?.skus[v.job.sku]?.name, v.job.sku), per(v.job.v))}</div> : null}
      <ul className="why" data-test="card-speed">
        {v.list.map(x => (
          <li key={x.sku} data-test="speed-sku" data-sku={x.sku}>
            {T.speed.set(named(db?.skus[x.sku]?.name, x.sku), per(x.set), x.set === x.target ? T.regimes.atTarget : T.regimes.offTarget(per(x.target)), `${num(x.range[0])}–${per(x.range[1])}`)}
            <Steps set={x.set} step={x.step} range={x.range} edge={T.speed.edge} mine={mine} memo={act.memo} label={per} apply={value => (act.mine ? actions.setpoint({ sku: x.sku, value }) : actions.memo([{ kind: 'setpoint', sku: x.sku, value }]))} test="speed" />
          </li>
        ))}
      </ul>
      <div className="muted">{T.speed.why}</div>
      {!act.mine ? <div className="warn">{act.memo ? act.title : T.levers.seat(T.seats.names.quality)}</div> : null}
    </>
  );
}

