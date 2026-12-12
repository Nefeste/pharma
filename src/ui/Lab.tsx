// Панель лаборатории (docs/specs/2026-10-panels.md, 3г): очередь — партии на пути через лабораторию, их испытания и чего
// они ждут, «Поднять пробу» — команда игрока; контрольная карта X–Rm средней массы таблеток по МОК — точки, границы,
// признаки особых причин, допуск пунктиром. Виды собирает поток расчёта (src/sim/lab.ts); здесь — слова и рисунок.
import { useLayoutEffect, useRef, useState } from 'react';
import { SymbolIcon } from './Symbol';
import type { Ymd } from '../engine/core/calendar';
import { named, num, T, whenText } from '../i18n';
import type { ChartView, LabLotRow, Limits, Signal, TaskNow } from '../sim/lab';
import { assetClass } from './assets';
import { db, docText } from './db';
import { type Act, actLabel, actOf, actOn } from './memo';
import type { Actions, Hud } from './store';

function nowText(n: TaskNow | undefined, start: Ymd): string {
  if (!n) return '';
  const task = T.tasks[n.task] ?? n.task;
  if (n.busy) return T.why.taskBusy(task);
  return n.wait ? T.why.taskWait(task, causeText(n), whenText(start, n.since)) : T.why.taskOpen(task);
}

/** Чего ждёт задача словами; ждёт прибор — называет его и почему он не годен (Б3в). */
export function causeText(n: TaskNow): string {
  if (n.wait !== 'asset' || !n.unfit) return n.wait ? T.wait[n.wait] : '';
  const u = n.unfit;
  const why = u.work === 'visit' ? T.assets.unfit.visit : u.work === 'qual' ? T.assets.unfit.qual : u.verify ? T.assets.unfit.verify : T.assets.unfit.calInst;
  return `${why} — ${T.assets.named(assetClass(u), T.assets.inv(u.inv))}`;
}

/** Доли 1/10 000 номинала — процентами с двумя знаками. */
const pct = (v: number) => `${num(v / 100, 2)} %`;

function lotName(r: LabLotRow) {
  return r.batch ? T.lab.batch(r.batch) : T.lotCode(...r.code);
}

function Queue({ rows, hud, actions, act }: { rows: LabLotRow[]; hud: Hud; actions: Actions; act: Act }) {
  const target = hud.lab.target;
  const [expanded, setExpanded] = useState(target?.lot);
  const queue = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!target) return;
    setExpanded(target.lot);
    const row = queue.current?.querySelector<HTMLElement>('[data-addressed=true] .sample-head, [data-test=lab-departed]');
    row?.scrollIntoView({ block: 'nearest' });
    row?.focus({ preventScroll: true });
  }, [target]);
  const [before, setBefore] = useState<{ at: number; lot: string; rows: LabLotRow[] }>();
  const { start } = hud;
  const paused = !hud.ff && hud.speed === 0;
  const raised = before && paused && before.at === hud.t && rows.find(r => r.lot === before.lot && r.rush);
  const change = useRef<HTMLDivElement>(null);
  const visible = !!raised;
  useLayoutEffect(() => {
    if (visible) {
      change.current?.scrollIntoView({ block: 'nearest' });
      change.current?.focus({ preventScroll: true });
    }
  }, [visible, before]);
  const moves: string[] = [];
  if (raised && before) {
    const ranks = new Map(before.rows.map(r => [r.lot, r.rank]));
    for (const r of rows) {
      const from = ranks.get(r.lot);
      if (!from || !r.rank || from === r.rank) continue;
      const line = T.lab.moved(lotName(r), from, r.rank);
      if (r.lot === raised.lot) moves.unshift(line);
      else if (r.rank > from) moves.push(T.lab.later + ' · ' + line);
    }
  }
  if (!rows.length && !target) return <div className="muted empty">{T.lab.empty}</div>;
  return (
    <div className="samples" data-test="lab-queue" ref={queue}>
      {target && !rows.some(r => r.lot === target.lot) &&
        <div className="memo-info" tabIndex={-1} data-test="lab-departed">{T.lab.departed(T.lotCode(...target.code))}</div>}
      <div className="queue-head"><b>{T.lab.queueOrder}</b><span>{T.lab.impact}</span></div>
      {!act.mine && <div className="memo-info">{act.title}</div>}
      {raised && <div ref={change} tabIndex={-1} className="movement" role="status" data-test="lab-moved">
        {moves.length ? moves.map(line => <div key={line}>{line}</div>) : T.lab.same}
      </div>}
      {rows.slice().sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity)).map(r => {
        const open = expanded === r.lot;
        const task = r.pending ?? r.now ?? r.tests.find(t => t.now)?.now;
        const code = T.lotCode(...r.code);
        return (
          <section className={open ? 'sample expanded' : 'sample'} key={r.lot} data-test="lab-row" data-lot={r.lot} data-addressed={target?.lot === r.lot} data-rank={r.rank}>
            <button type="button" className="sample-head" data-test="lab-sample" aria-expanded={open}
              onClick={() => setExpanded(open ? undefined : r.lot)}>
              <span className="rank" title={r.rank ? T.lab.queueOrder : T.lab.outside}>{r.rank ?? '—'}</span>
              <span className="sample-id">
                <b>{lotName(r)}</b>{r.sample && <span>{T.lab.sample(r.sample)}</span>}
              </span>
              <span>{r.stage === 'tests' ? T.lab.stageTests(r.done, r.all) : T.lab.stage[r.stage]}</span>
              <SymbolIcon name="down" />
            </button>
            <div className="sample-body">
              <div>{named(db?.materials[r.material]?.name, r.material)}</div>
              {task && <div className={task.wait ? 'waiting' : 'muted'}>{nowText(task, start)}</div>}
              {open && <div className="sample-tests">
                <div className="muted">{T.lab.cols.lot} {code}
                  {r.spec && <span data-test="lab-spec"> · {T.lab.bySpec(docText('specs', r.spec))}</span>}
                </div>
                {r.now && r.pending && r.now.busy && <div>{nowText(r.now, start)}</div>}
                {r.tests.map((q, i) => (
                  <div className="sample-test" key={i}>
                    <div><b>{named(db?.tests[q.method]?.name, q.method)}</b>
                      {q.inv && <span> · {T.lab.invTest}</span>}
                      {q.inst && <span className="muted"> · {named(db?.instruments[q.inst]?.name, q.inst)}</span>}
                    </div>
                    <div className={q.pass === false ? 'bad' : q.result !== undefined ? 'verified' : 'muted'}>
                      {q.result !== undefined ? T.lab.result(q.pass !== false) : T.lab.state[q.state]}
                    </div>
                    {q.now && <div className="muted">{nowText(q.now, start)}</div>}
                  </div>
                ))}
              </div>}
              <div className="sample-actions">
                {r.unit !== undefined && <button type="button" data-test="lab-locate" onClick={e => actions.follow({ kind: 'unit', n: r.unit! }, e.currentTarget)}>
                  <SymbolIcon name="pin" />{T.lab.locate}
                </button>}
                {open && !r.rush && <button type="button" className="link" onClick={e => {
                  e.currentTarget.closest('section')?.querySelector<HTMLButtonElement>('.sample-head')?.focus();
                  setExpanded(undefined);
                }}>{T.lab.keep}</button>}
                <button type="button" className={r.rush ? 'is-rushed' : 'raise'} disabled={r.rush || !actOn(act)}
                  onClick={() => {
                    if (!act.mine) return actions.memo([{ kind: 'rush', lot: r.lot }]);
                    setBefore(paused ? { at: hud.t, lot: r.lot, rows } : undefined);
                    actions.rush(r.lot);
                  }} title={act.mine ? T.lab.rushHint : act.title} data-test="lab-rush" data-memo={act.memo}>
                  <SymbolIcon name="up" />{r.rush ? T.lab.rushed : actLabel(act, T.lab.rush)}
                </button>
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
}

const MASS = 'test.ipc.mass';
const DISS = 'test.dissolution';
const W = 720;
const HX = 210;
const HM = 90;
const PAD = { l: 64, r: 12, t: 10, b: 18 };

/** Карта X–Rm: значения сверху, скользящие размахи снизу; линии — центральная, границы, допуск. */
function Chart({ v, start }: { v: ChartView; start: Ymd }) {
  const pts = v.points;
  if (pts.length === 0) return <div className="muted empty">{v.test === MASS ? T.lab.noPoints : T.lab.noBulk}</div>;
  const l: Limits | undefined = v.limits;
  const ys = [...pts.map(p => p.v), ...(l ? [l.ucl, l.lcl] : []), ...(v.spec?.min !== undefined ? [v.spec.min] : []), ...(v.spec?.max !== undefined ? [v.spec.max] : [])];
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const span = hi - lo || 1;
  const x = (i: number) => PAD.l + (pts.length === 1 ? 0 : (i * (W - PAD.l - PAD.r)) / (pts.length - 1));
  const y = (val: number) => PAD.t + ((hi + span * 0.05 - val) * (HX - PAD.t - PAD.b)) / (span * 1.1);
  const mrs = pts.map((p, i) => (i > 0 ? Math.abs(p.v - pts[i - 1].v) : undefined));
  const mrHi = Math.max(1, ...mrs.filter((m): m is number => m !== undefined), ...(l ? [l.mrUcl] : []));
  const ym = (val: number) => HX + PAD.t + ((mrHi * 1.1 - val) * (HM - PAD.t - PAD.b)) / (mrHi * 1.1);
  const line = (val: number, cls: string, label: string, f: (n: number) => number) => (
    <g className={cls}>
      <line x1={PAD.l} x2={W - PAD.r} y1={f(val)} y2={f(val)} />
      <text x={PAD.l - 4} y={f(val) + 3} textAnchor="end">
        {label}
      </text>
    </g>
  );
  const flagged = pts.map((p, i) => ({ p, i })).filter(({ p }) => p.signals.length > 0);
  return (
    <>
      <div className="chartsum">
        {l ? T.lab.limits(pct(l.mean), pct(l.lcl), pct(l.ucl), pts.length) : T.lab.fewPoints}
        {l && v.preliminary ? <span className="muted"> · {T.lab.preliminary}</span> : null}
      </div>
      <svg className="chart" viewBox={`0 0 ${W} ${HX + HM}`} width="100%" role="img" aria-label={T.lab.chartTitle} data-test="lab-chart">
        {v.spec?.min !== undefined ? line(v.spec.min, 'spec', T.lab.spec, y) : null}
        {v.spec?.max !== undefined ? line(v.spec.max, 'spec', T.lab.spec, y) : null}
        {l ? (
          <>
            {line(l.ucl, 'lim', pct(l.ucl), y)}
            {line(l.mean, 'cl', pct(l.mean), y)}
            {line(l.lcl, 'lim', pct(l.lcl), y)}
            {line(l.mrUcl, 'lim', num(l.mrUcl / 100, 2), ym)}
            {line(l.mr, 'cl', num(l.mr / 100, 2), ym)}
          </>
        ) : null}
        <polyline className="trace" points={pts.map((p, i) => `${x(i)},${y(p.v)}`).join(' ')} />
        <polyline className="trace" points={mrs.map((m, i) => (m === undefined ? '' : `${x(i)},${ym(m)}`)).filter(Boolean).join(' ')} />
        {pts.map((p, i) => {
          const bad = p.signals.some(s => s !== 'mr');
          const tip = `${T.card.batch} ${p.batch} · ${whenText(start, p.t)} · ${pct(p.v)}`;
          return bad ? (
            <rect key={i} className="pt bad" x={x(i) - 4} y={y(p.v) - 4} width={8} height={8} transform={`rotate(45 ${x(i)} ${y(p.v)})`}>
              <title>{tip}</title>
            </rect>
          ) : (
            <circle key={i} className="pt" cx={x(i)} cy={y(p.v)} r={3}>
              <title>{tip}</title>
            </circle>
          );
        })}
        {mrs.map((m, i) =>
          m === undefined ? null : (
            <circle key={`m${i}`} className={pts[i].signals.includes('mr') ? 'pt bad' : 'pt'} cx={x(i)} cy={ym(m)} r={2.5} />
          ),
        )}
        <text className="axis" x={PAD.l} y={HX - 2}>
          {v.test === MASS ? T.lab.xAxis : T.lab.xAxisDiss}
        </text>
        <text className="axis" x={PAD.l} y={HX + HM - 2}>
          {T.lab.mrAxis}
        </text>
      </svg>
      {flagged.length > 0 ? (
        <ul className="mlist" data-test="lab-signals">
          {flagged.slice(-8).map(({ p, i }) => (
            <li key={i} className="bad">
              {T.lab.point(i + 1, p.batch, whenText(start, p.t))}: {p.signals.map((s: Signal) => T.lab.signal[s]).join(', ')}
            </li>
          ))}
        </ul>
      ) : (
        <div className="muted">{T.lab.noSignals}</div>
      )}
    </>
  );
}

export function Lab({ hud, actions }: { hud: Hud; actions: Actions }) {
  const { tab, view, chart } = hud.lab;
  const close = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { if (!hud.lab.target) close.current?.focus({ preventScroll: true }); }, [hud.lab.target]);
  return (
    <div className={tab === 'queue' ? 'stock panel labp lab-queue' : 'stock panel labp'} id="lab" role="dialog" aria-labelledby="lab-title" data-test="lab">
      <div className="phead">
        <SymbolIcon name="lab" /><b id="lab-title">{T.lab.title}</b>
        <span className="muted">{tab === 'queue' ? T.lab.question : T.lab.chartQuestion}</span>
        <button type="button" className="close" ref={close} onClick={() => actions.toggleLab()} title={T.card.closeHint}>
          ✕
        </button>
      </div>
      <div className="filters">
        <button type="button" className={tab === 'queue' ? 'on' : ''} onClick={() => actions.setLabTab('queue')} data-test="lab-tab-queue">
          {T.lab.queue}
        </button>
        <button type="button" className={tab === 'chart' ? 'on' : ''} onClick={() => actions.setLabTab('chart')} data-test="lab-tab-chart">
          {T.lab.chartTitle}
        </button>
      </div>
      {tab === 'queue' ? (
        view ? (
          <>
            <Queue rows={view.rows} hud={hud} actions={actions} act={actOf(hud, 'quality', { kind: 'rush', lot: '' })} />
            <details className="lab-tools">
              <summary>{T.lab.instruments} · {view.instruments.length}</summary>
              {view.instruments.map((i, k) => <div key={k}>{named(db?.instruments[i.type]?.name, i.type)} — {i.method ? T.lab.busyWith(named(db?.tests[i.method]?.name, i.method)) : T.lab.free}</div>)}
            </details>
          </>
        ) : (
          <div className="muted">{T.app.loading}</div>
        )
      ) : chart ? (
        <>
          <div className="filters" data-test="lab-chart-of">
            <button type="button" className={chart.test === MASS ? 'on' : ''} onClick={() => actions.setLabChart(MASS)} data-test="lab-chart-mass">
              {T.lab.chartMass}
            </button>
            <button type="button" className={chart.test === DISS ? 'on' : ''} onClick={() => actions.setLabChart(DISS)} data-test="lab-chart-diss">
              {T.lab.chartDiss}
            </button>
            {chart.test === DISS
              ? (chart.products ?? []).map(p => (
                  <button type="button" key={p} className={chart.product === p ? 'on' : ''} onClick={() => actions.setLabChart(DISS, p)} data-test={`lab-chart-${p}`}>
                    {named(db?.products[p]?.name, p)}
                  </button>
                ))
              : null}
          </div>
          <Chart v={chart} start={hud.start} />
        </>
      ) : (
        <div className="muted">{T.app.loading}</div>
      )}
    </div>
  );
}
