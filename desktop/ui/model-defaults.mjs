export function effortDefaults(entry,id) {
  const current=entry.models.find(model=>model.id===(id || entry.defaultModel));
  const efforts=Array.isArray(current?.efforts)?current.efforts:[];
  let defaultEffort='';
  if(!id || id===entry.defaultModel) defaultEffort=entry.defaultEffort || current?.defaultEffort || '';
  else if(entry.provider==='codex') {
    // An omitted effort inherits Codex's account/project config. The model's
    // recommended default is not necessarily the effective CLI setting.
    defaultEffort=efforts.includes(entry.defaultEffort)?entry.defaultEffort:'';
  } else defaultEffort=current?.defaultEffort || '';
  return {efforts,defaultEffort};
}
