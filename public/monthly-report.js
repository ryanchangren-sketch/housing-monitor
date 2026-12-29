'use strict';

// Reports are computed from the same unrounded observations as the dashboard.
function buildMonthlyReport(rows, month, size, partialFrom) {
  const current = signal(rows, month, size, partialFrom);
  const previous = signal(rows, shiftMonth(month, -1), size, partialFrom);
  return makeMonthlyEvent(current, previous, lights);
}

if (typeof module !== 'undefined') {
  const {signal, shiftMonth, lights} = require('./metrics.js');
  module.exports = {buildMonthlyReport: (rows, month, size, partialFrom) => {
    // Node.js tests supply the same metrics functions as the browser globals.
    const current = signal(rows, month, size, partialFrom);
    const previous = signal(rows, shiftMonth(month,-1), size, partialFrom);
    return makeMonthlyEvent(current, previous, lights);
  }, makeMonthlyEvent};
}

function makeMonthlyEvent(current, previous, palette) {
  if (current.level === 5) return {current, previous, event:{type:'unavailable',text:'本期無法判燈，' + current.reason + '。'}};
  if (previous.level === 5) return {current, previous, event:{type:'unavailable',text:'上期無法判燈，無法比較燈號變化。'}};
  if (current.level === previous.level) return {current, previous, event:{type:'steady',text:'燈號維持' + palette[current.level][0] + '。'}};
  return {current, previous, event:{type:'change',text:'燈號由' + palette[previous.level][0] + '轉為' + palette[current.level][0] + '。'}};
}
