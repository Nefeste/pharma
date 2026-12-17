import { PARAM_SCALE } from '../content/types';
import { num, T } from '../i18n';
import type { StageParam } from '../sim/dossier';

export function StageMeter({ p }: { p: StageParam }) {
  const w = T.shiftDesk;
  const [lo, hi] = p.range;
  const { target, value, sp, unit } = p;
  const low = Math.min(lo, target, sp ?? lo, value ?? lo);
  const high = Math.max(hi, target, sp ?? hi, value ?? hi);
  const pos = (x: number) => low === high ? 50 : 6 + 88 * (x - low) / (high - low);
  const outside = value !== undefined && (value < lo || value > hi);
  // Достаточно знаков, чтобы соседние деления движка не слились на границе.
  const scale = PARAM_SCALE[unit];
  const number = (x: number) => num(x / scale, x % scale === 0 ? 0 : scale === 10 ? 1 : scale === 1000 ? 3 : 2);
  const text = (x: number) => number(x) + ' ' + T.units[unit];
  const range = number(lo) + '–' + text(hi);
  const name = T.ref.params[p.id] ?? p.id;
  return <div className="stage-meter" data-test="stage-meter">
    <span data-test="dossier-param" data-param={p.id}>
      {value === undefined ? T.regimes.target(name, text(target), range) : T.regimes.value(name, text(value), text(target), range)}
      {sp !== undefined && ' · ' + T.regimes.sp(text(sp))}
    </span>
    <div className="stage-track" aria-hidden="true">
      <i style={{ left: pos(lo) + '%', width: pos(hi) - pos(lo) + '%' }} />
      <b style={{ left: pos(target) + '%' }}>│</b>
      {sp !== undefined && <b className="setting" style={{ left: pos(sp) + '%' }}>▼</b>}
      {value !== undefined && <b className={outside ? 'warn' : ''} style={{ left: pos(value) + '%' }}>●</b>}
    </div>
    <div className="stage-key">
      <span>│ {w.goal}</span>{sp !== undefined && <span>▼ {w.setting}</span>}
      {value === undefined ? <span>{w.noMeasure}</span> :
        <strong className={outside ? 'warn' : ''}>● {w.reading} · {outside ? w.outside : w.inside}</strong>}
    </div>
  </div>;
}
