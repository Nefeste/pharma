// «Сейчас» (этап Б, Б1б; docs/specs/2026-10-vertical-slice.md): панель справа — что идёт на заводе одним списком, по
// разделам: что, где, кто, сколько прошло и сколько по норме. Щелчок по строке — камера к месту работы и её карточка;
// «Смотреть» — туда же и ×1, пока работа не кончится. Вид собирает поток расчёта (src/sim/now.ts), сколько прошло —
// окно по своим часам.
import { useLayoutEffect, useRef, useState } from 'react';
import { ShiftDesk } from './ShiftDesk';
import { SymbolIcon } from './Symbol';
import { momentOf, type Ymd } from '../engine/core/calendar';
import { clock, durText, named, num, T, whenText } from '../i18n';
import { NOW_DEPTS, type NowDept, type NowRow } from '../sim/now';
import { assetClass, workName } from './assets';
import { db } from './db';
import { TaskIcon } from './icons';
import type { Actions, Hud } from './store';
import { paramText } from './units';

const machineName = (id?: string) => (id ? named(db?.equipment[id]?.name ?? db?.machines[id]?.name, id) : '');
const partName = (machine?: string, part?: string) => {
  const rec = machine ? (db?.equipment[machine] ?? db?.machines[machine]) : undefined;
  return named(rec?.parts.find(p => p.id === part)?.name, part ?? '');
};

/** Что за работа: «Отвешивание · серия PA003», «Растворение · прибор работает · П-2709-0017». */
export function rowTitle(r: NowRow): string {
  const batch = r.batch ? T.now.batch(r.batch) : '';
  const lot = r.lot ? T.lotCode(...r.lot) : '';
  switch (r.kind) {
    case 'stage':
      return [T.stages[r.stage ?? ''] ?? r.stage, batch].filter(Boolean).join(' · ');
    case 'carry':
      // вакуумная перегрузка (Б7г, шаг 2): «Вакуумная перегрузка · пуск · серия …», идёт сама — «работает»
      return r.machine ? [named(db?.equipment[r.machine]?.name, r.machine), r.phase === 'run' ? T.now.transferRun : T.now.transferStart, batch].filter(Boolean).join(' · ') : [T.tasks.carry, batch].filter(Boolean).join(' · ');
    case 'clean':
      return T.now.clean(!!r.major);
    case 'pack':
      return [T.now.pack, batch, r.sku ? named(db?.skus[r.sku]?.name, r.sku) : ''].filter(Boolean).join(' · ');
    case 'test':
      return [named(db?.tests[r.method ?? '']?.name, r.method), T.now.phase[r.phase ?? ''] ?? '', lot].filter(Boolean).join(' · ');
    case 'repair':
      return T.now.repair(!!r.planned, partName(r.machine, r.part), machineName(r.machine));
    case 'truck':
      return r.waste ? T.now.truckWaste : r.customer ? T.now.truckOut(named(db?.customers[r.customer]?.name, r.customer)) : T.now.truckIn(named(db?.suppliers[r.supplier ?? '']?.name, r.supplier));
    case 'visit':
    case 'accept': {
      // работа подрядчика и её приёмка (Б3в): «Калибровка весов · Весы с ламинарным боксом, инв. № 00000108»
      const a = r.family && r.machine ? { family: r.family, type: r.machine } : undefined;
      const what = a && r.inv !== undefined ? T.now.visit(r.work ? workName(a, r.work) : T.tasks.accept, assetClass(a), T.assets.inv(r.inv)) : '';
      return r.kind === 'accept' ? [T.tasks.accept, what].filter(Boolean).join(' · ') : what;
    }
    case 'audit':
    case 'vendorReview': {
      // оценка поставщика (Б3г): «Аудит изготовителя · Изготовитель лоратадина, Китай»; рассмотрение — отчёта или
      // документов
      const mk = r.maker ? db?.makers[r.maker] : undefined;
      const who = mk ? T.now.maker(named(mk.name, r.maker), named(mk.country)) : (r.maker ?? '');
      return r.kind === 'audit' ? [T.now.audit, who].join(' · ') : [T.tasks.vendorReview, r.how ? T.now.how[r.how] : '', who].filter(Boolean).join(' · ');
    }
    case 'pick':
    case 'transfer':
    case 'return':
      // работы комплекта (Б1д): что везут или выносят — материал и партия, и чья серия
      return [T.tasks[r.kind] ?? r.kind, r.material ? `${named(db?.materials[r.material]?.name, r.material)}, ${lot}` : lot, batch].filter(Boolean).join(' · ');
    default:
      return [T.tasks[r.kind] ?? r.kind, batch || lot, r.line ? T.now.line(r.line) : ''].filter(Boolean).join(' · ');
  }
}

/**
 * Где и кто: «Отвешивание · Аппаратчик × 2»; у прибора, который работает сам, — прибор; заместитель ушедшего в отпуск
 * (Б4г) — «за» и роль ушедшего.
 */
function rowWho(r: NowRow): string {
  const roles = new Map<string, number>();
  for (const p of r.people) {
    const k = p.for ? `${p.role}|${p.for}` : p.role;
    roles.set(k, (roles.get(k) ?? 0) + 1);
  }
  const who = [...roles]
    .map(([k, n]) => {
      const [role, by] = k.split('|');
      return `${named(db?.roles[role]?.name, role)} × ${n}${by ? ` ${T.now.for(named(db?.roles[by]?.name, by))}` : ''}`;
    })
    .join(', ');
  const where = r.room ? (T.roomTypes[r.room] ?? r.room) : r.inst ? named(db?.instruments[r.inst]?.name, r.inst) : '';
  const none = (r.kind === 'test' || r.kind === 'carry') && r.phase === 'run' ? '' : r.kind === 'visit' ? T.now.contractor : r.kind === 'audit' ? T.now.auditor : T.now.nobody;
  return [where, who || none].filter(Boolean).join(' · ');
}

/**
 * Сколько прошло и по норме — по часам окна; упаковка — пачки и скорость; люди ещё идут — «идут к месту работы»;
 * аудит — когда придёт отчёт.
 */
export function rowWhen(r: NowRow, t: number, start?: Ymd): string {
  // уставка скорости (Б1ж): у упаковки — блистерной задания, у таблетирования — ротора; норма — по ней
  if (r.kind === 'pack') return [T.now.packs(num(r.done ?? 0), num(r.target ?? 0)), T.now.rate(num(r.rate ?? 0), num(r.rated ?? 0)), r.speed !== undefined ? T.now.blister(num(r.speed)) : ''].filter(Boolean).join(' · ');
  if (t < r.from) return T.now.onWay;
  const gone = durText(t - r.from);
  if (r.kind === 'truck') return T.now.truckSince(gone);
  if (r.kind === 'audit' && r.until !== undefined && start) return T.now.auditUntil(gone, whenText(start, r.until));
  if (r.norm !== undefined) return r.speed !== undefined ? `${T.now.gone(gone, durText(r.norm))} · ${T.now.rotor(paramText('rpm', r.speed))}${r.normAt !== undefined ? ` · ${T.now.atTarget(durText(r.normAt))}` : ''}` : T.now.gone(gone, durText(r.norm));
  if (r.range) return T.now.goneRange(gone, durText(r.range[0]), durText(r.range[1]));
  return T.now.goneOnly(gone);
}

export function Now({ hud, actions }: { hud: Hud; actions: Actions }) {
  const v = hud.now.view;
  const w = T.now;
  const shift = hud.now.shift !== undefined;
  const [dept, setDept] = useState<NowDept>();
  const body = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLElement>(null);
  useLayoutEffect(() => { title.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => { if (body.current) body.current.scrollTop = 0; }, [dept, hud.now.shift, hud.now.watch]);
  const rows = v?.rows ?? [];
  const groups = NOW_DEPTS.map(id => ({ id, rows: rows.filter(r => r.dept === id) }));
  return (
    <div className={'stock panel nowp' + (shift ? ' shift-open' : '')} id="now" role="dialog" aria-labelledby="now-title" data-test="now">
      <div className="phead">
        <SymbolIcon name="now" /><b id="now-title" ref={title} tabIndex={-1}>{w.title}</b>
        <span className="muted">{shift ? T.shiftDesk.question : w.question}</span>
        <button type="button" className="close" onClick={actions.toggleNow} title={T.card.closeHint}>✕</button>
      </div>
      <div className="filters shift-filters">
        <button type="button" className={shift ? 'on' : ''} aria-pressed={shift} data-test="now-shift"
          onClick={() => actions.showShift(shift ? undefined : 0)}>{T.shiftDesk.tab}</button>
        {shift && <button type="button" onClick={() => actions.showShift()}>{T.shiftDesk.jobs} · {rows.length}</button>}
        {v && !shift && <>
        <button type="button" className={!dept ? 'on' : ''} data-dept="all" aria-pressed={!dept} onClick={() => setDept(undefined)}>
          {w.all} · {rows.length}
        </button>
        {groups.filter(g => g.rows.length || g.id === dept).map(g =>
          <button key={g.id} type="button" className={dept === g.id ? 'on' : ''} data-dept={g.id}
            aria-pressed={dept === g.id} onClick={() => setDept(g.id)}>{w.depts[g.id]} · {g.rows.length}</button>)}
        </>}
      </div>
      <div className="now-body" ref={body}>
        {shift ? (v?.shift ? <ShiftDesk v={v.shift} hud={hud} actions={actions}/> : <div>{T.app.loading}</div>) : <>
        {!v && <div className="muted">{T.app.loading}</div>}
        {v && !rows.length && <div className="muted empty">{w.empty}</div>}
        {!!rows.length && dept && !rows.some(r => r.dept === dept) && <div className="muted empty">{w.noWork}</div>}
        {groups.filter(g => g.rows.length && (!dept || g.id === dept)).map(g => (
          <section key={g.id} className="nsec">
            <div className="msec">{w.depts[g.id]}</div>
            <ul className="nlist">
              {g.rows.map(r => {
                const watching = hud.watch?.key === r.key;
                return (
                  <li key={r.key} data-test="now-row" data-key={r.key} data-kind={r.kind} className={watching ? 'on' : ''}>
                    <button type="button" className="nmain" onClick={e => r.thing && actions.follow(r.thing, e.currentTarget)}
                      disabled={!r.thing} title={r.thing ? w.viewCard : undefined}>
                      <span className="ntitle">
                        <TaskIcon kind={r.kind} />{rowTitle(r)}
                        {r.thing && <SymbolIcon name="pin" />}
                      </span>
                      <span className="muted small">
                        {rowWho(r)}
                        {r.crew && <span data-test="now-crew"> · {w.crew(named(db?.shifts[r.crew]?.name, r.crew))}</span>}
                        {r.over !== undefined && <span className="warn" data-test="now-over"> · {w.over(clock(momentOf(hud.start, r.over).sec))}</span>}
                      </span>
                    </button>
                    {r.kind === 'pack' && r.target !== undefined && r.target > 0 && r.done !== undefined &&
                      <progress className="goal-gauge" aria-label={w.output} value={Math.min(r.done, r.target)} max={r.target} />}
                    <div className="ntime">{rowWhen(r, hud.t, hud.start)}</div>
                    <div className="work-actions">
                      <button type="button" className={watching ? 'on' : ''} aria-pressed={watching}
                        onClick={() => watching ? actions.unwatch() : actions.watch(r.key)}
                        title={watching ? w.stopHint : w.watchHint} data-test="now-watch">
                        <SymbolIcon name="now" />{watching ? w.stop : w.watch}
                      </button>
                      {watching && <span className="muted small">{w.watchingNow} ×1</span>}
                      {r.bn !== undefined && <button type="button" onClick={() => actions.openDossier(r.bn!)}
                        title={T.dossier.hint} data-test="now-dossier">{T.dossier.button}</button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        </>}
      </div>
      {hud.morning.day !== undefined && !hud.morning.open &&
        <button type="button" className="back-meeting" data-test="now-morning" onClick={() => {
          actions.toggleNow();
          actions.openMorning();
        }}><SymbolIcon name="morning" />{w.back}</button>}
    </div>
  );
}
