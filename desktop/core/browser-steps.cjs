'use strict';

const actionNames={fill:'填写',click:'点击',assertText:'断言文字',assertCount:'断言数量'};
const browserStepActionLabel=action=>Object.hasOwn(actionNames,action)?actionNames[action]:'操作';

function parseExpectedCount(raw) {
  if(typeof raw==='number') return Number.isSafeInteger(raw) && raw>=0 ? (raw===0?0:raw) : null;
  if(typeof raw==='string') {
    const text=raw.trim();
    if(!/^\d+$/.test(text)) return null;
    const count=Number(text);
    return Number.isSafeInteger(count) && count>=0 ? count : null;
  }
  return null;
}

function checkedBrowserSteps(steps) {
  if(!Array.isArray(steps) || !steps.length || steps.length>24) throw new Error('请添加 1 至 24 个浏览器验收步骤。');
  return steps.map(step=>{
    if(!step || !['fill','click','assertText','assertCount'].includes(step.action)) throw new Error('浏览器步骤类型无效。');
    const {action,selector,value}=step;
    if(typeof selector!=='string' || !selector.trim() || selector.length>512 || /[\x00-\x1f]/.test(selector)) throw new Error('请填写有效的 CSS 选择器。');
    if(action==='click') return {action,selector:selector.trim()};
    if(action==='assertCount') {
      const count=parseExpectedCount(value);
      if(count===null) throw new Error('请填写非负安全整数的期望元素数量。');
      return {action,selector:selector.trim(),value:count};
    }
    if(typeof value!=='string' || value.length>2000 || (action==='assertText' && !value.trim())) throw new Error('请填写要输入或核对的文字。');
    return {action,selector:selector.trim(),value};
  });
}

module.exports={browserStepActionLabel,checkedBrowserSteps,parseExpectedCount};
