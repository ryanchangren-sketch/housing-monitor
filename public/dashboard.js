'use strict';

const $ = id => document.getElementById(id);
const cities = [
  '全台灣', '臺北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣', '苗栗縣',
  '臺中市', '彰化縣', '南投縣', '雲林縣', '嘉義市', '嘉義縣', '臺南市', '高雄市',
  '屏東縣', '宜蘭縣', '花蓮縣', '臺東縣', '澎湖縣', '金門縣', '連江縣'
];
const presets = [
  ['全台灣', '全區', '全台'], ['嘉義市', '全區', '嘉義市'], ['嘉義縣', '民雄鄉', '民雄'],
  ['嘉義縣', '太保市', '太保'], ['臺南市', '新營區', '新營']
];
const cached = new Map();
let meta;
let months;
let sequence = 0;

function fmt(value, digits = 0) {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-TW', {minimumFractionDigits: digits, maximumFractionDigits: digits});
}

function percent(value) {
  if (value === null) return '—';
  const rounded = Number(value.toFixed(1));
  return (rounded > 0 ? '+' : '') + fmt(rounded, 1) + '%';
}

function direction(value) {
  if (value === null || Number(value.toFixed(1)) === 0) return '';
  return value > 0 ? 'up' : 'down';
}

function selectOptions(id, values) {
  $(id).replaceChildren(...values.map(value => new Option(value, value)));
}

function populateDistricts() {
  const city = $('city').value;
  selectOptions('district', ['全區', ...(meta.districts[city] || [])]);
  $('district').disabled = city === '全台灣';
}

function pick(city, district) {
  $('city').value = city;
  populateDistricts();
  $('district').value = district;
  render();
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function regionButton([city, district, label]) {
  const button = element('button', label);
  button.addEventListener('click', () => pick(city, district));
  return button;
}

async function loadJSON(name) {
  const version = name === 'meta' ? '' : '?v=' + encodeURIComponent(meta.updated);
  const res = await fetch('data/' + encodeURIComponent(name) + '.json' + version,
    {cache: name === 'meta' ? 'no-store' : 'no-cache'});
  if (!res.ok) throw new Error(name + ' 資料讀取失敗');
  return res.json();
}

function cityData(city) {
  if (!cached.has(city)) {
    cached.set(city, loadJSON(city).catch(error => {
      cached.delete(city);
      throw error;
    }));
  }
  return cached.get(city);
}

function series(data, district, kind) {
  const rows = data[district + '|' + kind] || [];
  return new Map(rows.map(row => [row[0], row]));
}

function renderKpis(current, prior) {
  const priceChange = change(current, prior);
  const volumeChange = change(current, prior, 1);
  const comparison = (index, digits) => prior ? '去年同月 ' + fmt(prior[index], digits) : '去年同月無資料';
  const insufficient = current && prior && (current[1] < 10 || prior[1] < 10);
  const cards = [
    ['成交單價中位數', fmt(current?.[2], 2), '萬元／坪', comparison(2, 2)],
    ['成交件數', fmt(current?.[1]), '件', '年增率', volumeChange],
    ['成交總價中位數', fmt(current?.[3], 1), '萬元', comparison(3, 1)],
    ['單價年增率', percent(priceChange), '', insufficient ? '任一期少於 10 件' : '與去年同月相比']
  ];
  $('kpis').replaceChildren(...cards.map(([label, number, unit, context, rate], i) => {
    const tile = element('div', undefined, 'tile');
    const metric = element('div', undefined, 'metric');
    const trend = i === 3 ? direction(priceChange) : '';
    metric.append(element('span', number, 'value ' + trend), element('span', unit, 'unit'));
    const detail = element('div', context, 'context');
    if (rate !== undefined) detail.append(element('strong', percent(rate), direction(rate)));
    tile.append(element('h2', label), metric, detail);
    return tile;
  }));
}

let size = 3;
let report;
const periodLabel = month => shiftMonth(month, 1 - size) + ' 至 ' + month;
const percentage = n => Number.isFinite(n) ? fmt(n, 1) + '%' : '—';
const lightName = s => lights[s.level][0] + ' · ' + lights[s.level][1];

function badge(s, compact = false) {
  const [name, label, color] = lights[s.level];
  const node = element('span', compact ? label : name + '　' + label, 'badge');
  node.style.setProperty('--tone', color);
  node.title = s.reason || lightName(s);
  return node;
}

function marketMix(data, district, month) {
  const view = kind => volumeIn(series(data, district, kind), month, size);
  const all = view('全部住宅');
  const pre = view('預售屋');
  return month < meta.partialFrom && all && pre ? percentage(100 * pre / all) : '—';
}

function renderSignal(data, district, area, month, kind, s) {
  $('area-title').textContent = area + '  ·  ' + kind;
  $('span-label').textContent = periodLabel(month) + '　成交景氣燈號';
  $('monthly').textContent = month + '　單月統計';
  $('headline').replaceChildren(badge(s), element('span', s.trend, 'arrow'));
  $('spectrum').replaceChildren(...lights.slice(0,5).map(([,label,color],i) => {
    const marker = element('span', label);
    marker.style.setProperty('--tone',color);
    if (s.level === i) marker.className = 'active';
    return marker;
  }));
  $('meaning').textContent = s.reason || '前三年同期各 ' + s.past.map(n=>fmt(n)).join('、') + ' 件';
  $('ratio').textContent = percentage(s.ratio);
  $('base').textContent = s.normal ? '常態 ' + fmt(s.normal) + ' 件' : '常態未判定';
  $('count').textContent = s.count ? fmt(s.count) + ' 件' : '—';
  $('versus').textContent = s.past[0] ? '去年同期 ' + fmt(s.past[0]) + ' 件' : '去年同期缺月';
  for (const [id, value] of [['volume-rate',s.volume],['price-rate',s.price]]) {
    $(id).textContent = percent(value);
    $(id).className = direction(value);
  }
  $('state').textContent = s.state;
  for (const item of $('quadrants').children) item.classList.toggle('active', item.textContent === s.state);
  const mix = marketMix(data, district, month);
  const details = ['期間單價中位數 ' + (s.unit ? fmt(s.unit,2) + ' 萬／坪' : '—'),
    '當地全部住宅預售占比 ' + mix];
  if (kind === '全部住宅') {
    const existing = signal(series(data,district,'成屋合計'),month,size,meta.partialFrom);
    details.push('成屋單價年增 ' + percent(existing.price));
  }
  if (s.reason && size === 3 && month < meta.partialFrom) details.push('可切換近 6 個月查看');
  const changes = s.volume === null ? '' : s.volume >= 5 ? '成交量較去年同期增加' :
    s.volume <= -5 ? '成交量較去年同期減少' : '成交量與去年同期接近';
  const relative = ['明顯低於','低於','接近','高於','明顯高於'][s.level];
  const priorMix = marketMix(data, district, lastYear(month));
  if (mix !== '—' && priorMix !== '—') details[1] = '全部住宅預售占比 ' + priorMix + ' → ' + mix + '（去年同期至本期）';
  $('interpretation').textContent = s.reason
    ? '本期暫不判燈。四個比較期間每月皆需有揭露，且每期至少 30 件。'
    : changes + '，本期成交量' + relative + '過去三年同期的中位數。';
  $('mix').replaceChildren(...details.map(t => element('span',t)));
  $('band-note').textContent = '底部色帶為各月的近 ' + size + ' 個月燈號。移動指標或使用方向鍵查看。';
}

function renderComparison(datasets, month, kind, city, district) {
  $('comparison-period').textContent = periodLabel(month) + '　·　' + kind;
  $('compare').replaceChildren(...presets.slice(1).map(([region, area, label]) => {
    const row = element('tr');
    const link = regionButton([region, area, label]);
    if (region === city && area === district) link.setAttribute('aria-current', 'true');
    const name = element('td');
    name.append(link);
    row.append(name);
    const data = datasets.get(region);
    if (!data) {
      const message = element('td', '資料讀取失敗');
      message.colSpan = 4;
      row.append(message);
      return row;
    }
    const records = series(data, area, kind);
    const history = element('div',undefined,'mini');
    const captions = [];
    for (let i = -5; i <= 0; i++) {
      const m = shiftMonth(month,i);
      const item = signal(records,m,size,meta.partialFrom);
      const bar = element('i');
      bar.style.backgroundColor = lights[item.level][2];
      bar.title = m + ' ' + (item.reason || lightName(item));
      captions.push(bar.title);
      history.append(bar);
    }
    history.setAttribute('role','img');
    history.setAttribute('aria-label', captions.join('，'));
    const s = signal(records,month,size,meta.partialFrom);
    const lamp = element('td');
    lamp.append(badge(s,true),history);
    row.append(lamp);
    for (const [value,rate] of [[fmt(s.count),s.volume],[fmt(s.unit,2),s.price]]) {
      const cell = element('td',value);
      cell.append(element('small',percent(rate),direction(rate)));
      row.append(cell);
    }
    row.append(element('td',marketMix(data,area,month)));
    return row;
  }));
}

let monthlyText = '';
function renderMonthlyReport(records, area, month, kind) {
  const {current, previous, event} = buildMonthlyReport(records, month, size, meta.partialFrom);
  $('monthly-report-period').textContent = area + ' · ' + kind + ' · ' + periodLabel(month) + '（近 ' + size + ' 個月）';
  $('monthly-event').textContent = event.text;
  $('monthly-event').dataset.type = event.type;
  const items = [
    ['本期燈號', current.reason ? '灰燈 · ' + current.reason : lightName(current)],
    ['上期燈號', previous.reason ? '灰燈 · ' + previous.reason : lightName(previous)],
    ['成交件數', current.count === null ? '—' : fmt(current.count) + ' 件'],
    ['成交量常態比', percentage(current.ratio)],
    ['成交量年增', percent(current.volume)],
    ['期間單價年增', percent(current.price)],
    ['量價狀態', current.state]
  ];
  $('monthly-report-content').replaceChildren(...items.map(([label,value]) => {
    const item = element('div');
    item.append(element('span',label),element('strong',value));
    return item;
  }));
  monthlyText = [area + '房市月報', '住宅分類：' + kind, '統計期間：' + periodLabel(month),
    '燈號比較：' + event.text, ...items.map(([label,value]) => label + '：' + value),
    '官方資料發布日：' + meta.release, '來源：https://plvr.land.moi.gov.tw/DownloadOpenData',
    '注意：依本次發布資料回算，歷史數值可能因補登或修正變動。燈號反映成交熱度，並非房價預測。'].join('\n');
}
$('download-report').onclick = () => {
  const blob = new Blob(['\ufeff'+monthlyText],{type:'text/plain;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = '房市月報-' + $('month').value + '.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url),1000);
};

function showBacktest() {
  if (!report) return;
  const g = report.groups['全台 / ' + size];
  const f = g.four;
  $('model-choice').textContent = f.pairs ? '在四項指標都可用的 ' + f.pairs +
    ' 次比較中，成交量常態比平均相差 ' + fmt(f.heatMae,3) + ' 級，加入成交量年增、單價年增和預售量年增的加權模型相差 ' +
    fmt(f.compositeMae,3) + ' 級。燈號採成交量常態比，量價變化另外呈現。' : '';
  $('replay').textContent = report.from + ' 至 ' + report.through + '，全台近 ' + size +
    ' 個月模型共 ' + g.pairs + ' 次可比較，其中 ' + g.exact + ' 次同燈、' + g.withinOne +
    ' 次相差不超過一級。平均相差 ' + fmt(g.mae,2) + ' 級，固定使用綠燈則相差 ' +
    fmt(g.neutralMae,2) + ' 級。';
}

function setWindow(value) {
  size = Number(value);
  for (const item of document.querySelectorAll('[data-size]')) {
    item.setAttribute('aria-pressed', String(Number(item.dataset.size) === size));
  }
  $('map-window').value = String(size);
  showBacktest();
  if (meta) render();
}

for (const b of document.querySelectorAll('[data-size]')) {
  b.onclick = () => setWindow(b.dataset.size);
}
$('map-window').onchange = e => setWindow(e.target.value);

function showWarnings(city, district, current, month) {
  const warnings = [];
  const includesPre = !['新成屋', '中古／其他成屋', '成屋合計'].includes($('kind').value);
  if (includesPre && month >= '2021-07' && shiftMonth(month, -35-size) < '2021-07') {
    warnings.push('比較期間跨越 2021 年 7 月預售申報新制，成交結構可能改變。可切換成屋合計。');
  }
  if (meta.partialFrom && month >= meta.partialFrom) {
    warnings.push(meta.coverage);
    warnings.push('此月揭露尚未完整，件數及年增率仍會變動。');
    const kind = $('kind').value;
    if (month > meta.sources.at(-1).presale_end.slice(0, 7) && includesPre) {
      warnings.push(kind === '預售屋' ? '本月預售屋資料尚未公布。' : '預售屋尚未公布，當月彙總僅含已揭露的成屋。');
    }
  }
  if (meta.unassigned?.[city] && district !== '全區') {
    warnings.push(city + '部分案件缺少行政區，僅計入全市及全台統計。');
  }
  if (!current) warnings.push('選定月份沒有符合條件的揭露資料，無法判定實際成交量。');
  $('warning').textContent = warnings.join('　');
  $('warning').hidden = !warnings.length;
}

function showError(text) {
  $('error-text').textContent = text;
  $('error').hidden = false;
}

const atlas = createAtlas();
const finance = createFinance();

async function render() {
  const token = ++sequence;
  const city = $('city').value;
  const district = $('district').value;
  const month = $('month').value;
  const kind = $('kind').value;
  $('dashboard').setAttribute('aria-busy', 'true');
  atlas.render({city,district,month,kind,size,token});
  finance.render({city,district,month,token});
  const area = district === '全區' ? city : city + district;
  $('warning').textContent = '正在讀取' + area + ' ' + month + ' 的成交資料…';
  $('warning').hidden = false;
  $('error').hidden = true;
  Array.from($('shortcuts').children).forEach((button, i) => {
    const [region, area] = presets[i];
    button.setAttribute('aria-pressed', String(city === region && district === area));
  });
  const required = [...new Set([city, ...presets.slice(1).map(p => p[0])])];
  const results = await Promise.allSettled(required.map(cityData));
  if (token !== sequence) return;
  const data = new Map(required.map((place, i) => [place, results[i].value]));
  const missing = required.filter(place => !data.get(place));
  if (missing.length) showError('無法讀取' + missing.join('、') + '的成交資料。');
  const records = series(data.get(city) || {}, district, kind);
  const current = records.get(month);
  // Include two baseline months to show a decade at the recommended month.
  const availableMonths = [...months.slice(10, 12).map(lastYear), ...months];
  const end = availableMonths.indexOf(month);
  const windowMonths = availableMonths.slice(Math.max(0, end + 1 - Number($('range').value)), end + 1);
  $('period').textContent = windowMonths[0] + ' – ' + month;
  renderSignal(data.get(city) || {},district,area,month,kind,signal(records,month,size,meta.partialFrom));
  renderMonthlyReport(records, area, month, kind);
  renderKpis(current, records.get(lastYear(month)));
  renderComparison(data, month, kind, city, district);
  showWarnings(city, district, current, month);
  chartRows = windowMonths.map(date => ({date, values: records.get(date), heat: signal(records,date,size,meta.partialFrom)}));
  drawChart();
  $('dashboard').setAttribute('aria-busy', 'false');
}

async function init() {
  $('error').hidden = true;
  try {
    const loaded = await loadJSON('meta');
    if (!loaded.records || !loaded.districts || !loaded.months?.length) {
      throw new Error('官方資料尚未匯入');
    }
    meta = loaded;
    months = meta.months;
    const version = '?v=' + encodeURIComponent(meta.updated);
    $('csv').href = 'backtest.csv' + version;
    $('report').href = 'backtest.json' + version;
    fetch('backtest.json' + version).then(r => r.json()).then(result => {
      if (result.release !== meta.release || result.updated !== meta.updated) throw new Error('不同批次');
      report = result;
      showBacktest();
    }).catch(() => { $('replay').textContent = '本期回測摘要暫時無法讀取。'; });
    $('status').textContent = '內政部實價登錄　·　' + (meta.release ? meta.release + ' 發布' : '資料至 ' + meta.latest);
    $('quality').textContent = months[0] + ' 至 ' + months.at(-1) + '，全台共 ' + fmt(meta.records)
      + ' 筆符合條件的案件。' + (meta.coverage || '') + '為降低補登影響，預設顯示 ' + meta.recommendedMonth
      + '。趨勢圖可回溯至去年同期比較所用的基準月份。';
    const missing = Object.entries(meta.unassigned).map(([city, n]) => city + ' ' + fmt(n) + ' 件');
    $('district-note').textContent = '行政區優先採官方欄位或門牌所列區名。嘉義市與新竹市另以戶政司歷年路名比對，僅在路名對應單一區時推定歸屬。'
      + (missing.length ? '無法確認的案件僅計入縣市及全台，十年內共計' + missing.join('、') + '。' : '');
    selectOptions('city', cities);
    selectOptions('map-city', cities);
    selectOptions('month', [...months].reverse());
    $('month').value = months.includes(meta.recommendedMonth) ? meta.recommendedMonth : months.at(-1);
    for (const id of ['city', 'kind', 'month']) $(id).disabled = false;
    $('shortcuts').replaceChildren(...presets.map(regionButton));
    populateDistricts();
  } catch (error) {
    $('status').textContent = '尚無可用資料';
    $('dashboard').setAttribute('aria-busy', 'false');
    showError('無法載入實價登錄資料。請確認資料已匯入，並透過網站開啟此頁。');
    return;
  }
  await render();
}

let chartRows = [];
let selectedIndex;
const chart = $('chart');
const tooltip = $('tooltip');

function svgNode(tag, attrs, parent = chart) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  parent.append(el);
  return el;
}

function label(x, y, text, anchor = 'middle', className = '') {
  const node = svgNode('text', {x, y, 'text-anchor': anchor, class: className});
  node.textContent = text;
}

function scale(values, top, bottom, intervals, zero) {
  const min = zero ? 0 : Math.max(0, Math.min(...values));
  const max = Math.max(...values);
  const distance = max - min || Math.max(1, max * .1);
  const raw = distance / intervals;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].find(n => n * base >= raw) * base;
  const first = Math.max(0, Math.floor((min - (zero ? 0 : step * .14)) / step) * step);
  const last = Math.max(first + step, Math.ceil((max + step * .06) / step) * step);
  const y = value => bottom - (value - first) / (last - first) * (bottom - top);
  return {first, last, step, y};
}

function drawChart() {
  chart.replaceChildren();
  tooltip.hidden = true;
  selectedIndex = undefined;
  const width = $('plot').clientWidth;
  const height = $('plot').clientHeight;
  if (!width || !chartRows.length) return;
  chart.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  const priceOn = $('show-price').getAttribute('aria-pressed') === 'true';
  const volumeOn = $('show-volume').getAttribute('aria-pressed') === 'true';
  const rows = chartRows.filter(r => r.values);
  if (!rows.length) {
    label(width / 2, height / 2, '此期間無可用成交資料', 'middle', 'empty');
    chart.onpointermove = chart.onpointerdown = chart.onkeydown = null;
    return;
  }
  const volume = rows.map(r => r.values[1]);
  const prices = rows.map(r => r.values[2]);
  const left = volumeOn && Math.max(...volume) >= 1000 ? 49 : 39;
  const bottom = height - 48;
  const band = (width - left - 9) / chartRows.length;
  const x = i => left + band * (i + .5);
  const priceBase = volumeOn ? Math.round(bottom * .62) : bottom;
  const volumeTop = priceOn ? priceBase + 20 : 13;
  const priceScale = scale(prices, 13, priceBase, volumeOn ? 4 : 5, false);
  const volumeScale = scale(volume, volumeTop, bottom, priceOn ? 2 : 4, true);
  const grid = ({first, last, step, y}, isPrice) => {
    for (let i = 0; i <= Math.round((last - first) / step); i++) {
      const value = first + i * step;
      if (!isPrice && !Number.isInteger(value)) continue;
      const position = y(value);
      svgNode('line', {x1: left, x2: width - 6, y1: position, y2: position, class: 'grid'});
      const digits = isPrice && step % 1 ? (step * 10 % 1 ? 2 : 1) : 0;
      label(left - 9, position + 4, fmt(value, digits), 'end');
    }
  };
  if (volumeOn) {
    grid(volumeScale, false);
    const group = svgNode('g', {id: 'volume'});
    const barWidth = Math.min(48, band * .65);
    chartRows.forEach(({values}, i) => {
      if (!values) return;
      const top = volumeScale.y(values[1]);
      svgNode('rect', {x: x(i) - barWidth / 2, y: top, width: barWidth, height: bottom - top,
        class: 'bar', rx: Math.min(2, barWidth / 3)}, group);
    });
  }
  if (priceOn) {
    grid(priceScale, true);
    const gradient = svgNode('linearGradient', {id: 'fade', x1: '0', y1: '0', x2: '0', y2: '1'}, svgNode('defs', {}));
    svgNode('stop', {offset: '0%', 'stop-color': '#58decc', 'stop-opacity': '.19'}, gradient);
    svgNode('stop', {offset: '100%', 'stop-color': '#58decc', 'stop-opacity': '0'}, gradient);
    const group = svgNode('g', {id: 'price'});
    // Generate separate paths so a gap is never interpolated across missing months.
    let path = '';
    let start;
    chartRows.forEach(({values}, i) => {
      if (!values) return;
      if (!path) start = x(i);
      const point = priceScale.y(values[2]);
      path += (path ? ' L' : 'M') + x(i) + ' ' + point;
      if (!chartRows[i + 1]?.values) {
        const area = path + ' L' + x(i) + ' ' + priceBase + ' H' + start + ' Z';
        svgNode('path', {d: area, fill: 'url(#fade)'}, group);
        svgNode('path', {d: path, class: 'line'}, group);
        path = '';
      }
      if (chartRows.length <= 12 || !chartRows[i + 1]?.values || !chartRows[i - 1]?.values) {
        svgNode('circle', {cx: x(i), cy: point, r: 3, class: 'dot'}, group);
      }
    });
  }
  label(left - 9, bottom + 16, '燈號', 'end');
  chartRows.forEach(({heat}, i) => {
    svgNode('rect', {x: left + band * i, y: bottom + 7, width: Math.max(1,band - Math.min(1,band/6)),
      height: 11, rx: Math.min(band/5,1.5), fill: lights[heat.level][2], class: 'strip'});
  });
  const last = chartRows.length - 1;
  const labelCount = Math.min(last + 1, Math.max(2, Math.floor((width - left) / 75)));
  for (let j = 0; j < labelCount; j++) {
    const i = labelCount === 1 ? 0 : Math.round(j * last / (labelCount - 1));
    label(Math.max(left, Math.min(x(i), width - 24)), height - 6, chartRows[i].date);
  }
  const marker = svgNode('line', {y1: 8, y2: bottom, class: 'marker', visibility: 'hidden'});
  const hover = index => {
    selectedIndex = Math.max(0, Math.min(last, index));
    const {date, values, heat} = chartRows[selectedIndex];
    const position = x(selectedIndex);
    marker.setAttribute('visibility', 'visible');
    marker.setAttribute('x1', position);
    marker.setAttribute('x2', position);
    const lines = [date, heat.reason || lightName(heat) + '　' + heat.trend];
    if (heat.ratio !== null) lines.push('常態比　' + percentage(heat.ratio));
    if (!values) lines.push('無可用資料');
    if (values && priceOn) lines.push('單價　' + fmt(values[2], 2) + ' 萬元／坪');
    if (values && volumeOn) lines.push('成交　' + fmt(values[1]) + ' 件');
    tooltip.textContent = lines.join('\n');
    tooltip.hidden = false;
    const tooltipWidth = tooltip.offsetWidth;
    const offset = position + tooltipWidth + 16 > width ? -tooltipWidth - 12 : 12;
    tooltip.style.left = Math.max(0, position + offset) + 'px';
  };
  const clear = () => {
    tooltip.hidden = true;
    marker.setAttribute('visibility', 'hidden');
    selectedIndex = undefined;
  };
  chart.onpointermove = chart.onpointerdown = event => {
    const offset = event.clientX - chart.getBoundingClientRect().left;
    hover(Math.floor((offset - left) / band));
  };
  chart.onpointerleave = event => { if (event.pointerType !== 'touch') clear(); };
  chart.onblur = clear;
  chart.onkeydown = event => {
    if (event.key === 'Escape') clear();
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    hover(selectedIndex === undefined ? last : selectedIndex + (event.key === 'ArrowRight' ? 1 : -1));
  };
}

for (const id of ['show-price', 'show-volume']) {
  const button = $(id);
  const other = $(id === 'show-price' ? 'show-volume' : 'show-price');
  button.onclick = () => {
    const active = button.getAttribute('aria-pressed') === 'true';
    button.setAttribute('aria-pressed', String(!active));
    if (active) other.setAttribute('aria-pressed', 'true');
    drawChart();
  };
}
$('city').onchange = () => {
  populateDistricts();
  render();
};
for (const id of ['district', 'month', 'kind', 'range']) {
  $(id).onchange = () => { if (meta) render(); };
}
$('info-link').onclick = () => { $('method').open = true; };
$('retry').onclick = () => meta ? render() : init();
new ResizeObserver(drawChart).observe($('plot'));
init();
