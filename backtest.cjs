'use strict';
// Historical replay on a fixed release. Forecast target is a disjoint future quarter.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {shiftMonth, signal, lights, heatLevel} = require('./public/metrics.js');
const meta = require('./public/data/meta.json');
const watch = new Set(['嘉義市全區','嘉義縣民雄鄉','嘉義縣太保市','臺南市新營區']);
const months = meta.months.filter(m => m < meta.partialFrom);
const cutoff = months[59];
const groups = {};
const records = [];
function counter() {
  return {months:0, lit:0, pairs:0, exact:0, withinOne:0, absoluteError:0, neutralError:0,
    levels:Array.from({length:5}, () => ({n:0, follow:[]})),
    four:{pairs:0, heatError:0, compositeError:0}};
}
function tally(group, current, future, composite) {
  const g = groups[group] ??= counter();
  g.months++;
  if (current.level === 5) return;
  g.lit++;
  if (!future || future.level === 5) return;
  const d = Math.abs(current.level - future.level);
  g.pairs++;
  g.exact += +(d === 0);
  g.withinOne += +(d <= 1);
  g.absoluteError += d;
  g.neutralError += Math.abs(2-future.level);
  g.levels[current.level].n++;
  g.levels[current.level].follow.push(future.ratio);
  if (composite !== null) {
    g.four.pairs++;
    g.four.heatError += d;
    g.four.compositeError += Math.abs(composite - future.level);
  }
}

// Compare the proposed four indicators only when all are observable.
// Each is centred at 100, with +/-50 point caps and a 3x scale for price changes.
function candidate(s, pre) {
  if (s.ratio === null || s.price === null || pre.volume === null) return null;
  const clip = x => Math.max(-50, Math.min(50, x));
  return heatLevel(100 + (25*clip(s.ratio-100) + 20*clip(s.volume) +
    15*clip(3*s.price) + 15*clip(pre.volume))/75);
}

for (const city of ['全台灣', ...Object.keys(meta.districts)]) {
  const data = require('./public/data/' + city + '.json');
  for (const area of ['全區', ...(meta.districts[city] || [])]) {
    const rows = kind => new Map((data[area+'|'+kind] || []).map(r => [r[0], r]));
    const all = rows('全部住宅'), pre = rows('預售屋');
    const zone = city === '全台灣' ? '全台' : area === '全區' ? '縣市' : '行政區';
    const name = area === '全區' ? city : area;
    const featured = zone === '全台' || watch.has(city+area);
    const run = (m, size) => signal(all, m, size, meta.partialFrom);
    for (const [i,m] of months.entries()) {
      const target = shiftMonth(m,3);
      const future = target < meta.partialFrom ? run(target,3) : null;
      for (const size of [3,6]) {
        const s = run(m,size);
        const composite = candidate(s, signal(pre, m, size, meta.partialFrom));
        const add = label => tally(label+' / '+size, s, future, composite);
        add(zone);
        // Keep training outcomes out of the later evaluation interval.
        if (target <= cutoff) add(zone+'・前段');
        if (m > cutoff) add(zone+'・後段');
        if (i % 3 === 0) add(zone+'・每季取樣');
        if (zone === '全台') {
          assert.notEqual(s.level,5);
          if (target < '2021-07') add('舊制');
          if (shiftMonth(m, -36-size+1) >= '2021-07') add('新制');
        }
        if (featured) {
          if (zone !== '全台') add(name);
          records.push([name,m,size,s.count,s.normal,s.ratio,s.volume,s.price,lights[s.level][0],
            future?.ratio ?? null, future ? lights[future.level][0] : '',
            composite === null ? '' : lights[composite][0]]);
        }
      }
    }
  }
}
const mean = (total, n) => n ? +(total/n).toFixed(3) : null;
for (const g of Object.values(groups)) {
  g.mae = mean(g.absoluteError,g.pairs);
  g.neutralMae = mean(g.neutralError,g.pairs);
  g.four.heatMae = mean(g.four.heatError, g.four.pairs);
  g.four.compositeMae = mean(g.four.compositeError, g.four.pairs);
  for (const row of g.levels) {
    row.meanFuture = mean(row.follow.reduce((a,b) => a+b,0), row.n);
    delete row.follow;
  }
}
assert.equal(groups['全台 / 3'].pairs,months.length-3);
assert.equal(groups['行政區 / 6'].months,368 * months.length);
const report = {release:meta.release, updated:meta.updated, from:months[0], through:months.at(-1), cutoff,
  target:'後三個月成交量相對過去三年同期中位數的燈號', groups};
console.log(JSON.stringify(report,null,2));
if (process.argv.includes('--write')) {
  fs.writeFileSync('public/backtest.json', JSON.stringify(report,null,2)+'\n');
  const header = '區域,觀察月,月數,件數,常態件數,常態比%,成交量年增%,單價年增%,燈號,後三月常態比%,後三月燈號,四指標候選燈號';
  fs.writeFileSync('public/backtest.csv','\uFEFF'+header+'\n'+records.map(r=>r.join(',')).join('\n')+'\n');
}
