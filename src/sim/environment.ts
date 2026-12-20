import { batchNo } from '../engine/batchno';
import { DAY } from '../engine/core/calendar';
import { ROOM_GUIDE, roomOptions } from '../engine/environment';
import type { Line, PlantState } from '../engine/types';

export function roomEvent(s: PlantState, line: Line, n: number, meeting?: number) {
  const stop = line.environment;
  if (!stop) return;
  const snapshot = meeting === undefined ? undefined : stop.meeting;
  if (meeting !== undefined && snapshot?.at !== meeting) return;
  if (!snapshot && stop.restored !== undefined && s.t - stop.restored >= DAY) return;
  const room = s.rooms[stop.room];
  const b = stop.batch ? s.batches[stop.batch] : undefined;
  const dev = stop.dev ? s.deviations[stop.dev] : undefined;
  const temp = room?.readings?.find(x => x.at === stop.at)?.sample?.temp10;
  const now = meeting ?? s.t;
  const restored = stop.restored !== undefined && stop.restored <= now ? stop.restored : undefined;
  return { n, line: line.id, at: stop.at, due: stop.due, choice: stop.choice, temp, guide: ROOM_GUIDE,
    options: snapshot ? [] : roomOptions(s, stop),
    batch: b && { code: batchNo(b.code), n: Number(b.id.slice(1)) },
    dev: dev && { n: Number(dev.id.slice(1)), status: snapshot ? snapshot.quality : dev.status },
    duration: (restored ?? now) - stop.at, saved: restored === undefined ? undefined : stop.due - restored,
    flowing: stop.flowing, restored, resumed: snapshot ? snapshot.resumed : stop.resumed, shift: snapshot?.shift };
}

export function meetingRooms(s: PlantState, at: number) {
  return s.plan.lines.flatMap((l, n) => {
    const line = s.lines[l.id];
    const row = line && roomEvent(s, line, n, at);
    return row ? [row] : [];
  });
}

export type RoomEvent = NonNullable<ReturnType<typeof roomEvent>>;
