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

test('全台一百二十個月以去年同月計算件數及未捨入的單價年增率', () => {
  const rows = new Map(national.map(row => [row[0], row]));
  assert.equal(meta.months.length, 120);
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

const {signal, shiftMonth, volumeIn, heatLevel, quadrant} = require('../public/metrics.js');

test('五色分界、灰燈與四象限平手', () => {
  assert.deepEqual([null,64.99,65,84.99,85,114.99,115,134.99,135].map(heatLevel),
    [5,0,1,1,2,2,3,3,4]);
  assert.equal(quadrant(2,-1),'量增價跌');
  assert.equal(quadrant(-2,-1),'量縮價跌');
  assert.equal(quadrant(2,1),'量增價漲');
  assert.equal(quadrant(-2,1),'量縮價漲');
  assert.equal(quadrant(0,-0.01),'量平價平');
  assert.equal(quadrant(null,1),'暫不判定');
});

test('全台按索引逐月重算三年常態，截掉未來資料應得到同樣結果', () => {
  for (const size of [3,6]) {
    const rows = new Map(national.map(row => [row[0], row]));
    for (const m of meta.months) {
      const i = national.findIndex(row => row[0] === m);
      const restricted = new Map([...rows].filter(([date]) => date <= m));
      const actual = signal(rows,m,size,meta.partialFrom);
      assert.deepEqual(signal(restricted,m,size,meta.partialFrom),actual);
      if (m >= meta.partialFrom) {
        assert.equal(actual.level,5);
        assert.equal(actual.volume,null);
        assert.equal(actual.price,null);
        continue;
      }
      const sum = last => national.slice(last-size+1,last+1).reduce((n,r) => n+r[1],0);
      const history = [sum(i-12),sum(i-24),sum(i-36)];
      const normal = history.reduce((a,b)=>a+b)-Math.min(...history)-Math.max(...history);
      assert.deepEqual(actual.past,history);
      assert.equal(actual.ratio,100*sum(i)/normal);
      assertGrowth(actual.volume,sum(i),sum(i-12));
      const p = size === 3 ? 4 : 5;
      assertGrowth(actual.price,national[i][p],national[i-12][p]);
    }
  }
});

test('缺月或任一同期樣本不足應為灰燈，不能跨過缺月加總', () => {
  const end = meta.recommendedMonth;
  const rows = new Map(national.map(row => [row[0], row]));
  for (const i of [0,1,2]) {
    const m = shiftMonth(end,-36-i);
    rows.set(m,[m,10]);
  }
  assert.notEqual(signal(rows,end,3,meta.partialFrom).level,5);
  rows.get(shiftMonth(end,-36))[1]=9;
  assert.equal(signal(rows,end,3,meta.partialFrom).level,5);
  rows.delete(shiftMonth(end,-1));
  assert.equal(volumeIn(rows,end,3),null);
  assert.equal(signal(rows,end,6,meta.partialFrom).state,'暫不判定');
});
