'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const csv=require('node:readline');
const data=require('../public/finance-supply.json');
const districts=require('../districts.json');

test('官方資金與供給數據欄位、地區和期間完整',()=>{
  assert.ok(Object.keys(data.mortgage).length>=120);
  for(const [month,[amount,rate]] of Object.entries(data.mortgage)){
    assert.match(month,/^\d{4}-(0[1-9]|1[0-2])$/);
    assert.ok(Number.isFinite(amount)&&amount>=0&&Number.isFinite(rate)&&rate>=0);
  }
  assert.match(data.unsold.period,/^\d{4}Q[1-4]$/);
  assert.ok(Object.keys(data.unsold.values).length>=360);
  for(const city of Object.keys(districts)){
    assert.ok(Number.isInteger(data.unsold.values[city+'|全區']));
    for(const type of ['construction','use']) assert.ok(data[type][city+'|全區']);
  }
  assert.equal(Object.keys(districts).reduce((sum,city)=>sum+data.unsold.values[city+'|全區'],0),data.unsold.values['全台灣|全區']);
  for(const type of ['construction','use']){
    for(const rows of Object.values(data[type])) for(const [period,value] of Object.entries(rows)){
      assert.match(period,/^\d{4}Q[1-4]$/); assert.ok(Number.isInteger(value)&&value>=0);
    }
  }
  for(const type of ['mortgage','construction','use']) assert.match(data.sha256[type],/^[a-f0-9]{64}$/);
});
