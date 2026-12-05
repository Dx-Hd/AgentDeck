'use strict';

class CodexWorkspaceRoutingError extends Error {}

const antigravityEmpty = 'Antigravity 已结束，但未返回文本答复。';
const antigravityEmptyAfterDenial = antigravityEmpty + '本轮观察到权限拒绝，具体操作及其与空正文的关系未确认。可在工作台的「项目验证」中运行项目测试并查看回执。';

class AntigravityEmptyAfterDenial extends Error {
  constructor(sessionId, model, effort) {
    super(antigravityEmptyAfterDenial);
    this.sessionId=sessionId;
    this.model=model;
    this.effort=effort;
  }
}

function providerFailure(error,{allowQuota=true}={}) {
  const message=String(error?.message || error || '请求未完成').slice(0,3000);
  if(/Antigravity 要求完成账号验证|(?:^|\n)\s*⚠[\uFE0E\uFE0F]?\s*Verification Required[.!]?\s*$/iu.test(message)) {
    return {kind:'verification',title:'Antigravity 要求账号验证',hint:'打开 Antigravity 官方 CLI 查看验证提示，完成后只重试这个职位。'};
  }
  if(/user location|detected location|location.{0,60}(?:eligible|supported)|地区(?:不支持|资格)|地域限制/i.test(message)) {
    return {kind:'region',title:'服务端拒绝了本次请求的地区资格',hint:'检查 CLI 实际使用的网络出口与账号资格。切换线路后先到「工具连接」实测，再重试这一步。'};
  }
  if(/(?:\b401\b|UNAUTHENTICATED|not logged in|login required|authentication required|token.{0,25}(?:expired|invalid)|请先登录|未登录)/i.test(message)) {
    return {kind:'login',title:'需要重新确认登录',hint:'在「工具连接」打开对应 CLI 的官方登录，完成后重新实测。'};
  }
  if(allowQuota && /\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit|额度|配额/i.test(message)) {
    return {kind:'quota',title:'当前账号或模型的额度受限',hint:'根据服务返回的额度说明等待恢复，或选择账号内其他可用模型后实测。'};
  }
  if(/(?:model|模型).{0,70}(?:not found|unsupported|unavailable|unknown|不存在|不可用|不支持)|unknown model|invalid model|当前账户没有模型/i.test(message)) {
    return {kind:'model',title:'当前模型不可用',hint:'刷新本机模型目录，选择账号实际可用的模型后再试。'};
  }
  if(/CONNECTION_CHECK_TIMEOUT|timed?\s*out|timeout|超时|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|TLS|certificate|network|网络连接/i.test(message)) {
    return {kind:'network',title:'连接未能完成',hint:'确认当前网络和代理分流能供该 CLI 使用，再重新实测。'};
  }
  if(/找不到.*CLI|未找到.*CLI|CLI 路径|ENOENT/i.test(message)) {
    return {kind:'cli',title:'CLI 尚未就绪',hint:'选择本机官方 CLI 程序，重新检测后再试。'};
  }
  if(message===antigravityEmpty || message===antigravityEmptyAfterDenial) {
    return {kind:'empty',title:'Antigravity 未返回正文',hint:'可以重试当前步骤，也可以换模型继续。'};
  }
  if(message==='Codex 已结束，但未返回最终答复。' || message==='工具没有返回有效正文。') {
    return {kind:'empty',title:'工具未返回最终答复',hint:'可以重试当前步骤，也可以换模型继续。'};
  }
  return {kind:'other',title:'请求未完成',hint:'展开服务返回的信息核对原因，处理后可重新实测或重试当前步骤。'};
}

module.exports={providerFailure,CodexWorkspaceRoutingError,antigravityEmpty,antigravityEmptyAfterDenial,AntigravityEmptyAfterDenial};
