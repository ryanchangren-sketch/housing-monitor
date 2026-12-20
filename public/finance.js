'use strict';
function createFinance() {
  let cached;
  async function load() {
    if (!cached) cached = fetch('finance-supply.json?v=' + encodeURIComponent(meta.updated), {cache:'no-cache'})
      .then(r => {if (!r.ok) throw Error('載入失敗'); return r.json();})
      .catch(e => {cached = null; throw e;});
    return cached;
  }
  function quarterEnd(period) {
    return period.slice(0,4) + '-' + String(Number(period.slice(5))*3).padStart(2,'0');
  }
  async function render({city,district,month,token}) {
    const status = $('finance-status');
    status.textContent = '正在讀取官方統計…';
    $('finance-cards').replaceChildren();
    try {
      const data = await load();
      if (token !== sequence) return;
      const key = city+'|'+district;
      const months = Object.keys(data.mortgage).filter(m=>m<=month).sort();
      const m = months.at(-1);
      const regional = (series) => {
        const periods = Object.keys(series['全台灣|全區'] || {}).filter(q=>quarterEnd(q)<=month).sort();
        const last = periods.at(-1);
        return [last, last ? series[key]?.[last] ?? null : null];
      };
      const [cp,cv] = regional(data.construction);
      const [up,uv] = regional(data.use);
      const unsold = quarterEnd(data.unsold.period) <= month ? data.unsold.values[key] : null;
      const cards = [
        ['購屋貸款利率', m ? fmt(data.mortgage[m][1],3)+'%' : '—', '全國 · '+(m||'無資料')],
        ['新增購屋貸款', m ? fmt(data.mortgage[m][0]/100,2)+' 億元' : '—', '五大銀行 · '+(m||'無資料')],
        ['建造執照住宅宅數', cv == null ? '—' : fmt(cv)+' 宅', cp ? cp + (cv == null ? ' · 區域未公布' : '') : '無資料'],
        ['使用執照住宅宅數', uv == null ? '—' : fmt(uv)+' 宅', up ? up + (uv == null ? ' · 區域未公布' : '') : '無資料'],
        ['待售新成屋', unsold == null ? '—' : fmt(unsold)+' 宅', unsold == null ? '所選期間或區域無資料' : data.unsold.period]
      ];
      $('finance-period').textContent = (district === '全區' ? city : city + district) + ' · 截至 ' + month + ' · 資料取得 ' + data.updated.slice(0,10);
      $('finance-cards').replaceChildren(...cards.map(([name,value,period])=>{
        const card = element('div',undefined,'finance-card');
        card.append(element('h3',name),element('strong',value),element('small',period));return card;
      }));
      status.textContent = '';
    } catch(e) {
      if (token !== sequence) return;
      status.textContent = '資金與供給資料暫時無法讀取。';
    }
  }
  return {render};
}
