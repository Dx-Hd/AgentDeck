'use strict';

function scopeLiteralTargets(text) {
  const quote='(「[^」\\r\\n]*」|『[^』\\r\\n]*』|“[^”\\r\\n]*”|"[^"\\r\\n]*"|‘[^’\\r\\n]*’|\'[^\'\\r\\n]*\'|\\x60[^\\x60\\r\\n]*\\x60)';
  const uiPrefix='(?:界面|页面|弹窗|错误|报错|空状态|按钮|默认|占位|目标|显示)';
  const strongCopy=`${uiPrefix}?(?:提示文案|提示语|文案|标题|副标题|按钮文字|占位符)`;
  const uiCopy=`(?:${uiPrefix}(?:提示(?:文字|内容|信息)?|文本|文字|内容|消息|说明|标签|字样|话术|模板|返回值|输出)|(?:提示(?:文字|内容|信息)|标签|字样|话术|模板))`;
  const assignVerb='(?:修改为|更改为|替换为|更新为|设置为|调整为|变更为|显示为|展示为|呈现为|输出为|定为|赋值为|指定为|改为|改成|换成|换为|设为|写为|写成)';
  const assignPattern=new RegExp(`((?:(?:${strongCopy}|${uiCopy})\\s*${assignVerb}|${strongCopy}\\s*(?:是|为))\\s*)${quote}`,'gu');
  const roleOrRuleContext=/(?:职位|角色|岗位|人员|成员|同事|负责人|执行人|派活|指派|分配|权限|规则|约束|限制|要求|条件)/u;
  const adoptRule=/(?:按(?:照)?|根据|依照|依循|照着|参照|遵照|遵从|遵守|遵循)\s*(?:此|该|这|那|上述|前述|以上|上面|刚才|文案|标题|内容|提示|字面|文字|它|其)|依此|照此|以(?:此|该|这|那|上述|前述|以上|上面|刚才|文案|标题|内容|提示|字面|文字).{0,8}为准|(?:并|请|必须|应当|严格)\s*(?:严格)?(?:执行|遵守|遵循|遵照|遵从)(?=\s*[。！？；;，,]|\s*$)|(?:这|该|此).{0,8}(?:是|作为|当作)(?:权限|规则|要求|限制|约束)|(?:作为|当作).{0,6}(?:权限|规则|要求|限制|约束)|(?:这|该|此)(?:条|个|项)?(?:规则|权限|要求)|执行.{0,6}(?:规则|要求)/u;
  let scoped=text.replace(assignPattern,(match,lead,literal,index,source)=>{
    const clauseStart=Math.max(0,source.slice(0,index).search(/[^。！？；;，,\r\n]*$/u));
    if(roleOrRuleContext.test(source.slice(clauseStart,index+lead.length))) return match;
    if(adoptRule.test(source.slice(index+match.length))) return match;
    return lead+' '.repeat(literal.length);
  });
  const writeObjectPattern=/((?:把|将)\s*)(「[^」\r\n]*」|『[^』\r\n]*』|“[^”\r\n]*”|"[^"\r\n]*"|‘[^’\r\n]*’|'[^'\r\n]*'|\x60[^\x60\r\n]*\x60)(\s*(?:写入|写到|写进|填入|填充到|放进|放到|更新到|设置到)\s*(?:界面|页面|弹窗|按钮|提示(?:语|文案|文字|内容|信息)?|标题|副标题|文案|文本|说明|标签|占位符|模板|内容|字段))/gu;
  scoped=scoped.replace(writeObjectPattern,(match,lead,literal,tail,index,source)=>{
    const clauseStart=Math.max(0,source.slice(0,index).search(/[^。！？；;，,\r\n]*$/u));
    if(roleOrRuleContext.test(source.slice(clauseStart,index+lead.length)+tail)) return match;
    if(adoptRule.test(source.slice(index+match.length))) return match;
    return lead+' '.repeat(literal.length)+tail;
  });
  return scoped;
}

function visibleMentionText(text) {
  const withoutCode=String(text ?? '').replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60\n]*\x60/g,' ');
  return scopeLiteralTargets(withoutCode);
}

function extractRoleMentions(text,roles,{strict=false}={}) {
  const result=[];
  const visible=visibleMentionText(text);
  const sorted=roles.slice().sort((a,b)=>b.name.length-a.name.length);
  for(const match of visible.matchAll(/[@＠]([\p{L}\p{N}_-]+)/gu)) {
    if(match.index>0 && /[A-Za-z0-9_.+%-]/.test(visible[match.index-1])) continue;
    const role=sorted.find(r=>match[1].startsWith(r.name));
    if(!role) {
      if(strict) throw new Error('没有找到 @'+match[1].slice(0,24)+'。请从职位列表中选择。');
      continue;
    }
    if(!result.includes(role.id)) result.push(role.id);
  }
  return result;
}

module.exports={scopeLiteralTargets,visibleMentionText,extractRoleMentions};
