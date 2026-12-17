// Извещение — повод проверить живой план. Доступны только записи, которые видит завод.
import type { ContentDb } from '../content/types';
import { momentOf } from '../engine/core/calendar';
import { awayOn } from '../engine/leave';
import { orderRisks } from '../engine/market';
import type { Forecast } from '../engine/plan/schedule';
import { activeStop } from '../engine/stops';
import type { Notice, PlantState, StopKey } from '../engine/types';
import { WMS } from '../engine/wms';

export type Disruption = Extract<Notice, { kind: 'leaveStart' | 'left' | 'poLate' | 'materialLate' | 'failure' | 'orderRisk' }>;
export type Signal = { id: number; at: number; event: Disruption };

export function isDisruption(n: Notice): n is Disruption {
  return n.kind === 'leaveStart' || n.kind === 'left' || n.kind === 'poLate' || n.kind === 'materialLate'
    || n.kind === 'failure' || n.kind === 'orderRisk';
}

export function disruptionOf(db: ContentDb, s: PlantState, plan: Forecast, { id, at, event: n }: Signal) {
  const related = new Set<string>();
  const materials = new Set<string>();
  const skus = new Set<string>();
  let active = false;
  let line = false;
  let stop: StopKey | undefined;
  switch (n.kind) {
    case 'failure': {
      const part = Object.values(s.parts).find(p => p.machine === n.machine && p.type === n.part);
      active = part?.state === 'failed' && part.failed !== undefined && (n.at === undefined ? part.failed <= at : part.failed === n.at);
      if (!active || !part) break;
      if (part.line) {
        line = true;
        const key = { machine: n.machine, part: n.part, at: part.failed! };
        const live = activeStop(s, key);
        if (live && !live.stop.choice) stop = key;
        const current = s.lines[part.line]?.batch;
        if (current) related.add(current);
      } else {
        const unit = s.equipment[n.machine];
        if (unit?.batch) related.add(unit.batch);
        for (const b of plan.bars) {
          if (!unit || !b.batch || b.row !== unit.room || b.kind !== 'stage') continue;
          const stage = db.recipes[s.batches[b.batch].recipe].stages.find(st => st.id === b.stage);
          if (stage?.equipment.includes(unit.type)) related.add(b.batch);
        }
      }
      break;
    }
    case 'left':
    case 'leaveStart': {
      const p = s.people[n.person];
      active = n.kind === 'left' ? s.hiring.former[n.person]?.tab === n.tab
        : p?.tab === n.tab && awayOn(p, momentOf(s.start, s.t).day)?.to === n.to;
      if (!active) break;
      // При нехватке людей полоса может отсутствовать. Проверяем потребность по карте.
      for (const b of Object.values(s.batches)) {
        if (b.status !== 'reserved' && b.status !== 'waiting') continue;
        if (WMS.keepers.some(k => k === n.role) ||
          db.recipes[b.recipe].stages.some(st => st.staff.role === n.role)) related.add(b.id);
      }
      break;
    }
    case 'poLate': {
      const po = s.pos[n.po];
      active = po?.status === 'ordered' && po.eta === n.eta;
      if (!active) break;
      for (const l of po.lines) materials.add(l.material);
      for (const b of Object.values(s.batches)) {
        if ((b.status === 'waiting' && b.short?.some(r => materials.has(r.material))) ||
          (b.pack?.state === 'waiting' && b.pack.short?.some(r => materials.has(r.material)))) related.add(b.id);
      }
      break;
    }
    case 'materialLate': {
      const b = s.batches[n.batch];
      const short = n.pack ? (b?.pack?.state === 'waiting' ? b.pack.short : undefined)
        : (b?.status === 'waiting' ? b.short : undefined);
      for (const r of short ?? []) if (n.short.some(m => m.material === r.material)) materials.add(r.material);
      active = materials.size > 0;
      if (active) related.add(n.batch);
      break;
    }
    case 'orderRisk': {
      const risk = orderRisks(db, s).find(r => r.order === n.order);
      active = !!risk;
      for (const sku of risk?.short ?? []) skus.add(sku);
      for (const b of Object.values(s.batches)) {
        if (b.sku && skus.has(b.sku) && b.status === 'reserved' && b.notBefore > s.t) related.add(b.id);
      }
      break;
    }
  }
  return { id, active, line, ...(stop ? { stop } : {}), related: [...related], materials: [...materials], skus: [...skus] };
}
