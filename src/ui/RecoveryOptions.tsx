import { useState } from 'react';
import type { RecoveryMeasure, RecoveryPlan } from '../engine/types';
import { dayText, durText, named, pctText, priceText, T } from '../i18n';
import type { GanttView } from '../sim/plan';
import { db } from './db';
import { canSave, NAME_LIMIT, PLAN_LIMIT } from './recoveryPlans';
import { type Actions, hasDecisions, type Hud } from './store';

type View = Extract<NonNullable<GanttView['combined']>, { valid: true }>;
type Props = { x: View; plan: RecoveryPlan; actions: Actions };
const role = (id: string) => named(db?.roles[id]?.name, id);
const shift = (id: string) => named(db?.shifts[id]?.name, id);
const person = (p: View['people'][number]) => T.card.person(role(p.role), p.tab);
const part = (p: View['parts'][number]) => {
  const machine = db?.equipment[p.of] ?? db?.machines[p.of];
  return named(machine?.name, p.of) + ' · ' + named(machine?.parts.find(x => x.id === p.part)?.name, p.part) + ' · ' + p.machine;
};

export function ResourcePicker({ x, plan, actions }: Props) {
  const t = T.recovery;
  const [kind, choose] = useState<RecoveryMeasure['kind']>('also');
  const [employee, setEmployee] = useState('');
  const [choice, setChoice] = useState('');
  const people = x.people.filter(p => kind === 'also' ? p.roles.length : p.transfer);
  const p = people.find(r => r.person === employee) ?? people[0];
  const options: { label: string; decision: RecoveryMeasure; hint: string }[] = [];
  if (kind === 'also' && p) {
    for (const id of p.roles) options.push({ label: role(id), hint: t.training,
      decision: { kind, person: p.person, tab: p.tab, role: id } });
  } else if (kind === 'roster' && p) {
    for (const id of Object.keys(db?.shifts ?? {})) if (id !== p.current) options.push({
      label: shift(p.current) + ' → ' + shift(id), hint: t.effective + ' · ' + dayText(x.transferDay),
      decision: { kind, person: p.person, tab: p.tab, current: p.current, shift: id, from: x.transferDay },
    });
  } else if (kind === 'overtime') {
    for (const { dept, from } of x.hours) {
      const mode = from === 'finish' ? 'need' : 'finish';
      options.push({ label: T.morning.depts[dept], hint: T.ref.modes[from] + ' → ' + T.ref.modes[mode],
        decision: { kind, dept, from, mode } });
    }
  } else if (kind === 'maintain') {
    for (const r of x.parts) if (!r.selected) options.push({
      label: part(r), hint: [t.wear + ' ' + pctText(r.wear), durText(r.duration), t.reserve + ' ' + r.free, t.maintenance].join(' · '),
      decision: { kind, machine: r.machine, part: r.part, installed: r.installed, spare: r.spare },
    });
  }
  const pick = options.find(o => JSON.stringify(o.decision) === choice) ?? options[0];
  return <details className="resource-picker" data-test="resources">
    <summary>{t.resources}</summary>
    <select aria-label={t.decision} value={kind} onChange={e => choose(e.target.value as typeof kind)} data-test="measure-kind">
      {(['also', 'roster', 'overtime', 'maintain'] as const).map(k => <option value={k} key={k}>{t[k]}</option>)}
    </select>
    {(kind === 'also' || kind === 'roster') && p && <select aria-label={t.person} value={p.person}
      onChange={e => setEmployee(e.target.value)} data-test="measure-person">
      {people.map(r => <option key={r.person} value={r.person}>{person(r)}</option>)}
    </select>}
    {pick ? <>
      <select aria-label={t[kind]} value={JSON.stringify(pick.decision)} onChange={e => setChoice(e.target.value)} data-test="measure-target">
        {options.map(o => <option key={JSON.stringify(o.decision)} value={JSON.stringify(o.decision)}>{o.label}</option>)}
      </select>
      <small>{pick.hint}</small>
      <button type="button" data-test="measure-add" onClick={() => actions.editRecovery({ ...plan, measures: [...(plan.measures ?? []), pick.decision] })}>{t.add}</button>
    </> : <small>{t.noMore}</small>}
  </details>;
}

export function MeasureRows({ x, plan, actions }: Props) {
  const t = T.recovery;
  const rows = plan.measures ?? [];
  function label(m: RecoveryMeasure) {
    if (m.kind === 'overtime') return T.morning.depts[m.dept] + ' · ' + T.ref.modes[m.from] + ' → ' + T.ref.modes[m.mode];
    if (m.kind === 'maintain') {
      const r = x.parts.find(p => p.machine === m.machine && p.part === m.part)!;
      return part(r) + ' · ' + durText(r.duration);
    }
    const name = person(x.people.find(p => p.person === m.person)!);
    return name + ' → ' + (m.kind === 'also' ? role(m.role) : shift(m.shift) + ' · ' + dayText(m.from));
  }
  return <>
    {rows.map((m, i) => <div className="combined-row" key={i} data-test={'decision-' + m.kind}>
      <div><b>{t[m.kind]}</b><div>{label(m)}</div></div>
      <button type="button" aria-label={t.remove + ' · ' + label(m)}
        onClick={() => actions.editRecovery({ ...plan, measures: rows.filter((_, k) => k !== i) })}>{t.remove}</button>
    </div>)}
    {rows.length > 0 && <small>{t.simulation}</small>}
  </>;
}

export function SavedPlans({ hud, actions }: { hud: Hud; actions: Actions }) {
  const [name, setName] = useState('');
  const t = T.recovery;
  const { combo, savedPlans: plans = [], view } = hud.gantt;
  const active = combo && hasDecisions(combo);
  const dirty = active && !plans.some(r => JSON.stringify(r.plan) === JSON.stringify(combo));
  const full = plans.length >= PLAN_LIMIT;
  const valid = active && canSave(plans, name, combo);
  const eligible = (p: RecoveryPlan) => p.at === hud.t && view?.eligible?.includes(JSON.stringify(p));
  const busy = hud.plan.running || hud.policies.run.running;
  return <section className="saved-plans" data-test="saved-plans">
    <div className="recovery-wait">
      <b>{t.variants} · {plans.length}/{PLAN_LIMIT}</b>
      {!full && <><input type="text" aria-label={t.name} placeholder={t.name} maxLength={NAME_LIMIT} value={name}
        onChange={e => setName(e.target.value)} data-test="variant-name"/>
        <button type="button" disabled={!valid || busy} data-test="variant-save" onClick={() => {
          actions.saveRecovery(name); setName('');
        }}>{t.saveCopy}</button></>}
      {plans.length >= 2 && <button type="button" className="on" data-test="variant-compare"
        disabled={busy || dirty || !plans.every(r => eligible(r.plan))} onClick={() => actions.runPlan(true)}>{t.compareSaved}</button>}
    </div>
    {full ? <small>{t.full}</small> : name.trim() && active && !valid && <small>{t.duplicate}</small>}
    {dirty && !!plans.length && <small>{t.unsaved}</small>}
    <div className="variant-list">
      {plans.map(({ name, plan }) => <div key={name} data-test="saved-variant">
        <b>{name}{JSON.stringify(plan) === JSON.stringify(combo) && <span className="ok"> · {t.activeCopy}</span>}</b>
        <small>{eligible(plan) ? t.countActions(plan.shifts.length + plan.fast.length + (plan.measures?.length ?? 0)) +
          ' · ' + priceText(plan.fast.reduce((n, r) => n + r.fee, 0)) : t.staleCopy}</small>
        <div><button type="button" data-test="variant-open" disabled={busy || dirty || !eligible(plan)}
          onClick={() => actions.openRecovery(name)}>{t.openCopy}</button>
        <button type="button" disabled={busy} data-test="variant-remove" onClick={() => actions.deleteRecovery(name)}>{t.remove}</button></div>
      </div>)}
    </div>
  </section>;
}
