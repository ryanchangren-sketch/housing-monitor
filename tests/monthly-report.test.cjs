'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {buildMonthlyReport} = require('../public/monthly-report.js');
const {signal,shiftMonth} = require('../public/metrics.js');
const data = require('../public/data/全台灣.json')['全區|全部住宅'];
const meta = require('../public/data/meta.json');

test('月報逐月與儀表板燈號一致，只有兩期有效且燈號不同才提示轉換',()=>{
 const rows = new Map(data.map(row=>[row[0],row]));
 for (const month of meta.months) for(const n of [3,6]) {
  const result=buildMonthlyReport(rows,month,n,meta.partialFrom);
  assert.deepEqual(result.current,signal(rows,month,n,meta.partialFrom));
  assert.deepEqual(result.previous,signal(rows,shiftMonth(month,-1),n,meta.partialFrom));
  const {current,previous,event}=result;
  assert.equal(event.type, current.level===5||previous.level===5?'unavailable':current.level===previous.level?'steady':'change');
 }
});

test('本期或上期樣本不足、近期尚未完整時，不宣稱燈號轉變',()=>{
 const rows = new Map(data.map(row=>[row[0],row]));
 assert.equal(buildMonthlyReport(rows,meta.partialFrom,3,meta.partialFrom).event.type,'unavailable');
 rows.delete(shiftMonth(meta.recommendedMonth,-1));
 assert.equal(buildMonthlyReport(rows,meta.recommendedMonth,3,meta.partialFrom).event.type,'unavailable');
});
