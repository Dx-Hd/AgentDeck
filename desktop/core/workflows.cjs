'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {randomUUID}=require('node:crypto');
const {normalizeAcceptance}=require('./delivery-check.cjs');
const {acceptanceFor}=require('./delivery-remediation.cjs');
const {restrictedGoal}=require('./experience-context.cjs');
const {within}=require('./workspace.cjs');

const storageKey='workflowsV1';
const parameters=[
  {id:'project',label:'项目目录',required:false,automatic:true},
  {id:'date',label:'本地日期',required:false,automatic:true},
  {id:'filename',label:'文件名',required:true,automatic:false},
];
const executableKinds=new Set(['work','review','continue','summary']);
const links=['parentStepId','resumeFromStepId','returnFromStepId','originStepId'];
const rewriteGoal='【原分工涉及来源经验，请重新填写本步骤目标】';
const slotsPattern=/\{\{\{(project|date|filename)\}\}\}|\{\{(project|date|filename)\}\}/g;
const plain=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const copy=value=>structuredClone(value);

function field(value,label,max) {
  if(typeof value!=='string' || !value.trim() || value.trim().length>max || value.includes('\0')) throw new Error(label+'须为 1 至 '+max+' 字。');
  return value.trim();
}

function templateKeys(text) {
  const keys=new Set();
  for(const match of text.matchAll(slotsPattern)) if(match[2]) keys.add(match[2]);
  return keys;
}

function portable(text) {
  // The project placeholder is the only absolute local path stored in a recipe.
  const rest=text.replaceAll('{{project}}','PROJECT');
  // A root-relative URL such as /api/orders is valid task text. File targets use normalizeAcceptance.
  const driveOrFileUrl=/(?:file:\/\/|(?<![a-z0-9])[a-z]:[\\/])/i;
  const networkShare=/(?<![a-z0-9.:/])(?:\\\\|\/\/)[^\\/\s<>:"|?*]+[\\/][^\\/\s<>:"|?*]+/i;
  const homeOrSystem=/(?:(?<![a-z0-9.:/])\/(?:home|users|private|tmp|mnt|volumes|root|etc)\/|(?:^|[^\w.~:])~[\\/]|%USERPROFILE%[\\/]|\$HOME[\\/])/i;
  const parentDirectory=/(?:^|[\\/\s(=`"'「])\.\.[\\/]/;
  if([driveOrFileUrl,networkShare,homeOrSystem,parentDirectory].some(pattern=>pattern.test(rest))) {
    throw new Error('工作流含当前项目以外的路径或上级目录。请使用项目相对路径或 {{project}}。');
  }
  return text;
}

function escapePattern(value) {return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}

function sourceText(thread,run,parameterize) {
  const project=thread.project.replace(/[\\/]$/,'');
  // Match the original directory itself or a child, never a sibling with the same prefix.
  const paths=[pathToFileURL(thread.project).href.replace(/\/$/,''),project].filter(Boolean)
    .map(item=>item.split(/[\\/]/).map(escapePattern).join('[\\\\/]'));
  const root=new RegExp('(?:'+paths.join('|')+')(?=$|[\\\\/\\s,;:!?，。；、）”」\\)\\]`"\']|\\.(?:$|\\s))',process.platform==='win32'?'gi':'g');
  const oldFile=acceptanceFor(run)?.path?.split(/[\\/]/).at(-1);
  const oldIds=[...new Set(run.steps.map(step=>step.sessionId).filter(id=>typeof id==='string' && id))]
    .map(id=>new RegExp('(?<![a-zA-Z0-9_-])'+escapePattern(id)+'(?![a-zA-Z0-9_-])','g'));
  const outputs=[...new Set(run.steps.map(step=>step.output).filter(body=>typeof body==='string' && body.length>=12 && body!==run.prompt))];
  return (value,generated=false)=>{
    let text=value;
    if(generated) for(const output of outputs) if(text.includes(output)) text=text.replaceAll(output,'本轮上游交付');
    for(const session of oldIds) text=text.replace(session,'当前会话');
    text=text.replace(root,'{{project}}');
    if(parameterize.filename!==false && oldFile && !oldFile.includes('{{')) {
      const leaf=new RegExp('(?<![a-zA-Z0-9_.-])'+escapePattern(oldFile)+'(?![a-zA-Z0-9_.-])','g');
      text=text.replace(leaf,'{{filename}}');
    }
    if(parameterize.date!==false) text=text.replace(/(?<!\d)\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?!\d)/g,'{{date}}');
    return text;
  };
}

function selectedSteps(run) {
  const originals=run.steps.filter(step=>!step.deliveryRemediation && !step.repairOfStepId);
  let selected=originals.filter(step=>executableKinds.has(step.kind));
  if(!selected.length) selected=originals.filter(step=>step.kind==='plan').slice(0,1);
  if(!selected.length) throw new Error('原任务没有可保存的已完成步骤。');
  return selected;
}

// A portable workflow has no entitlement to the generator's original
// experience. Never store a masked instruction as an executable goal.
function restrictedSteps(store,recipe,archives=new Map()) {
  if(!recipe.source || recipe.packId) return [];
  const {threadId,runId}=recipe.source;
  if(!archives.has(threadId)) archives.set(threadId,
    store.threads.cold?.has(threadId)?store.readArchivedThread(threadId):store.threads.get(threadId));
  const thread=archives.get(threadId);
  const run=thread?.runs.find(item=>item.id===runId);
  if(!run) return [];
  const selected=selectedSteps(run);
  const transforms=[],blocked=[];
  for(const [i,step] of selected.entries()) {
    if(!restrictedGoal(store.projectExperience,thread,run,step)) continue;
    const goal=recipe.steps[i]?.goal;
    if(!transforms.length) {
      for(const date of [false,true]) for(const filename of [false,true])
        transforms.push(sourceText(thread,run,{date,filename}));
    }
    // Old captures can have date and filename parameters independently
    // enabled. Reject unchanged generated text, including a stale preview.
    if(!goal || goal.includes(rewriteGoal) || goal===step.goal || restrictedGoal(store.projectExperience,thread,run,step,[],goal) ||
       transforms.some(transform=>transform(step.goal,true)===goal))
      blocked.push(i);
  }
  return blocked;
}

function sourceWarning(blocked) {
  return '第 '+blocked.map(i=>i+1).join('、')+' 步涉及来源经验。请打开来源对话，选择「保存为流程」，重新填写这些步骤的目标。';
}

function checkSourceGoals(store,recipe) {
  const blocked=restrictedSteps(store,recipe);
  if(blocked.length) throw new Error(sourceWarning(blocked));
}

function sourceSteps(run,transform,restricted) {
  const selected=selectedSteps(run);
  const nodes=new Map(run.steps.map(step=>[step.id,step]));
  const slots=new Map(selected.map((step,i)=>[step.id,'step-'+(i+1)]));
  function ancestors(id,trail) {
    if(slots.has(id)) return [slots.get(id)];
    const node=nodes.get(id);
    if(!node || trail.has(id)) throw new Error('原任务的步骤依赖不完整，无法保存工作流。');
    const seen=new Set(trail).add(id);
    return (node.dependsOn || []).flatMap(parent=>ancestors(parent,seen));
  }
  return selected.map(step=>{
    const kind=step.kind==='plan'?'work':step.kind;
    const deps=(step.dependsOn || []).flatMap(id=>ancestors(id,new Set()));
    const def={id:slots.get(step.id),roleId:step.roleId,roleName:step.roleName,kind,access:step.access==='write' && !run.reviewOnly && ['work','continue'].includes(kind)?'write':'read',
      goal:restricted.has(step)?rewriteGoal:field(transform(step.kind==='plan'?run.prompt:step.goal,step.goal!==run.prompt),'步骤任务',24000),dependsOn:[...new Set(deps)]};
    if(['delegation','review','return'].includes(step.relation)) def.relation=step.relation;
    for(const key of links) {
      if(!step[key]) continue;
      if(slots.has(step[key])) def[key]=slots.get(step[key]);
      else if(key==='returnFromStepId') {
        const upstream=ancestors(step[key],new Set());
        if(upstream.length===1) def[key]=upstream[0];
      }
    }
    return def;
  });
}

function templateAcceptance(input) {
  if(input==null) return null;
  if(!plain(input)) throw new Error('工作流验收条件无效。');
  for(const key of ['path','contains','replyContains']) {
    if(typeof input[key]==='string') {templateKeys(input[key]);portable(input[key]);}
  }
  if(typeof input.path==='string' && templateKeys(input.path).has('project')) throw new Error('验收文件须使用项目相对路径，不能包含 {{project}}。');
  return normalizeAcceptance(input);
}

function portableRecipe(value) {
  if(!Array.isArray(value.steps) || !value.steps.length || value.steps.length>40) throw new Error('包内流程需要 1 至 40 个步骤。');
  const nodeKey=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
  const steps=value.steps.map(item=>{
    if(!plain(item) || Object.keys(item).some(key=>!['id','kind','roleId','roleName','access','goal','dependsOn','relation',...links].includes(key)) ||
       typeof item.id!=='string' || !nodeKey.test(item.id) || typeof item.roleId!=='string' || !/^[A-Za-z][A-Za-z0-9_-]{0,95}$/.test(item.roleId) || !Array.isArray(item.dependsOn) ||
       item.dependsOn.length>40 || item.dependsOn.some(id=>typeof id!=='string' || !nodeKey.test(id))) throw new Error('包内流程的职位或步骤 ID 无效。');
    if(['review','summary'].includes(item.kind) && item.access!=='read') throw new Error('审核和汇总步骤应为只读。');
    const def={id:item.id,roleId:item.roleId,roleName:field(item.roleName || item.roleId,'职位名称',80),kind:item.kind,access:item.access,
      goal:portable(field(item.goal,'步骤任务',24000)),dependsOn:[...item.dependsOn]};
    if(item.relation!==undefined) {
      if(!['delegation','review','return'].includes(item.relation)) throw new Error('包内流程的交接类型无效。');
      def.relation=item.relation;
    }
    for(const key of links) if(item[key]!==undefined) {
      if(typeof item[key]!=='string' || !nodeKey.test(item[key])) throw new Error('包内流程的交接 ID 无效。');
      def[key]=item[key];
    }
    return def;
  });
  requireGraph(steps);
  return {name:portable(field(value.name,'流程名称',100)),text:portable(field(value.text,'原始请求',24000)),steps,acceptance:templateAcceptance(value.acceptance)};
}

function collectParameters(recipe) {
  const fields=[recipe.name,recipe.text,...recipe.steps.map(step=>step.goal)];
  if(recipe.acceptance) fields.push(recipe.acceptance.path,recipe.acceptance.contains,recipe.acceptance.replyContains || '');
  const used=new Set();
  for(const text of fields) for(const key of templateKeys(text)) used.add(key);
  return parameters.filter(param=>used.has(param.id)).map(param=>({...param}));
}

function requireGraph(steps) {
  const seen=new Set();
  if(!Array.isArray(steps) || !steps.length) throw new Error('工作流没有可执行步骤。');
  for(const step of steps) {
    if(!plain(step) || !step.id || seen.has(step.id) || !step.roleId || !executableKinds.has(step.kind) ||
      !['read','write'].includes(step.access) || !Array.isArray(step.dependsOn) || step.dependsOn.some(id=>!seen.has(id))) throw new Error('工作流职位或步骤依赖无效。');
    for(const key of links) if(step[key] && !seen.has(step[key])) throw new Error('工作流的交接步骤无效。');
    field(step.goal,'步骤任务',24000);seen.add(step.id);
  }
}

function currentRoles(store,steps,project) {
  const projectRoles=store.projectRoles(project);
  for(const step of steps) {
    const role=projectRoles.find(item=>item.id===step.roleId);
    if(!role) throw new Error('工作流职位「'+(step.roleName || step.roleId)+'」已不存在。');
    if(role.enabled===false) throw new Error('工作流职位「'+role.name+'」已停用。');
  }
  const roles=store.rolesForRun(undefined,project);
  const ids=new Set(steps.map(step=>step.roleId));
  const participants=roles.filter(role=>ids.has(role.id));
  const adapters=store.settings.get('cliAdaptersV1') || [];
  for(const step of steps) {
    const role=participants.find(item=>item.id===step.roleId);
    const adapter=adapters.find(item=>item.id===role.provider);
    const access=step.access==='write' && role.access==='write'?'write':'read';
    if(adapter && !adapter.access.includes(access)) throw new Error('职位「'+role.name+'」的 CLI 无法执行本步骤要求的'+(access==='read'?'只读':'写入')+'权限。');
  }
  return participants;
}

function projectDirectory(project) {
  if(typeof project!=='string' || !path.isAbsolute(project)) throw new Error('运行工作流前请选择本机项目文件夹。');
  try {
    const root=fs.realpathSync(project);
    if(fs.statSync(root).isDirectory()) return root;
  } catch { /* report the same action for missing or inaccessible directories */ }
  throw new Error('工作流的项目文件夹不存在或无法打开。');
}

function localDate(at) {
  const date=new Date(at ?? Date.now());
  if(!Number.isFinite(date.getTime())) throw new Error('工作流的本地日期无效。');
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}

function fileValue(value) {
  if(typeof value!=='string' || !value.trim()) throw new Error('请填写工作流参数「文件名」。');
  if(value.length>255 || value.trim()!==value || /[\\/{}\x7f]/.test(value) ||
     /^(?:conin\$|conout\$|(?:com|lpt)[¹²³])(?:\.|$)/i.test(value)) throw new Error('文件名必须是当前项目内的单个普通文件名，不能包含目录。');
  try {normalizeAcceptance({path:value});} catch {throw new Error('文件名无效，请使用当前项目内的普通文件名。');}
  return value;
}

function checkFileLocation(root,relative) {
  if(!relative) return;
  // Resolve each existing ancestor. A missing leaf is valid, a dangling or escaping link is not.
  let current=root;
  for(const segment of relative.split('/')) {
    current=path.join(current,segment);
    try {fs.lstatSync(current);}
    catch(error) {if(error.code==='ENOENT') return;throw new Error('工作流验收路径无法读取。');}
    let real;
    try {real=fs.realpathSync(current);} catch {throw new Error('工作流验收路径的链接无效。');}
    if(!within(root,real)) throw new Error('工作流验收路径指向当前项目之外。');
  }
}

class Workflows {
  constructor({store,onChange=()=>{}}) {this.store=store;this.onChange=onChange;this.sourceChecks=new WeakMap();}
  local() {return copy(this.store.settings.get(storageKey) || []);}
  checkedLocal(id) {
    const recipe=this.store.settings.get(storageKey)?.find(item=>item.id===id);
    if(!recipe) return;
    checkSourceGoals(this.store,recipe);
    return copy(recipe);
  }
  snapshot() {
    const bundled=(this.packs?.content('workflows') || []).map(flow=>({...flow,parameters:collectParameters(flow)}));
    // The hot UI path caches only blocked indexes per saved object and
    // source revision. Never keep an archive body or use this cache to run.
    const archives=new Map();
    const local=(this.store.settings.get(storageKey) || []).map(recipe=>{
      if(!recipe.source) return recipe;
      const revision=this.store.journal?.known.get(recipe.source.threadId);
      let view=this.sourceChecks.get(recipe);
      if(!view || view.revision!==revision) {
        try {
          const blocked=restrictedSteps(this.store,recipe,archives);
          view={revision,blocked,warning:blocked.length?sourceWarning(blocked):''};
          this.sourceChecks.set(recipe,view);
        } catch {
          view={blocked:recipe.steps.map((_,i)=>i),warning:'暂时无法核对流程来源。请重开工作台后核对来源对话。'};
        }
      }
      if(!view.warning) return recipe;
      return {...recipe,block:view.warning,packIssues:[view.warning],
        steps:recipe.steps.map((step,i)=>view.blocked.includes(i)?{...step,goal:rewriteGoal}:step)};
    });
    return [...copy(local),...bundled];
  }
  preview({threadId,runId,parameterize={}}={}) {
    const thread=this.store.threads.get(threadId);
    const run=thread?.runs.find(item=>item.id===runId);
    if(!run) throw new Error('找不到工作流的来源任务。');
    const spec=normalizeAcceptance(acceptanceFor(run));
    if(run.proposalId || run.namedDraft || run.workflow || (run.source && !['plugin','automation'].includes(run.source.kind)) || run.state!=='completed' || !run.steps.length ||
       run.steps.some(s=>s.state!=='completed') || (spec && run.deliveryChecks?.at(-1)?.state!=='passed')) {
      throw new Error('请选择已成功完成并通过验收的对话或自动化任务。');
    }
    if(!plain(parameterize) || Object.entries(parameterize).some(([key,val])=>!['filename','date'].includes(key) || typeof val!=='boolean')) throw new Error('工作流的参数提取设置无效。');
    const restricted=new Set(selectedSteps(run).filter(step=>restrictedGoal(this.store.projectExperience,thread,run,step)));
    const draft=options=>{
      // Only retained fields enter the recipe. Omitted source assignments
      // may contain local paths that should never be shown or copied.
      const normalize=sourceText(thread,run,options);
      const transform=(value,generated)=>portable(normalize(value,generated));
      const text=field(transform(run.prompt),'原始请求',24000),steps=sourceSteps(run,transform,restricted);
      const acceptance=spec?templateAcceptance({...spec,path:transform(spec.path),contains:transform(spec.contains || ''),
        ...(spec.replyContains?{replyContains:transform(spec.replyContains)}:{})}):null;
      return {text,steps,acceptance};
    };
    const {text,steps,acceptance}=draft(parameterize);
    requireGraph(steps);
    const name=text.replace(/[\r\n]+/g,' ').replace(slotsPattern,(_,literal,key)=>literal?'{{'+literal+'}}':parameters.find(p=>p.id===key).label).slice(0,60);
    const recipe={source:{threadId,runId},name,text,steps,acceptance};
    const literal=draft({date:false,filename:false});
    return {...recipe,parameters:collectParameters(recipe),literalDraft:{...literal,steps:literal.steps.map(({id,goal})=>({id,goal}))}};
  }
  save(input={}) {
    const source=input.source || input;
    const original=this.preview({...source,parameterize:input.parameterize});
    const recipe={source:original.source,name:portable(field(input.name ?? original.name,'工作流名称',100)),text:portable(field(input.text ?? original.text,'原始请求',24000)),
      steps:original.steps,acceptance:original.acceptance};
    if(input.steps!==undefined) {
      if(!Array.isArray(input.steps) || input.steps.length!==original.steps.length) throw new Error('工作流的步骤数量必须与来源一致。');
      recipe.steps=original.steps.map((step,i)=>{
        const edit=input.steps[i];
        if(!plain(edit) || edit.id!==step.id || ['roleId','kind','access','relation',...links].some(k=>edit[k]!==undefined && edit[k]!==step[k]) ||
           (edit.dependsOn!==undefined && JSON.stringify(edit.dependsOn)!==JSON.stringify(step.dependsOn))) throw new Error('职位、权限与步骤依赖必须与来源一致。');
        return {...step,goal:portable(field(edit.goal ?? step.goal,'步骤任务',24000))};
      });
    }
    checkSourceGoals(this.store,recipe);
    if(Object.hasOwn(input,'acceptance')) recipe.acceptance=templateAcceptance(input.acceptance);
    recipe.parameters=collectParameters(recipe);
    const saved={...recipe,id:randomUUID(),createdAt:Date.now()};
    this.store.set(storageKey,[saved,...this.local()]);this.onChange();
    return copy(saved);
  }
  resolve({id,values={}}={},{project,at}={}) {
    const recipe=this.checkedLocal(id) || this.packs?.content('workflows').find(item=>item.id===id);
    if(!recipe) throw new Error('工作流不存在，可能已被删除。');
    if(recipe.packId) this.packs.assertUsable(recipe.packId);
    const root=projectDirectory(project);
    requireGraph(recipe.steps);
    const roles=currentRoles(this.store,recipe.steps,root);
    const used=collectParameters(recipe);
    if(!plain(values) || Object.keys(values).some(key=>key!=='filename' || !used.some(p=>p.id===key))) throw new Error('传入了无效的工作流参数。');
    const replacements={project:root,date:localDate(at)};
    if(used.some(p=>p.id==='filename')) replacements.filename=fileValue(values.filename);
    const fill=text=>text.replace(slotsPattern,(_,literal,key)=>literal?'{{'+literal+'}}':replacements[key]);
    const text=field(fill(recipe.text),'原始请求',24000);
    const steps=recipe.steps.map(step=>{
      const role=roles.find(item=>item.id===step.roleId);
      return {...step,roleName:role.name,goal:field(fill(step.goal),'步骤任务',24000),access:role.access==='write' && step.access==='write'?'write':'read'};
    });
    const spec=recipe.acceptance;
    const acceptance=spec?normalizeAcceptance({...spec,path:fill(spec.path),contains:fill(spec.contains),...(spec.replyContains?{replyContains:fill(spec.replyContains)}:{})}):null;
    checkFileLocation(root,acceptance?.path);
    return {id:recipe.id,name:field(fill(recipe.name),'工作流名称',100),project:root,text,steps,acceptance,
      ...(recipe.packId?{packId:recipe.packId,packVersion:recipe.packVersion}:{})};
  }
  remove(id) {
    if(this.packs?.content('workflows').some(item=>item.id===id)) throw new Error('请在扩展包中管理这个流程。');
    const all=this.local(),remaining=all.filter(recipe=>recipe.id!==id);
    if(all.length===remaining.length) return false;
    this.store.set(storageKey,remaining);this.onChange();return true;
  }
}

module.exports={Workflows,requireGraph,currentRoles,checkFileLocation,portableRecipe,workflowLinks:links};
