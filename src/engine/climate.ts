// Инерционная игровая модель. Целые десятые °C, проценты и Па.
// На каждом шаге снимаем долю разницы с режимом, оставляя память о прошлом шаге.
import type { ClimateSample, RoomPhase } from './types';
import { MIN } from './core/calendar';

export const CLIMATE_STEP = 15 * MIN;
export const limits = { temp10: [180, 240], humidity: [35, 55], pressure: [10, 20] } as const;
export const metrics = ['temp10', 'humidity', 'pressure'] as const;
export const initial: ClimateSample = { temp10: 220, humidity: 41, pressure: 14 };

export function outside(v: ClimateSample) {
  return metrics.filter(k => v[k] < limits[k][0] || v[k] > limits[k][1]);
}

function approach(x: number, goal: number, inertia: number) {
  return x + Math.sign(goal - x) * Math.ceil(Math.abs(goal - x) / inertia);
}

export function climateStep(v: ClimateSample, phase: RoomPhase, eco: boolean, hour: number, pulse = 0): ClimateSample {
  const work = phase === 'work';
  const wash = phase === 'clean';
  const day = hour >= 7 && hour < 19;
  const warm = hour >= 12 && hour < 17;
  // Сниженный воздухообмен справляется с пустой комнатой. Рабочая нагрузка
  // снижает перепад, уборка оставляет влагу, днём добавляется нагрев.
  const heat = (day ? 215 : 205) + (work ? 6 : 0) + (warm ? 9 : 0) + (eco ? work ? 22 : 6 : 0);
  const extra = wash ? 14 : work ? (warm ? 24 : 9) : 4;
  const moisture = (wash ? 51 : work ? 45 : 41) + (eco ? extra : 0);
  const pressure = (work ? 13 : wash ? 14 : 16) - (eco ? work ? 6 : 4 : 0);
  return {
    temp10: approach(v.temp10, heat + pulse, 4),
    humidity: approach(v.humidity, moisture, 3),
    pressure: approach(v.pressure, pressure, 2),
  };
}
