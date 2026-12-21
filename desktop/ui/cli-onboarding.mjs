export const onboardingTools=['codex','claude-code','antigravity'];

// A binary was found even when its login or protocol probe failed. In that
// case prefer fixing the current installation over suggesting a reinstall.
export function onboardingStep(tools,selected) {
  const candidates=onboardingTools.map(id=>tools.find(tool=>tool.id===id));
  const id=onboardingTools.includes(selected)?selected:
    candidates.find(tool=>tool?.available)?.id || candidates.find(tool=>tool?.path)?.id || onboardingTools[0];
  if(!tools.length) return {id,state:'detecting'};
  const tool=candidates[onboardingTools.indexOf(id)];
  if(tool?.available) return {id,state:'ready'};
  if(!tool?.path) return {id,state:'missing'};
  const canLogin=tool.canLogin ?? (!tool.external && id!=='claude-code');
  const needsLogin=/请先登录|未登录|未确认.{0,32}登录|需要登录|未认证|not logged in|login required|authentication required/i.test(tool.detail || '');
  return {id,state:canLogin && needsLogin?'login':'configure',detail:tool.detail || '',canLogin};
}
