'use strict';

function lastYear(month) {
  return String(Number(month.slice(0, 4)) - 1) + month.slice(4);
}

// 月資料依序為交易年月、件數、每坪單價中位數、總價中位數、近三及六個月合併單價中位數。
function change(current, prior, index = 2) {
  if (!Number.isFinite(current?.[index]) || !Number.isFinite(prior?.[index]) || prior[index] <= 0) return null;
  if (index === 2 && !(current[1] >= 10 && prior[1] >= 10)) return null;
  return (current[index] / prior[index] - 1) * 100;
}

// 燈號只量成交熱度。年增方向及量價象限分列，避免低基期反彈掩蓋低量。
const lights = [
  ['藍燈', '低迷', '#679ffa'], ['黃藍燈', '偏冷', '#75d1ed'],
  ['綠燈', '穩定', '#55d7a0'], ['黃紅燈', '熱絡', '#ffbd67'],
  ['紅燈', '過熱', '#ff787f'], ['灰燈', '暫不判定', '#8293a9']
];
const thresholds = [65, 85, 115, 135];

function shiftMonth(month, offset) {
  const [y, m] = month.split('-').map(Number);
  const n = y * 12 + m - 1 + offset;
  return Math.floor(n / 12) + '-' + String(n % 12 + 1).padStart(2, '0');
}

function volumeIn(rows, end, size) {
  let count = 0;
  for (let i = 0; i < size; i++) {
    const row = rows.get(shiftMonth(end, -i));
    if (!row) return null;
    count += row[1];
  }
  return count;
}

function growthFor(a, b) {
  return a > 0 && b > 0 ? 100 * (a - b) / b : null;
}

function heatLevel(ratio) {
  return Number.isFinite(ratio) ? thresholds.filter(t => ratio >= t).length : 5;
}

function quadrant(volume, price) {
  if (![volume, price].every(Number.isFinite)) return '暫不判定';
  const sign = n => Math.sign(Number(n.toFixed(1)));
  return ['量縮', '量平', '量增'][sign(volume) + 1] + ['價跌', '價平', '價漲'][sign(price) + 1];
}

function signal(rows, end, size, partialFrom) {
  const years = [0, 1, 2, 3].map(i => shiftMonth(end, -12 * i));
  const [count, ...past] = years.map(m => volumeIn(rows, m, size));
  const column = size === 3 ? 4 : 5;
  const partial = end >= partialFrom;
  const validPair = !partial && count >= 30 && past[0] >= 30;
  const unit = !partial && count >= 30 ? rows.get(end)?.[column] ?? null : null;
  const volume = validPair ? growthFor(count, past[0]) : null;
  const price = validPair ? growthFor(unit, rows.get(years[1])?.[column]) : null;
  const reason = partial ? '揭露尚未完整' : [count, ...past].includes(null) ? '比較期間有缺月'
    : [count, ...past].some(n => n < 30) ? '有期間少於 30 件' : '';
  const normal = !reason ? [...past].sort((a,b) => a-b)[1] : null;
  const ratio = normal ? 100 * count / normal : null;
  const trend = volume === null ? '' : volume >= 5 ? '↑ 回溫' : volume <= -5 ? '↓ 降溫' : '→ 持平';
  return {count, past, normal, unit, ratio, price, volume, trend, reason, level: heatLevel(ratio),
    state: quadrant(volume, price)};
}

if (typeof module !== 'undefined') module.exports = {
  lastYear, change, shiftMonth, volumeIn, growthFor, signal, heatLevel, lights, quadrant
};
