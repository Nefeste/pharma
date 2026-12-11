import { momentOf } from '../engine/core/calendar';
import { dateText, named, T } from '../i18n';
import type { GoalsView } from '../sim/goals';
import type { Thing } from '../sim/views';
import { assetClass, workName } from './assets';
import { db } from './db';
import type { Actions, Hud } from './store';

export function Inspection({ view, start, actions }: { view: NonNullable<GoalsView['inspection']>; start: Hud['start']; actions: Actions }) {
  const w = T.inspection;
  const date = (t: number) => dateText(momentOf(start, t));
  const groups = [
    { key: 'training', label: w.training, rows: view.training.map(r => ({ text: w.person(named(db?.roles[r.role]?.name, r.role), r.tab, r.docs.join(', ')), thing: r.thing })) },
    { key: 'assets', label: w.assets, rows: view.assets.map(r => ({ text: `${T.assets.named(assetClass(r), T.assets.inv(r.inv))} · ${r.missing.map(work => workName(r, work)).join(', ')}`, thing: r.thing })) },
    { key: 'deviations', label: w.deviations, rows: view.deviations.map(r => ({ text: w.deviation(r.id, date(r.due)), thing: r.thing })) },
    { key: 'layout', label: w.layout, rows: view.layout.map(r => ({ text: T.build.site[r.code], thing: r.thing })) },
  ];
  const item = (text: string, thing?: Thing) => thing ? <button type="button" className="link" onClick={() => actions.show(thing)}>{text}</button> : text;
  return (
    <section className="pbody" data-test="inspection">
      <p data-test="inspection-date">{w.date(date(view.at))}</p>
      {groups.map(({ key, label, rows }) => rows.length > 0 ? (
        <details key={key} data-test="inspection-check" data-check={key} data-count={rows.length}>
          <summary>{label} · {rows.length}</summary>
          <ul>{rows.map(({ text, thing }, i) => <li key={i}>{item(text, thing)}</li>)}</ul>
        </details>
      ) : <p key={key} className="muted" data-test="inspection-check" data-check={key} data-count="0">{label} · 0</p>)}
    </section>
  );
}
