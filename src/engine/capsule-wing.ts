// Д2. Коллега пристраивает капсульную комнату к чистому коридору командами обычной стройки.
import type { ContentDb, Plant } from '../content/types';
import { siteCommand, sitePayment } from './build';
import { CELL_CM } from './nav';
import { levelOf, redRoom, roleOf } from './site/checks';
import { downOf } from './site/down';
import { type BuildOp, type Cells, editPlan, errorsOf } from './site/edit';
import type { Notice, PlantState, SitePlan } from './types';

type Candidate = { rect: Cells; door: Extract<BuildOp, { op: 'door' }> };

function* beside(corridor: Plant['rooms'][number], width: number, depth: number): Iterable<Candidate> {
  const [left, top, w, d] = corridor.rect.map(v => v / CELL_CM);
  for (const along of ['x', 'z'] as const) {
    const horizontal = along === 'x';
    const start = horizontal ? left : top;
    const span = horizontal ? w : d;
    const side = horizontal ? width : depth;
    const across = horizontal ? depth : width;
    for (const outward of [-1, 1]) {
      const wall = (horizontal ? top : left) + (outward === 1 ? (horizontal ? d : w) - 1 : 0);
      const edge = outward === 1 ? wall : wall - across + 1;
      // Проём на общей стене, по две клетки пола за ним и ни одного угла.
      for (let offset = start + span - 4; offset >= start - side + 4; offset--) {
        const a = Math.max(start, offset) + 1;
        const b = Math.min(start + span - 1, offset + side - 1) - 1;
        if (b <= a) continue;
        const doorAt = Math.floor((a + b - 1) / 2);
        const rect: Cells = horizontal ? [offset, edge, width, depth] : [edge, offset, width, depth];
        yield { rect, door: { op: 'door', kind: 'double', len: 2, along, cell: horizontal ? [doorAt, wall] : [wall, doorAt] } };
      }
    }
  }
}

export function buildCapsuleRoom(
  db: ContentDb, s: PlantState, notices: Notice[], contract: string,
  canEquip: (plan: SitePlan, room: Plant['rooms'][number]) => boolean,
) {
  const sc = db.scenarios[s.scenario];
  const prices = sc.build;
  const template = db.plants[sc.plant].rooms.find(r => r.type === 'capsulation');
  if (!prices || !template || s.build?.editing !== undefined || s.plan.rooms.some(r => r.type === template.type)) return;
  const sizing = db.rooms[template.type].min;
  const down = downOf(db, s).rooms;
  const corridors = s.plan.rooms.filter(r => r.grade === 'D' && roleOf(db, r.type) === 'corridor' && !down.has(r.id));
  const [,, width, depth] = template.rect.map(v => v / CELL_CM);
  const budget = s.cash.balance + sc.credit.limit;
  const names = s.build?.next ?? {};
  const sizes = [sizing, [width, depth]];
  const candidates = sizes.flatMap(([w, d]) => corridors.flatMap(r => [...beside(r, w, d)]));
  for (const grow of [false, true]) {
    for (const { rect, door } of candidates) {
      const hull = grow ? editPlan(db, prices, s.plan, { op: 'hull', rect }, names) : undefined;
      if (hull && !hull.ok) continue;
      const roomOp: BuildOp = { op: 'room', type: template.type, grade: 'D', rect, vehicles: template.vehicles };
      const room = editPlan(db, prices, hull?.plan ?? s.plan, roomOp, names);
      if (!room.ok) continue;
      const entry = editPlan(db, prices, room.plan, door, room.names);
      if (!entry.ok) continue;
      if (errorsOf(db, entry.plan).some(e => levelOf(e) === 'red' && redRoom(e) === room.thing && e.code !== 'need')) continue;
      const cost = [hull?.cost ?? 0, room.cost, entry.cost].reduce((total, n) => total + sitePayment(db, s, n).paid, 0);
      if (cost > budget || !canEquip(entry.plan, entry.plan.rooms.find(r => r.id === room.thing)!)) continue;
      // Сначала проверены все три команды и полная оплата, затем они выполняются в одном событии движка.
      if (grow) siteCommand(db, s, { kind: 'site', op: { op: 'hull', rect } }, notices, contract);
      siteCommand(db, s, { kind: 'site', op: roomOp }, notices, contract);
      siteCommand(db, s, { kind: 'site', op: door }, notices, contract);
      siteCommand(db, s, { kind: 'site', op: { op: 'done' } }, notices);
      return;
    }
  }
}
