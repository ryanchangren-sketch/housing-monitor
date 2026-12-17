'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {rankedAreas,atlasSeries} = require('../public/atlas.js');
const {signal} = require('../public/metrics.js');
const {maps} = require('../public/boundaries.json');
const meta = require('../public/data/meta.json');
const pack = require('../public/data/atlas/全部住宅.json');

test('全台與 22 張分區圖涵蓋所有行政區，座標、圖形、標籤位置有效', () => {
  const levels = {'全台灣':Object.keys(meta.districts), ...meta.districts};
  assert.deepEqual(Object.keys(maps).sort(),Object.keys(levels).sort());
  for (const [city, names] of Object.entries(levels)) {
    assert.deepEqual(Object.keys(maps[city]).sort(),[...names].sort());
    const labels = {left:[],right:[]};
    for (const {x,y,path,side,label} of Object.values(maps[city])) {
      assert.ok(x>0 && y>0 && x<520 && y<510 && label>12 && label<498);
      assert.match(path,/^M[0-9MZ., ]+Z$/);
      labels[side].push(label);
    }
    for (const side of Object.values(labels)) {
      side.sort((a,b)=>a-b);
      for (let i=1; i<side.length; i++) assert.ok(side[i]-side[i-1] >= 24,city);
    }
  }
});

test('地圖與原始交易序列的 3、6 個月燈號及量價一致，含補登月與最早月份', () => {
  assert.equal(pack.updated,meta.updated);
  assert.equal(Object.keys(pack.groups).length,390);
  for (const [city, areas] of Object.entries(meta.districts)) {
    const data = require('../public/data/'+city+'.json');
    for (const area of ['全區', ...areas]) {
      const original = new Map((data[area+'|全部住宅'] || []).map(r => [r[0],r]));
      const indexed = atlasSeries(pack,city+'|'+area);
      for (const end of [meta.start,meta.recommendedMonth,meta.partialFrom]) {
        for (const size of [3,6]) {
          assert.deepEqual(signal(indexed,end,size,meta.partialFrom),signal(original,end,size,meta.partialFrom));
        }
      }
    }
  }
});

test('六種排名使用未捨入數值，不列入灰燈，升降溫各自套用方向門檻', () => {
  for (const month of [meta.start,meta.months[60],meta.recommendedMonth,meta.end]) {
    const items = Object.keys(pack.groups).filter(id=>!id.endsWith('|全區')).map(id =>
      ({id,...signal(atlasSeries(pack,id),month,3,meta.partialFrom)}));
    for (const [mode,key,sign] of [['up','volume',1],['down','volume',-1],['heat','ratio',1],
                                  ['cold','ratio',-1],['count','count',1],['price','price',1]]) {
      const ranked = rankedAreas(items,mode);
      const valid = items.filter(item => !item.reason && Number.isFinite(item[key]) &&
        (key !== 'volume' || sign*item.volume>=5));
      assert.equal(ranked.length,valid.length);
      if (month===meta.end) assert.equal(ranked.length,0);
      ranked.forEach((r,i) => {
        assert.ok(valid.some(a=>a.id===r.id));
        assert.equal(r.rank,1+valid.filter(v=>v[key]*sign>r[key]*sign).length);
        if (i) assert.ok(r.rank>=ranked[i-1].rank);
      });
    }
  }
});
