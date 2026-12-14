'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {change, lastYear} = require('../public/metrics.js');
const meta = require('../public/data/meta.json');
const national = require('../public/data/全台灣.json')['全區|全部住宅'];
const chiayi = require('../public/data/嘉義縣.json');

function assertGrowth(actual, current, prior) {
  const expected = 100 * (current - prior) / prior;
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-9,
    `預期年增率 ${expected}%，實際為 ${actual}%`);
}

test('全台六十個月以去年同月計算件數及未捨入的單價年增率', () => {
  const rows = new Map(national.map(row => [row[0], row]));
  assert.equal(meta.months.length, 60);
  let total = 0;
  for (const month of meta.months) {
    const date = new Date(month + '-01T00:00:00Z');
    date.setUTCMonth(date.getUTCMonth() - 12);
    assert.equal(lastYear(month), date.toISOString().slice(0, 7));
    const current = rows.get(month);
    const prior = rows.get(lastYear(month));
    assert.ok(current && prior, month + ' 缺少全台當月或上年同月資料');
    total += current[1];
    assertGrowth(change(current, prior, 1), current[1], prior[1]);
    assertGrowth(change(current, prior), current[2], prior[2]);
  }
  assert.equal(total, meta.records);
});

test('嘉義縣實際稀疏月份會保留缺值，小樣本只限制單價年增率', () => {
  const covered = new Set();
  for (const series of Object.values(chiayi)) {
    const rows = new Map(series.map(row => [row[0], row]));
    for (const month of meta.months) {
      const current = rows.get(month);
      const prior = rows.get(lastYear(month));
      if (!current || !prior) {
        assert.equal(change(current, prior), null);
        assert.equal(change(current, prior, 1), null);
        if (current) covered.add('缺上年');
        if (prior) covered.add('缺本月');
        continue;
      }
      assertGrowth(change(current, prior, 1), current[1], prior[1]);
      if (current[1] < 10 || prior[1] < 10) {
        assert.equal(change(current, prior), null);
        if (prior[1] >= 10) covered.add('本月不足');
        if (current[1] >= 10) covered.add('上年不足');
      } else if (current[1] === 10 || prior[1] === 10) {
        assertGrowth(change(current, prior), current[2], prior[2]);
        covered.add('剛好十件');
      }
    }
  }
  assert.deepEqual(covered, new Set(['缺上年', '缺本月', '本月不足', '上年不足', '剛好十件']));
});
