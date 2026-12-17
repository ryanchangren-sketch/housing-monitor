'use strict';

const rankModes = {
  heat: ['ratio', -1, '按成交量常態比由高到低排列。'],
  cold: ['ratio', 1, '按成交量常態比由低到高排列。'],
  up: ['volume', -1, '成交件數年增至少 5%，增幅大者在前。'],
  down: ['volume', 1, '成交件數年減至少 5%，減幅大者在前。'],
  count: ['count', -1, '按期間成交件數由多到少排列。'],
  price: ['price', -1, '按期間每坪單價中位數年增率由高到低排列。']
};

function rankedAreas(items, mode) {
  const [key, order] = rankModes[mode];
  const sorted = items.filter(a => a.level !== 5 && Number.isFinite(a[key]) &&
    (mode !== 'up' || a.volume >= 5) && (mode !== 'down' || a.volume <= -5));
  sorted.sort((a,b) => order * (a[key] - b[key]) || b.count - a.count || a.id.localeCompare(b.id,'zh-TW'));
  let rank;
  return sorted.map((a,i) => {
    if (!i || a[key] !== sorted[i-1][key]) rank = i+1;
    return {...a,rank};
  });
}

// Reuse the dashboard's signal function, including its missing-month and sample gates.
function atlasSeries(pack, id) {
  const rows = new Map();
  pack.groups[id].forEach((v,i) => {
    if (v) rows.set(pack.months[i], [pack.months[i],v[0],null,null,v[1],v[2]]);
  });
  return rows;
}

function createAtlas() {
  const cache = new Map();
  const grid = document.querySelector('.atlas-grid');
  const svg = $('map-svg');
  const pageSize = 8;
  let context, page = 0, all = [], current, view = new Map();
  function load(file) {
    if (!cache.has(file)) {
      const url = file + '?v=' + encodeURIComponent(meta.updated);
      cache.set(file, fetch(url).then(r => {
        if (!r.ok) throw new Error(file);
        return r.json();
      }).then(json => {
        if (file !== 'boundaries.json' && (json.updated !== meta.updated ||
            Object.keys(json.groups).length !== 390)) throw new Error('資料版本不符');
        return json;
      }).catch(error => {
        cache.delete(file);
        throw error;
      }));
    }
    return cache.get(file);
  }

  function detail(a) {
    const name = a.city + (a.area === '全區' ? '' : a.area);
    const title = element('strong', name);
    const figures = a.reason ? a.reason + (a.count ? '  ·  ' + fmt(a.count) + ' 件' : '') :
      '常態比 ' + percentage(a.ratio) + '　量年增 ' + percent(a.volume) + '　' + fmt(a.count) + ' 件';
    $('map-readout').replaceChildren(title, badge(a,true),element('span',figures));
    const key = context.city === '全台灣' ? a.city+'|全區' : a.id;
    for (const [id,node] of view) node.classList.toggle('over',id === key);
  }

  function drawMap(maps) {
    const {city,district} = context;
    const national = city === '全台灣';
    view = new Map();
    svg.replaceChildren();
    svg.setAttribute('aria-label',city + (national ? '縣市' : '行政區') + '成交熱度');
    const shapes = svgNode('g',{},svg);
    const labels = svgNode('g',{},svg);
    const figures = all.filter(a => national ? a.area === '全區' : a.city === city && a.area !== '全區');
    const counts = lights.map((_,i) => figures.filter(a => a.level === i).length);
    $('map-legend').replaceChildren(...lights.map(([,label,color],i) => {
      const chip = element('span',(i === 5 ? '灰燈' : label) + ' ' + counts[i]);
      chip.style.setProperty('--tone',color);
      chip.title = lights[i][0] + ' · ' + label;
      return chip;
    }));
    if (national) {
      for (let i=0;i<3;i++) svgNode('rect',{x:344,y:340+i*54,width:63,height:50,rx:6,class:'inset'},shapes);
    }
    if (city === '金門縣') svgNode('rect',{x:299,y:25,width:102,height:82,rx:6,class:'inset'},shapes);
    for (const item of figures) {
      const {id,area,level} = item;
      const name = national ? item.city : area;
      const {x,y,label,side,path} = maps[city][name];
      const left = side === 'left';
      const active = !national && area === district;
      const color = lights[level][2];
      const group = svgNode('g', {class:national && ['澎湖縣','金門縣','連江縣'].includes(name) ? 'place offshore' : 'place', 'data-id':id},shapes);
      view.set(id,group);
      const outlines = svgNode('path',{d:path,fill:color,'fill-rule':'evenodd',class:'shape'},group);
      const textGroup = svgNode('g',{class:'callout',tabindex:0,role:'button',
        'aria-label':name + ' ' + (item.reason || lightName(item) + ' ' + percentage(item.ratio)),
        'aria-pressed':String(active)},labels);
      const edge = left ? 96 : 424;
      svgNode('path',{d:'M'+x+','+y+' L'+edge+','+label,class:'leader'},textGroup);
      svgNode('circle',{cx:x,cy:y,r:2.2,class:'anchor'},textGroup);
      svgNode('rect',{x:left?3:425,y:label-12,width:92,height:24,rx:5,class:'hit'},textGroup);
      svgNode('circle',{cx:left?14:506,cy:label,r:4.3,fill:color},textGroup);
      svgNode('text',{x:left?25:495,y:label+5,'text-anchor':left?'start':'end',
        'font-size':name.length>4?13:16},textGroup).textContent = name;
      function highlight(on) {
        textGroup.classList.toggle('hover',on);
        detail(on ? item : current);
      }
      for (const node of [outlines,textGroup]) {
        node.onclick = () => pick(item.city,area);
        node.onpointerenter = e => { if (e.pointerType !== 'touch') highlight(true); };
        node.onpointerleave = () => highlight(false);
      }
      textGroup.onfocus = () => highlight(true);
      textGroup.onblur = () => highlight(false);
      textGroup.onkeydown = e => {
        if (['Enter',' '].includes(e.key)) {
          e.preventDefault();
          pick(item.city,area);
          $('map-city').focus({preventScroll:true});
        }
      };
      if (active) group.classList.add('selected');
    }
    $('map-hint').textContent = national ? '點選縣市查看行政區。右下依序為澎湖、金門、連江，離島另按比例縮放。'
      : (city === '金門縣' ? '右上小圖為烏坵。' : '') + '點選區域同步更新上方概況。灰燈表示揭露未完整或樣本不足。';
    detail(current);
  }

  function drawRanks(reset = true) {
    if (!context || !all.length) return;
    const {city,month} = context;
    const scope = $('rank-scope').value;
    const mode = $('rank-mode').value;
    const towns = scope !== '全台縣市';
    const local = scope === '縣市內行政區';
    const items = all.filter(a => (a.area !== '全區') === towns && (!local || a.city === city));
    const lit = items.filter(a => a.level !== 5).length;
    const ranked = rankedAreas(items,mode);
    const term = $('rank-search').value.trim().replaceAll('台','臺');
    const matches = ranked.filter(a => (a.city + (towns ? a.area : '')).includes(term));
    const pages = Math.ceil(matches.length / pageSize);
    if (reset) page = 0;
    page = Math.max(0,Math.min(page,pages-1));
    $('rank-summary').textContent = (local ? city+'　' : '') + '可判燈 ' + lit + ' / ' + items.length + '　符合排名 ' + ranked.length +
      (term ? '　搜尋結果 ' + matches.length : '');
    $('rank-heading').textContent = towns ? '行政區排名' : '縣市排名';
    $('rank-note').textContent = rankModes[mode][2] + '灰燈不列入，依未捨入數值排名。同值同名次。';
    $('rank-page').textContent = (pages ? page+1 : 0) + ' / ' + pages;
    $('rank-prev').disabled = page <= 0;
    $('rank-next').disabled = page+1 >= pages;
    $('rank-empty').hidden = matches.length > 0;
    $('rank-empty').textContent = month >= meta.partialFrom ? '揭露尚未完整，請改選 ' + meta.recommendedMonth + ' 或更早月份。'
      : !lit ? '無可判燈區域，請調整住宅分類、月份或期間。'
      : !ranked.length ? '沒有符合此排名條件的區域。' : '找不到符合的地區，請更換關鍵字。';
    const head = $('rank-table').tHead.rows[0];
    const key = rankModes[mode][0];
    const column = {ratio:2,volume:3,count:4,price:5}[key];
    Array.from(head.cells).forEach((cell,i) => cell.classList.toggle('sort-key', i === column));
    $('ranks').replaceChildren(...matches.slice(page*pageSize,(page+1)*pageSize).map(item => {
      const tr = element('tr');
      const link = element('button',towns ? item.area : item.city);
      if (towns && !local) link.append(element('small',item.city));
      if (current.id === item.id) link.setAttribute('aria-current','true');
      const cell = element('td');
      cell.append(link);
      const ratio = element('td', percentage(item.ratio));
      ratio.style.color = lights[item.level][2];
      ratio.title = lightName(item);
      tr.append(element('td',String(item.rank)),cell,ratio,element('td',percent(item.volume)),
        element('td',fmt(item.count)),element('td',percent(item.price)));
      tr.cells[column].classList.add('sort-key');
      tr.onclick = () => {
        pick(item.city,item.area);
        $('atlas').scrollIntoView({block:'start'});
        $('map-city').focus({preventScroll:true});
      };
      tr.onpointerenter = link.onfocus = () => detail(item);
      tr.onpointerleave = link.onblur = () => detail(current);
      return tr;
    }));
  }

  async function renderAtlas(next) {
    const {city,district,month,kind,size,token} = next;
    const national = city === '全台灣';
    $('map-city').value = city;
    $('map-home').hidden = national;
    $('map-period').textContent = periodLabel(month) + '　·　' + kind;
    $('atlas').setAttribute('aria-busy','true');
    const status = $('map-status');
    status.hidden = false;
    status.textContent = '載入界線與交易統計中…';
    try {
      const [geometry, pack, nationalData] = await Promise.all([
        load('boundaries.json'), load('data/atlas/'+encodeURIComponent(kind)+'.json'),
        national ? cityData(city) : null
      ]);
      if (token !== sequence) return;
      if (pack.kind !== kind) throw new Error('分類不符');
      const moved = city !== context?.city;
      if (moved) {
        const scopes = ['全台行政區','全台縣市'];
        if (!national) scopes.unshift('縣市內行政區');
        selectOptions('rank-scope',scopes);
        $('rank-search').value = '';
      }
      const changed = moved || month !== context?.month || kind !== context?.kind || size !== context?.size;
      context = next;
      all = Object.keys(pack.groups).map(id => {
        const [region,area] = id.split('|');
        return {id,city:region,area,...signal(atlasSeries(pack,id),month,size,meta.partialFrom)};
      });
      current = national ? {id:'全台灣|全區', city,area:district,
        ...signal(series(nationalData,district,kind),month,size,meta.partialFrom)}
        : all.find(a => a.city === city && a.area === district);
      drawMap(geometry.maps);
      drawRanks(changed);
      grid.hidden = false;
      status.hidden = true;
    } catch (error) {
      if (token !== sequence) return;
      console.error('地圖載入失敗',error);
      cache.clear();
      grid.hidden = true;
      const retry = element('button','重新載入');
      retry.onclick = () => renderAtlas(next);
      status.replaceChildren('地圖或排名資料讀取失敗。',retry);
    } finally {
      if (token === sequence) $('atlas').setAttribute('aria-busy','false');
    }
  }

  $('map-home').onclick = () => pick('全台灣','全區');
  $('map-city').onchange = () => pick($('map-city').value,'全區');
  $('rank-search').oninput = () => drawRanks();
  $('rank-mode').onchange = () => drawRanks();
  $('rank-scope').onchange = () => { $('rank-search').value = ''; drawRanks(); };
  $('rank-prev').onclick = () => { page--; drawRanks(false); };
  $('rank-next').onclick = () => { page++; drawRanks(false); };
  return {render:renderAtlas};
}

if (typeof module !== 'undefined') module.exports = {rankedAreas,atlasSeries};
