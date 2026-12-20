import { limits, metrics, outside } from '../engine/climate';
import type { ClimateSample } from '../engine/types';
import { num, T, whenText } from '../i18n';
import type { NowView } from '../sim/now';
import { type Actions, holds, type Hud } from './store';

type Metric = typeof metrics[number];
type Room = NonNullable<NowView['shift']>['rooms'][number];
const value = (k: Metric, v: number) => k === 'temp10' ? num(v / 10, 1) : num(v);
const unit = (k: Metric) => k === 'temp10' ? '°C' : k === 'pressure' ? T.handover.pressure : '%';
const range = (k: Metric) => limits[k].map(x => value(k, x)).join('–') + ' ' + unit(k);

export function excursion(sample: ClimateSample) {
  return outside(sample).map(k => T.climate[k] + ' ' + value(k, sample[k]) + ' ' + unit(k) +
    ' · ' + T.roomEvent.limit + ' ' + range(k)).join(' · ');
}

export function Climate({ room, hud, actions }: { room: Room; hud: Hud; actions: Actions }) {
  const c = room.climate;
  const w = T.climate;
  if (!c) return <p>{w.pending}</p>;
  const last = c.trend.at(-1)!;
  const when = (t: number) => whenText(hud.start, t);
  const alarm = last.sample ? outside(last.sample) : [];
  return <div data-test="climate" className="climate">
    <div className="shift-cap"><b>{w.title} · {when(last.at)}</b>
      <small>{last.sample ? w.trend : T.handover.missing}</small></div>
    <div className="climate-grid">{metrics.map(k => {
      const [lo, hi] = limits[k];
      const y = (v: number) => Math.min(34, Math.max(2, 29 - 22 * (v - lo) / (hi - lo)));
      const x = (i: number) => 114 - (c.trend.length - 1 - i) * 10;
      const warn = alarm.includes(k);
      return <div key={k} data-test={'climate-' + k} className={warn ? 'warn' : ''}>
        <small>{w[k]}</small>
        <b>{warn && '▲ '}{last.sample ? value(k, last.sample[k]) + ' ' + unit(k) : '—'}</b>
        <svg viewBox="0 0 118 36" preserveAspectRatio="none" role="img" aria-label={w[k] + ' · ' + w.trend}>
          <rect x="0" y="7" width="118" height="22" fill="currentColor" opacity=".09"/>
          {c.trend.map(({ at, sample }, i) => {
            if (!sample) return null;
            const prev = c.trend[i - 1]?.sample;
            return <g key={at}>
              <title>{when(at)} · {value(k, sample[k])} {unit(k)}</title>
              {prev && <line x1={x(i - 1)} y1={y(prev[k])} x2={x(i)} y2={y(sample[k])} stroke="currentColor" strokeWidth="1.6"/>}
              <circle cx={x(i)} cy={y(sample[k])} r={at === last.at ? 2.6 : 1.7} fill="currentColor"/>
            </g>;
          })}
        </svg>
        <small>{range(k)}</small>
      </div>;
    })}</div>
    <div className="shift-cap"><b>{c.eco ? w.eco : w.auto}</b>
      <span>{w.saving} · {num(c.eco ? c.saving : 0)} {w.watts}</span></div>
    {c.hold ? <div className="shift-cap warn" data-test="climate-hold">
      <span>{w.hold} · {c.hold.due < hud.t ? T.handover.missing : w.check + ' ' + when(c.hold.due)}</span>
      {!!c.hold.dev && <button type="button" className="link"
        onClick={e => actions.follow({ kind: 'dev', n: Number(c.hold?.dev) }, e.currentTarget)}>{T.dev.no(c.hold.dev)} ↗</button>}
    </div> : holds(hud, 'director') && <>
      <button type="button" disabled={!c.eco && !last.sample} data-test="climate-mode"
        onClick={() => actions.ventilation(room.id, !c.eco)}>
        {c.eco ? w.auto : w.eco + ' · −' + num(c.saving) + ' ' + w.watts}
      </button>
      <small>{w.caution}</small>
    </>}
  </div>;
}
