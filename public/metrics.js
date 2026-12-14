'use strict';

function lastYear(month) {
  return String(Number(month.slice(0, 4)) - 1) + month.slice(4);
}

// 月資料依序為交易年月、件數、每坪單價中位數、總價中位數。
function change(current, prior, index = 2) {
  if (!Number.isFinite(current?.[index]) || !Number.isFinite(prior?.[index]) || prior[index] <= 0) return null;
  if (index === 2 && !(current[1] >= 10 && prior[1] >= 10)) return null;
  return (current[index] / prior[index] - 1) * 100;
}

if (typeof module !== 'undefined') module.exports = {lastYear, change};
