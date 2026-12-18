'use strict';

// Shared by the renderer and the main process. Older records don't acquire
// any additional options merely by being read and saved again.
const strategyNames=Object.freeze({
  fixed:'固定顺序',economy:'经济优先',speed:'速度优先',quality:'质量优先',balanced:'均衡模式',
});
const minimumSamples=3;
const previewTypes=Object.freeze(['普通任务','只读任务','自动化','工作流','持续目标']);

function strategyOptions(input) {
  const options={};
  if(Object.hasOwn(input,'strategy')) {
    if(typeof input.strategy!=='string' || !Object.hasOwn(strategyNames,input.strategy))
      throw new Error('请选择有效的模型调度策略。');
    options.strategy=input.strategy;
  }
  for(const key of ['autoFailover','independentReview']) if(Object.hasOwn(input,key)) {
    if(typeof input[key]!=='boolean') throw new Error('请明确选择是否启用自动容灾和独立审查。');
    options[key]=input[key];
  }
  if(Object.hasOwn(input,'codexReservePercent')) {
    const reserve=input.codexReservePercent;
    if(!Number.isFinite(reserve) || reserve<0 || reserve>100)
      throw new Error('请输入 0 至 100 之间的 Codex 最低剩余额度保留百分比。');
    options.codexReservePercent=reserve;
  }
  return options;
}

module.exports={strategyOptions,strategyNames,minimumSamples,previewTypes};
