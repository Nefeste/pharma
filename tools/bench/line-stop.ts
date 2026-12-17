// Повторяемый случай только для проверки. Рабочие сценарии и частота отказов прежние.
import { db } from '../../src/content';
import { HOUR } from '../../src/engine/core/calendar';
import { apply } from '../../src/engine/engine';
import { lineRedraw } from '../../src/engine/line';
import { consume, partType } from '../../src/engine/maint';
import { toSave } from '../../src/engine/save';
import { startWeek } from './first-week';

export function beforeStop() {
  const { s } = startWeek();
  apply(db, s, { kind: 'advance', seconds: HOUR + 1 });
  const line = Object.values(s.lines)[0];
  lineRedraw(db, s, line, p => consume(partType(db, p), p.done, 200), []);
  return s;
}

if (import.meta.main) process.stdout.write(toSave(beforeStop()));
