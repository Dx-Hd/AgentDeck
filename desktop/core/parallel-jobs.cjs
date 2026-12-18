'use strict';

const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {directory,within}=require('./workspace.cjs');
const {modelSettings}=require('./store.cjs');
const {copyInstalledDependencies}=require('./verification-dependencies.cjs');
const {antigravityFailure}=require('./antigravity-provider.cjs');
const {providerFailure}=require('./provider-errors.cjs');
const {normalizeBranchAcceptance,captureBranchBaseline,checkBranchDelivery,verifyBranchFile}=require('./branch-delivery.cjs');
const {isTestProcessResult}=require('./project-commands.cjs');

const message=error=>String(error?.message || error).slice(0,2400);
const finalStates=new Set(['applying','applied','discarded']);
const lastCombined=(parallel,key)=>parallel.checks.findLast(item=>item.phase==='combined' && item.reviewKey===key);

function confirmAppliedDigest(parallel,key,digest) {
  if(parallel.applied?.reviewKey!==key || parallel.applied.undo) throw new Error('当前合并版本未采纳或已撤销。');
  const combined=lastCombined(parallel,key);
  if(combined?.state!=='passed' || !combined.digest) throw new Error('缺少已通过的合并验证摘要，无法确认原项目版本。');
  if(digest!==combined.digest) throw new Error('原项目的文件内容与已核对的合并副本不同。');
}

async function mergedDeliveries(steps,root,signal) {
  const receipts=[];
  for(const step of steps) {
    signal.throwIfAborted();
    const evidence=await verifyBranchFile(step,root);
    receipts.push({stepId:step.id,roleName:step.roleName,...evidence});
  }
  return receipts;
}

function unmetDeliveries(receipts) {
  return receipts.filter(item=>item.state!=='passed').map(item=>item.roleName+' · '+item.path+'：'+item.detail).join('；');
}

async function fingerprint(root,files) {
  const hash=createHash('sha256');
  for(const name of [...files].sort()) {
    const filename=path.resolve(root,name);
    if(!within(root,filename) || filename===root) throw new Error('待验证的文件路径不在项目内。');
    let actual;
    try {actual=await fs.promises.realpath(filename);}
    catch(error) {if(error.code==='ENOENT'){hash.update(JSON.stringify([name,null])+'\n');continue;}throw error;}
    if(!within(root,actual) || path.relative(actual,filename)!=='') throw new Error('待验证的文件路径发生了变化。');
    const digest=createHash('sha256');
    for await(const chunk of fs.createReadStream(actual)) digest.update(chunk);
    hash.update(JSON.stringify([name,digest.digest('hex')])+'\n');
  }
  return hash.digest('hex');
}

class ParallelJobs {
  constructor({engine,workspaces,commands}) {
    this.engine=engine;this.workspaces=workspaces;this.commands=commands;
    this.jobs=new Map();this.closing=false;engine.parallel=this;
  }
  async start({threadId='',title='',assignments,project,trialRunId}={}) {
    const trial=trialRunId!==undefined;
    if(this.closing) throw new Error('应用正在关闭。');
    if(trial && (!Array.isArray(assignments) || assignments.length!==1)) throw new Error('每次方案试改只能有一个独立目标。');
    if(!trial && (!Array.isArray(assignments) || assignments.length<2 || assignments.length>4)) throw new Error('请选择 2 至 4 项独立试改。');
    if(typeof title!=='string' || title.length>400) throw new Error('任务标题过长。');
    const thread=await this.engine.prepareThread(threadId,title.trim() || '并行试改',project);
    const source={kind:'parallel'};
    if(trial) {
      const discussion=thread.runs.find(run=>run.id===trialRunId);
      if(discussion?.source?.kind!=='aside' || !discussion.reviewOnly || discussion.state!=='completed' ||
          discussion.steps.length!==1 || discussion.steps[0].access!=='read' || !discussion.steps[0].output) {
        throw new Error('请选择当前对话中已完成的只读讨论。');
      }
      const parent=this.engine.store.threads.get(discussion.source.threadId);
      if(parent?.project!==thread.project || !parent.runs.some(run=>run.id===discussion.source.runId)) {
        throw new Error('原任务已不可用，不能从这条讨论开始试改。');
      }
      source.trialRunId=discussion.id;
    }
    const roles=this.engine.store.rolesForRun(undefined,thread.project);
    const items=assignments.map(input=>{
      const role=roles.find(r=>r.id===input?.roleId);
      if(!role || role.access!=='write') throw new Error('请选择已启用且允许写入的职位。');
      if(typeof input.goal!=='string' || !input.goal.trim() || input.goal.length>12000) throw new Error('每项试改须填写 1 至 12000 字的目标。');
      const override=input.modelOverride || {};
      if(typeof override!=='object' || Array.isArray(override) || Object.keys(override).some(k=>!['provider','model','effort'].includes(k))) throw new Error('职位模型设置无效。');
      const profile=modelSettings(role,override,id=>this.engine.store.hasProvider(id));
      const adapter=this.engine.store.settings.get('cliAdaptersV1')?.find(item=>item.id===profile.provider);
      if(adapter && !adapter.access.includes('write')) throw new Error('所选 CLI 未登记写入能力。');
      return {role:{...role,...profile},goal:input.goal.trim(),acceptance:normalizeBranchAcceptance(input.acceptance)};
    });
    const text=title.trim() || (trial?'方案试改 · ':'并行试改 · ')+items.map(item=>item.goal.split('\n')[0].slice(0,36)).join(' / ');
    if(!threadId) thread.title=text.replace(/[\r\n]+/g,' ').slice(0,34);
    return this.engine.startRun(thread,text,roles,[...new Set(items.map(item=>item.role.id))],null,source,null,null,{items,title:title.trim()});
  }
  async prepare(thread,run) {
    const parallel=run.parallel;
    parallel.error='';parallel.state='preparing';this.engine.save(thread);
    const trial=Boolean(run.source?.trialRunId);
    const {directories,baseDigest}=await this.workspaces.prepare(run.id,thread.project,parallel.branches,{trial});
    if(trial) {
      if(!/^[a-f0-9]{64}$/.test(baseDigest)) throw new Error('未取得方案试改的文件基线。');
      parallel.baseDigest=baseDigest;
    }
    const actual=Object.create(null);
    const unique=[];
    for(const {id} of parallel.branches) {
      const cwd=await directory(directories[id]);
      if(unique.some(other=>within(other,cwd) || within(cwd,other)) || within(thread.project,cwd) || within(cwd,thread.project)) throw new Error('无法确认各分支的工作目录彼此独立。');
      unique.push(cwd);actual[id]=cwd;
    }
    for(const step of run.steps) if(step.branchAcceptance) await captureBranchBaseline(step,actual[step.id]);
    parallel.state='running';parallel.prepared=true;this.engine.save(thread);
    return actual;
  }
  async settle(thread,run) {
    if(run.state!=='completed') {
      Object.assign(run.parallel,{state:['cancelled','interrupted'].includes(run.state)?'interrupted':'failed',error:run.error});
      return;
    }
    try {await this.refresh(thread,run,run.parallel.choices);}
    catch(error) {Object.assign(run.parallel,{state:'failed',error:message(error)});}
  }
  continuationDirectory(thread,run,step,identity,verifyFiles) {
    const parallel=run.parallel;
    if(this.closing || !parallel?.prepared || parallel.applied || parallel.pendingManual ||
        !['running','interrupted'].includes(parallel.state) || step.parallelBranchId!==step.id ||
        !parallel.branches.some(branch=>branch.id===step.id && branch.roleId===step.roleId)) {
      throw new Error('并行试改状态或职位副本绑定已变化。');
    }
    return this.workspaces.continuationDirectory(run.id,thread.project,step.id,identity,verifyFiles);
  }
  resolve(ref) {
    const item=this.engine.resolve(ref);
    if(!item.run.parallel) throw new Error('该轮任务没有并行试改。');
    return item;
  }
  exclusive(ref,work) {
    const {thread,run}=this.resolve(ref);
    if(this.closing) throw new Error('工作台正在关闭。');
    if(this.jobs.has(run.id)) throw new Error('该组改动正在操作，请等待当前操作完成。');
    const controller=new AbortController();
    const job=Promise.resolve().then(()=>{controller.signal.throwIfAborted();return work(thread,run,controller.signal);}).finally(()=>this.jobs.delete(run.id));
    this.jobs.set(run.id,{controller,job});
    return job;
  }
  async verifyPositions(thread,run) {
    const p=run.parallel;
    for(const step of run.steps) if(step.branchAcceptance) {
      const root=await this.workspaces.branchDirectory(run.id,thread.project,step.id);
      const actual=await checkBranchDelivery(step,root,'preview');
      if(actual.state!=='passed') {
        p.state='failed';p.error=step.error;run.state='failed';run.error=step.error;
        this.engine.save(thread);throw new Error(step.error);
      }
    }
  }
  recordReview(thread,run,report,choices) {
    const p=run.parallel;
    // Only public review data goes into task history. Workspace paths stay with the file service.
    const {reviewKey,files,diff,conflicts,allConflicts,branches}=report;
    if(!reviewKey || !Array.isArray(files) || !Array.isArray(conflicts)) throw new Error('未能取得完整的合并预览。');
    p.choices=report.choices || choices || {};
    p.review={reviewKey,files,diff,conflicts,allConflicts:allConflicts || conflicts,branches,choices:p.choices};
    const verified=lastCombined(p,reviewKey)?.state==='passed';
    p.state=conflicts.length?'conflicts':!files.length?'unchanged':verified?'validated':'ready';
    p.error='';this.engine.save(thread);
    return p.review;
  }
  async recoverManual(thread,run) {
    const p=run.parallel,pending=p.pendingManual;
    if(!pending) return null;
    if(p.applied || finalStates.has(p.state)) {
      delete p.pendingManual;this.engine.save(thread);return null;
    }
    const report=await this.workspaces.recoverConflictText(run.id,thread.project,pending.from,pending.file,pending.id);
    delete p.pendingManual;
    try {
      if(report) return this.recordReview(thread,run,report);
      this.engine.save(thread);
      return null;
    } catch(error) {p.pendingManual=pending;throw error;}
  }
  async refresh(thread,run,choices) {
    const p=run.parallel;
    if(run.state!=='completed' || finalStates.has(p.state)) throw new Error('只有已完成且尚未采纳的分支可以调整合并。');
    const restored=await this.recoverManual(thread,run);
    if(restored) return restored;
    await this.verifyPositions(thread,run);
    const report=await this.workspaces.preview(run.id,thread.project,choices || {});
    return this.recordReview(thread,run,report,choices);
  }
  preview(ref) {return this.exclusive(ref,(thread,run)=>this.refresh(thread,run,ref.choices ?? run.parallel.choices));}
  requireConflict(run,{file,reviewKey}) {
    const p=run.parallel;
    if(run.state!=='completed' || !p.prepared || finalStates.has(p.state)) throw new Error('只有待采纳的合并预览可以编辑冲突。');
    if(typeof reviewKey!=='string' || p.review?.reviewKey!==reviewKey) throw new Error('预览已更新，请重新打开当前冲突文件。');
    const conflicts=p.review.allConflicts || p.review.conflicts || [];
    if(typeof file!=='string' || !conflicts.some(item=>item.file===file)) throw new Error('这个文件不属于当前预览的冲突。');
  }
  conflictText(ref) {
    const {thread,run}=this.resolve(ref);
    this.requireConflict(run,ref);
    return this.workspaces.conflictText(run.id,thread.project,ref.reviewKey,ref.file);
  }
  saveConflictText(ref) {
    return this.exclusive(ref,async(thread,run)=>{
      const p=run.parallel;
      await this.recoverManual(thread,run);
      this.requireConflict(run,ref);
      await this.verifyPositions(thread,run);
      const {file,reviewKey,text,eol,bom}=ref;
      const marker={id:randomUUID(),from:reviewKey,file};
      p.pendingManual=marker;this.engine.save(thread);
      let report;
      try {
        report=await this.workspaces.saveConflictText(run.id,thread.project,reviewKey,file,{text,eol,bom},ref.choices ?? p.choices,marker.id);
      } catch(error) {
        const restored=await this.recoverManual(thread,run);
        if(restored) return restored;
        throw error;
      }
      delete p.pendingManual;
      try {return this.recordReview(thread,run,report);}
      catch(error) {p.pendingManual=marker;throw error;}
    });
  }
  branchLocation(ref) {
    const {thread,run}=this.resolve(ref);
    const step=run.steps.find(item=>item.id===ref.stepId && item.parallelBranchId===item.id);
    if(!run.parallel.prepared || !step) throw new Error('找不到可打开的职位副本。');
    return this.workspaces.branchDirectory(run.id,thread.project,step.id);
  }
  recheckBranch(ref) {
    return this.exclusive(ref,async(thread,run)=>{
      const p=run.parallel,step=run.steps.find(item=>item.id===ref.stepId);
      if(!step?.branchAcceptance || !Number.isInteger(ref.expectedAttempt) || ref.expectedAttempt!==step.attempt) throw new Error('职位或执行次数已变更，请重新打开该任务。');
      if(!p.prepared || this.engine.active.has(run.id) || finalStates.has(p.state) || !['failed','completed'].includes(run.state)) throw new Error('当前状态无法重新验收职位文件。');
      const root=await this.branchLocation(ref);
      const evidence=await checkBranchDelivery(step,root,'recheck');
      const outstanding=run.steps.find(item=>item.state!=='completed');
      if(outstanding) {
        run.state='failed';run.error=outstanding.error || '仍有职位尚未交付。';p.state='failed';p.error=run.error;
      } else {
        run.state='completed';run.error='';p.state='ready';p.error='';
        try {await this.refresh(thread,run,p.choices);}
        catch(error) {p.state='failed';p.error=message(error);this.engine.save(thread);throw error;}
      }
      this.engine.save(thread);
      return evidence;
    });
  }
  async info(ref) {
    const {thread,run}=this.resolve(ref),p=run.parallel;
    let root=thread.project,error='',tests=[];
    try {
      if(p.review && !p.review.conflicts.length && !finalStates.has(p.state)) root=await this.workspaces.reviewedDirectory(run.id,thread.project,p.review.reviewKey);
      tests=(await this.commands.catalog(root)).tests;
    } catch(e) {error=message(e);}
    const defaultTest=this.engine.store.projectTeam?.(thread.project)?.requiredTest || '';
    return {project:thread.project,parallel:p,tests,defaultTest,error};
  }
  key(run,reviewKey) {
    const p=run.parallel;
    if(p.pendingManual) throw new Error('正在核对保存的冲突修改，请先刷新合并预览。');
    if(typeof reviewKey!=='string' || !p.review || p.review.reviewKey!==reviewKey) throw new Error('预览已更新，请重新查看这次合并。');
    if(p.review.conflicts.length) throw new Error('请先处理所有文件冲突。');
    if(!p.review.files.length) throw new Error('当前没有可采纳的文件改动。');
    return p;
  }
  async check(thread,run,reviewKey,scriptId,phase,signal) {
    const p=this.key(run,reviewKey);
    const canTest=phase==='project'?Boolean(p.applied):run.state==='completed' && !finalStates.has(p.state);
    if(!canTest) throw new Error('当前状态无法运行这项验证。');
    if(typeof scriptId!=='string' || scriptId.length>256) throw new Error('测试脚本无效。');
    const result={id:randomUUID(),phase,reviewKey,scriptId,type:scriptId?'test':'files',state:'running',startedAt:Date.now()};
    p.checks.push(result);
    this.engine.save(thread);
    let copy;
    try {
      signal.throwIfAborted();
      if(phase==='combined') copy=await this.workspaces.testCopy(run.id,thread.project,reviewKey);
      const root=copy?.directory || thread.project;
      if(phase==='combined' && (!copy?.directory || within(thread.project,root) || within(root,thread.project))) throw new Error('未能取得独立的验证副本。');
      const files=[...p.review.files];
      const digest=await fingerprint(root,files);
      if(phase==='project') confirmAppliedDigest(p,reviewKey,digest);
      const required=run.steps.filter(step=>step.branchAcceptance);
      const verifyFiles=async()=>{
        if(!required.length) return;
        result.deliveries=await mergedDeliveries(required,root,signal);
        const failure=unmetDeliveries(result.deliveries);
        if(failure) throw new Error('交付文件验收未通过。'+failure);
      };
      await verifyFiles();
      const {tests}=await this.commands.catalog(root);
      let outcome='passed';
      if(scriptId) {
        if(!tests.some(entry=>entry.id===scriptId)) throw new Error('这份项目中没有所选测试脚本。');
        if(phase==='combined') result.dependencies=await copyInstalledDependencies(thread.project,root,signal);
        const tested=await this.commands.runTest(root,scriptId,{signal});
        Object.assign(result,{command:tested.command,exitCode:tested.exitCode,log:tested.log,error:tested.error || ''});
        if(isTestProcessResult(tested)) result.workbenchTest=true;
        outcome=tested.state;
        if(outcome==='passed') await verifyFiles();
      } else {
        if(tests.length) throw new Error('项目有可运行的测试，请选择一个脚本。');
        Object.assign(result,{command:'核对改动文件内容',log:'已核对 '+files.length+' 个改动路径的内容摘要。'});
      }
      if(outcome==='passed') {
        const after=await fingerprint(root,files);
        if(phase==='project') confirmAppliedDigest(p,reviewKey,after);
        if(after!==digest) throw new Error('验证期间改动文件内容发生了变化。');
        result.digest=digest;
      }
      signal.throwIfAborted();
      result.state=outcome;
    } catch(error) {Object.assign(result,{state:signal.aborted?'interrupted':'failed',error:message(error)});}
    finally {
      if(copy) try {await copy.dispose();} catch(error) {result.cleanupError=message(error);}
    }
    result.finishedAt=Date.now();
    if(phase==='combined') p.state=result.state==='passed'?'validated':'ready';
    this.engine.save(thread);
    return result;
  }
  verify(ref) {
    if(ref.phase!==undefined && !['combined','project'].includes(ref.phase)) throw new Error('验证阶段无效。');
    return this.exclusive(ref,async(thread,run,signal)=>{
      if(ref.phase!=='project') return this.check(thread,run,ref.reviewKey,ref.scriptId || '','combined',signal);
      if(run.parallel.applied?.undo) throw new Error('这次采纳已撤销。请从项目验证核对当前文件。');
      const key=thread.project.toLowerCase();
      if(this.engine.busyProjects.has(key)) throw new Error('同一项目还有任务在运行。');
      this.engine.setProjectBusy(thread,true);
      try {return await this.check(thread,run,ref.reviewKey,ref.scriptId || '','project',signal);}
      finally {this.engine.setProjectBusy(thread,false);this.engine.pump();}
    });
  }
  cancelCheck(ref) {
    const {run}=this.resolve(ref),record=run.parallel.checks.at(-1),job=this.jobs.get(run.id);
    if(!job || record?.state!=='running' || record.id!==ref.id) return false;
    job.controller.abort();return true;
  }
  async apply(thread,run,key,signal,recovering=false) {
    const p=this.key(run,key);
    if(p.applied?.reviewKey===key) return p.applied;
    const verified=lastCombined(p,key);
    if(run.state!=='completed' || p.state==='discarded' || verified?.state!=='passed') throw new Error('请先通过当前合并版本的验证。');
    const projectKey=thread.project.toLowerCase();
    if(this.engine.busyProjects.has(projectKey)) throw new Error('同一项目还有任务在运行，请待其结束后采纳。');
    this.engine.setProjectBusy(thread,true);
    try {
      if(!recovering) {
        const pathKey=file=>process.platform==='win32'?file.toLowerCase():file;
        const written=new Set(p.review.files.map(pathKey));
        const unchanged=run.steps.filter(step=>step.branchAcceptance && !written.has(pathKey(step.branchAcceptance.path)));
        const missing=unmetDeliveries(await mergedDeliveries(unchanged,thread.project,signal));
        if(missing) throw new Error('原项目中的约定文件发生了变化。'+missing);
      }
      p.state='applying';p.applyKey=key;p.error='';this.engine.save(thread);
      const files=await this.workspaces.accept(run.id,thread.project,key,run.source?.trialRunId?p.baseDigest:undefined);
      p.applied={files,at:Date.now(),reviewKey:key};p.state='applied';delete p.applyKey;
      this.engine.save(thread);
      if(!recovering && !signal.aborted) await this.check(thread,run,key,verified.scriptId,'project',signal);
      else if(!p.checks.some(item=>item.phase==='project' && item.reviewKey===key)) {
        p.checks.push({id:randomUUID(),phase:'project',reviewKey:key,scriptId:verified.scriptId,type:verified.type,
          state:'interrupted',startedAt:Date.now(),finishedAt:Date.now(),error:'已核对采纳回执，可以重新运行原项目验证。'});
        this.engine.save(thread);
      }
      return p.applied;
    } catch(error) {
      if(!p.applied) {p.state='ready';delete p.applyKey;}
      p.error=message(error);this.engine.save(thread);throw error;
    } finally {this.engine.setProjectBusy(thread,false);this.engine.pump();}
  }
  accept(ref) {return this.exclusive(ref,(thread,run,signal)=>this.apply(thread,run,ref.reviewKey,signal));}
  discard(ref) {
    return this.exclusive(ref,(thread,run)=>{
      const p=run.parallel;
      if(p.applied || p.state==='applying' || ['queued','running'].includes(run.state)) throw new Error('运行或采纳中的改动不能放弃。');
      p.state='discarded';p.error='';this.engine.save(thread);return {state:p.state};
    });
  }
  async recover() {
    for(const thread of this.engine.store.threads.loaded?.() || this.engine.store.threads.values()) for(const run of thread.runs) {
      const p=run.parallel;
      if(!p) continue;
      try {this.engine.store.relayLock?.assert(thread.project);} catch {continue;}
      const hasUnsentContinuation=run.state==='interrupted' && run.recovery?.events.some(event=>
        event.kind==='project-quota' && event.status==='reserved' && !event.startedAt && event.branch?.identity);
      let change=false;
      if(p.pendingManual) {
        try {await this.recoverManual(thread,run);}
        catch(error) {p.error=message(error);change=true;}
      }
      if(p.prepared && !finalStates.has(p.state)) {
        for(const step of run.steps) {
          const alreadyChecked=step.branchChecks?.some(check=>check.attempt===step.attempt);
          if(!step.branchAcceptance || step.state!=='completed' || step.branchProviderAttempt!==step.attempt ||
            (!step.branchCheckPending && alreadyChecked)) continue;
          try {
            // This receipt belongs to one position. An unavailable sibling
            // copy cannot invalidate file delivery in the original copy.
            const root=await this.workspaces.branchDirectory(run.id,thread.project,step.id,{targetOnly:true});
            await checkBranchDelivery(step,root,'preview');
          } catch(error) {
            const detail=message(error);
            Object.assign(step,{state:'failed',error:detail,failure:{kind:'delivery',title:'职位文件待核对',hint:detail}});
            delete step.branchCheckPending;
          }
          if(step.state==='failed' && !hasUnsentContinuation) {
            Object.assign(run,{state:'failed',error:step.error});
            Object.assign(p,{state:'failed',error:step.error});
          }
          change=true;
        }
      }
      // An older release accepted ACP's verification notice as answer text.
      // Reopen just the affected position in unfinished proposals. Preserve
      // every completed sibling, as well as any already recorded file adoption.
      if(!p.applied && !finalStates.has(p.state)) {
        for(const step of run.steps) {
          if(step.provider!=='antigravity' || step.state!=='completed') continue;
          const error=antigravityFailure(step.output);
          if(!error) continue;
          Object.assign(step,{state:'failed',rawOutput:step.output,error,failure:providerFailure(error),detail:'CLI 返回了服务提示'});
          Object.assign(run,{state:'failed',error});
          Object.assign(p,{state:'failed',error});change=true;
        }
      }
      for(const check of p.checks) if(check.state==='running') {
        Object.assign(check,{state:'interrupted',finishedAt:Date.now(),error:'应用退出前没有收到测试结束回执。'});change=true;
      }
      if(p.state==='applying' && p.applyKey) {
        try {await this.apply(thread,run,p.applyKey,new AbortController().signal,true);} catch(error){p.error=message(error);change=true;}
      } else if(['running','preparing'].includes(p.state)) {await this.settle(thread,run);change=true;}
      else if(p.state==='applied' && p.applied && !p.checks.some(item=>item.phase==='project' && item.reviewKey===p.applied.reviewKey)) {
        const verified=lastCombined(p,p.applied.reviewKey);
        p.checks.push({id:randomUUID(),phase:'project',reviewKey:p.applied.reviewKey,scriptId:verified?.scriptId || '',type:verified?.type || 'files',
          state:'interrupted',startedAt:p.applied.at,finishedAt:Date.now(),error:'上次采纳完成，原项目验证尚无完成回执。'});change=true;
      }
      if(change) this.engine.save(thread);
    }
  }
  async close() {
    this.closing=true;
    const jobs=[...this.jobs.values()];
    for(const job of jobs) job.controller.abort();
    await Promise.allSettled(jobs.map(item=>item.job));
  }
}

module.exports={ParallelJobs};
