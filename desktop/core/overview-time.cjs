'use strict';

const overviewRanges=['today','day','week'];
const dayMs=24*60*60*1000;

function overviewTimeBounds(range,now,weekStart) {
  if(range==='day') return {since:now-dayMs,through:now};
  const day=new Date(now);
  const since=range==='week'?(weekStart ?? new Date(day.getFullYear(),day.getMonth(),day.getDate()-6).getTime()):day.setHours(0,0,0,0);
  return {since,through:day.setHours(24,0,0,0)-1};
}

module.exports={overviewRanges,overviewTimeBounds};
