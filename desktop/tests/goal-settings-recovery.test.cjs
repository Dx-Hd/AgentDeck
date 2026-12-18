'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs/promises');
const path=require('node:path');
const {Store}=require('../core/store.cjs');
const {workspace,until,proposal,acceptance,file,manual}=require('./fixtures/long-goal.cjs');
const source={kind:'automation',trigger:'schedule',occurrence:'at:1',id:'test-clock',name:'定时核对'};

test('another client withdrawing a role stops late draft writes, manual proof, resume and adoption',async t=>{
  for(const stage of ['proposal','adopt','installed','confirm','resume']) await t.test(stage,async t=>{
    const f=await workspace(t);
    // Open while idle, before the first client starts its run. Neither
    // connection can misinterpret a live task as a prior process crash.
    const other=new Store(f.db);
    let revoked=false;
    const revoke=()=>{
      assert.equal(revoked,false);
      other.setRoleEnabled('developer',false);
      revoked=true;
    };
    try {
      if(stage==='proposal') f.handler=async kind=>{
        assert.equal(kind,'write');
        revoke();
        return proposal();
      };
      if(stage==='resume') f.engine.setProjectBusy(f,true);
      await f.start(stage==='confirm'?{acceptance:acceptance(file,manual)}:{});
      if(stage==='resume') {
        await f.change('pause');
        f.engine.setProjectBusy(f,false);
      }
      const run=await f.settle();
      if(stage==='proposal') {
        assert.equal(run.goal.state,'paused');
        assert.match(run.error,/变化/);
        assert.equal(await fs.readFile(path.join(run.goal.directory,'title.txt'),'utf8'),f.initial);
        assert.deepEqual(f.calls,['write']);
      } else if(stage==='confirm' || stage==='resume') {
        assert.ok(stage==='confirm'?f.report().canConfirm:f.report().canResume);
        const before=f.calls.slice(),checks=structuredClone(run.deliveryChecks);
        revoke();
        await assert.rejects(f.change(stage,stage==='confirm'?{
          manual:{itemId:manual.id,state:'passed',note:'不应保存该回执'},
        }:{}),/变化/);
        assert.deepEqual(run.deliveryChecks,checks);
        assert.deepEqual(f.calls,before);
        assert.equal(run.goal.state,'paused');
        await f.change('cancel');
        assert.equal(f.report().state,'cancelled');
      } else {
        assert.equal(run.goal.state,'passed',run.error);
        assert.ok(f.report().canAdopt);
        if(stage==='adopt') revoke();
        else {
          const link=fs.link;
          t.mock.method(fs,'link',async(first,last)=>{
            const result=await link(first,last);
            if(path.resolve(last)===f.filePath) revoke();
            return result;
          });
        }
        await assert.rejects(f.change('adopt'),/变化/);
        assert.equal(run.goal.adoptingAt,undefined);
        assert.equal(await fs.readFile(path.join(run.goal.directory,'title.txt'),'utf8'),'完成');
        assert.deepEqual(f.calls,['write','review']);
      }
      assert.ok(revoked);
      assert.equal(run.goal.adoptedAt,undefined);
      assert.equal(await f.read(),f.initial);
      assert.equal(f.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    } finally {other.close();}
  });
});

test('a pending goal stays addressable until the user decides what to do with its draft',async t=>{
  for(const mode of ['retain','adopt','cancel']) await t.test(mode,async t=>{
    const f=await workspace(t);
    const prompt='@审查员 只读说明进度，禁止二次委派。';
    const follow=()=>f.engine.send({threadId:f.ids.threadId,text:prompt});
    await f.start(mode==='cancel'?{acceptance:acceptance(file,manual)}:{});
    const run=await f.settle();
    const original=structuredClone(run.deliveryChecks);
    assert.equal(run.goal.state,mode==='cancel'?'paused':'passed');
    const count=f.calls.length;
    await assert.rejects(follow(),/持续目标.*新任务/);
    assert.equal(f.thread().runs.length,1);
    assert.equal(f.calls.length,count);
    if(mode==='retain') {
      await assert.rejects(f.change('retain'),/请确认/);
      assert.equal(run.goal.retainedAt,undefined);
      await f.change('retain',{confirmed:true});
      assert.equal(f.report().state,'passed');
      assert.equal(f.report().canAdopt,false);
      assert.ok(f.report().retainedAt);
      assert.equal(f.run().goal.adoptedAt,undefined);
      assert.deepEqual(f.run().deliveryChecks,original);
      const summary=require('../core/device-decisions.cjs').deviceSummary(f.thread(),f.run(),{failed:0,unverified:0},Date.now());
      assert.ok(!summary.risks.includes('待本机采纳'));
      const details=require('../core/device-mobile.cjs').taskDetails(f.run());
      assert.equal(details.report.retainedAt,f.report().retainedAt);
      assert.equal(details.changes.scope,'draft');
      assert.ok(!JSON.stringify(details).includes('title.txt'));
      assert.ok(new (require('../core/team-activity.cjs').ActivityIndex)(f.store)
        .query({project:f.project}).rows.every(row=>!row.blocker.includes('采纳')));
      assert.match(require('../core/workflow-goal.cjs').goalMarkdown(f.thread(),f.run()),/已保留草稿，未采纳/);
      await f.reopen();
      assert.ok(f.report().retainedAt);
      assert.equal(f.engine.goalOverview({project:f.project,state:'pending'}).total,0);
      assert.equal(f.engine.goalOverview({project:f.project,state:'finished'}).total,1);
      await assert.rejects(f.change('adopt'),/已保留/);
    } else if(mode==='cancel') {
      await assert.rejects(f.change('retain',{confirmed:true}));
      await f.change('cancel');
      assert.equal(f.report().state,'cancelled');
    } else {
      await f.change('adopt');
      assert.ok(f.report().adoptedAt);
    }
    assert.equal(await f.read(),mode==='adopt'?'完成':f.initial);
    const replies=[];
    f.engine.adapters.runStep=async input=>{
      input.beforePrompt?.(input.role);
      replies.push(input.role.access);
      return {text:'本次只读核对。'};
    };
    const next=await follow();
    assert.equal(next.threadId,f.ids.threadId);
    await until(()=>!f.engine.active.size && !f.engine.pending.length,'后续只读轮次交付');
    assert.deepEqual(replies,['read']);
    assert.equal(f.thread().runs.length,2);
    if(mode==='retain') {
      assert.equal(f.report().canAdopt,false);
      assert.match((await f.change('diff')).diff,/完成/);
      assert.equal(await f.read(),f.initial);
    }
  });
});

test('legacy goals behind a newer turn expose read-only draft evidence without stale action buttons',async t=>{
  for(const paused of [true,false]) await t.test(paused?'proof':'passed',async t=>{
    const f=await workspace(t);
    await f.start(paused?{acceptance:acceptance(file,manual)}:{});
    await f.settle();
    const thread=f.store.readArchivedThread(f.ids.threadId);
    thread.runs.push({id:'later',state:'completed',createdAt:Date.now(),finishedAt:Date.now(),steps:[],prompt:'旧版续聊'});
    await f.reopen(thread);
    const report=f.report();
    assert.equal(report.canAdopt,false);
    assert.equal(report.canResume,false);
    assert.equal(report.canConfirm,false);
    assert.match(report.next,/较新轮次|后续轮次/);
    const board=require('../core/task-board.cjs').getTaskBoard([f.thread()]);
    const row=board.find(item=>item.runId===f.ids.runId);
    assert.equal(row.status,paused?'review':'adopt');
    assert.match(row.detail,/旧轮次/);
    assert.doesNotMatch(row.detail,/等待.*采纳|继续执行/);
    const activity=require('../core/team-activity.cjs').activityRows(f.thread()).find(item=>item.runId===f.ids.runId);
    assert.equal(activity.blocker,row.detail);
    assert.match((await f.change('diff')).diff,/完成/);
    await assert.rejects(f.change('adopt'));
    assert.equal(await f.read(),f.initial);
    if(paused) await f.change('cancel');
    else await f.change('retain',{confirmed:true});
    assert.equal(f.engine.goalOverview({project:f.project,state:'pending'}).total,0);
  });
});

test('manual pause before quota returns reuses an unsent work action exactly once after restart',async t=>{
  for(const restart of [false,true]) await t.test(restart?'reopen':'same window',async t=>{
    const f=await workspace(t),release=Promise.withResolvers();
    let reads=0;
    const enable=()=>{
      f.engine.automationCodexReserve=()=>30;
      f.engine.readAutomationQuota=async()=>{
        if(++reads===1) await release.promise;
        return {status:'ready',aboveReserve:true,windows:[{remainingPercent:80}],minimumRemainingPercentText:'80'};
      };
    };
    enable();
    await f.start({maxActions:2},source);
    try {
      await until(()=>reads>0 || f.run().state==='interrupted','开始检查额度');
      assert.equal(reads,1);
      assert.deepEqual(f.calls,[]);
      await f.change('pause');
    } finally {release.resolve();}
    const stopped=await f.settle();
    const [saved]=stopped.goal.actions;
    assert.equal(stopped.goal.state,'paused');
    assert.equal(stopped.goal.remaining,1);
    assert.deepEqual(f.calls,[]);
    assert.equal(saved.dispatchedAt,undefined);
    assert.equal(saved.costBound,undefined);
    assert.equal(saved.unissued,true);
    assert.equal(saved.state,'interrupted');
    const {intactGoal}=require('../core/workflow-goal.cjs');
    for(const field of ['costBound','verificationId','dispatchedAt','applyingAt','appliedAt','editKey','actualCost']) {
      const changed=structuredClone(stopped);
      changed.goal.actions[0][field]=0;
      assert.equal(intactGoal(changed),false,'不能重用包含副作用记录的动作 '+field);
    }
    if(restart) {await f.reopen();enable();}
    assert.equal(f.report().canResume,true);
    await f.change('resume');
    const run=await f.settle();
    assert.equal(run.goal.state,'passed',run.error);
    assert.deepEqual(run.goal.actions.map(item=>item.kind),['work','review']);
    assert.equal(run.goal.remaining,0);
    assert.equal(run.goal.actions[0].id,saved.id);
    assert.ok(run.goal.actions[0].resumedAt);
    assert.ok(reads>=3);
    assert.deepEqual(f.calls,['write','review']);
    assert.equal(await f.read(),f.initial);
  });
});
