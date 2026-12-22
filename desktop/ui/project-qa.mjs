// Availability is a property of the current tool, not of the role's display name.
export function roleCapability(access,tool) {
  if(tool?.available===false) return '执行工具未连接';
  if(tool?.available!==true) return '执行工具能力待确认';
  if(tool.access && !tool.access.includes(access)) return '执行工具不支持此职位的文件权限';
  const files=access==='write'?'可修改文件':'只读';
  switch(tool.id) {
    case 'antigravity':
    case 'claude-code':
      return files+' · 无终端和浏览器执行权限';
    case 'codex':
      return files+' · 可用受限终端 · 浏览器需实测确认';
    case 'muse-web':
      return '人工交接 · 只读回执 · 无自动测试能力';
    default:
      return files+' · 终端和浏览器能力待确认';
  }
}

export function reviewRecommendation(verification) {
  const hint=verification?.recommendation;
  if(!hint || verification.error) return null;
  // Only an entry in this directory's current catalog may be selected.
  const script=hint.scriptId && !hint.projectHint
    ?verification.tests?.find(test=>test.id===hint.scriptId):undefined;
  if(!script && !hint.reason && !hint.projectHint && !hint.stack?.length) return null;
  return {...hint,script};
}
