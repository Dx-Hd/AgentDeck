'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {WorkspaceFeed}=require('../core/workspace-feed.cjs');
const {requestedProfile}=require('../core/step-retry.cjs');

test('步骤详情与尝试记录模型显示：区分请求配置、CLI 默认、旧记录、同值/不同值/部分确认与确认前失败',async()=>{
  const {stepModelDisplay}=await import('../ui/step-model-display.mjs');
  const {applyDetailPatch}=await import('../ui/stream-detail.mjs');
  const providerName=id=>({codex:'Codex',antigravity:'Antigravity'}[id] || id || '未知工具');
  const effortName=id=>({low:'低',medium:'中等',high:'高'}[id] || id || '默认');
  const format=(entry,isCurrent=false)=>stepModelDisplay(entry,{isCurrent,providerName,effortName});

  // 1. 旧历史尝试：缺少 requested 与 confirmed*，即使存有 model 也不得冒充请求或工具回报
  assert.deepEqual(format({
    attempt:1,state:'failed',provider:'codex',model:'gpt-5',effort:'high',finishedAt:1000,
  }),{
    providerLabel:'Codex',
    requestedModelText:'未指定',
    requestedEffortText:'未指定',
    actualModelText:'未回报',
    actualEffortText:'未回报',
  });

  // 2. 第 328 轮真实失败路径：在确认 Neon 前失败，step.model 仍存为发起请求的 Neon，但无 confirmedModel
  assert.deepEqual(format({
    id:'s-neon-fail',state:'failed',provider:'antigravity',model:'gemini-4-neon',effort:'high',startedAt:1000,
    requestedProfile:{provider:'antigravity',model:'gemini-4-neon',effort:'high'},
  },true),{
    providerLabel:'Antigravity',
    requestedModelText:'gemini-4-neon',
    requestedEffortText:'高',
    actualModelText:'未回报',
    actualEffortText:'未回报',
  });

  // 3. 调用尚未开始（queued / skipped）：显示请求配置或 CLI 默认，工具回报保持未知
  assert.deepEqual(format({
    id:'s-queued',state:'queued',provider:'codex',model:'',effort:'',
    requestedProfile:{provider:'codex',model:'',effort:''},
  },true),{
    providerLabel:'Codex',
    requestedModelText:'CLI 默认',
    requestedEffortText:'CLI 默认',
    actualModelText:'未回报',
    actualEffortText:'未回报',
  });

  // 4. 确认为同值：即便与请求一致也明确显示工具回报
  assert.deepEqual(format({
    attempt:1,state:'completed',provider:'antigravity',model:'gemini-pro',effort:'low',
    confirmedModel:'gemini-pro',confirmedEffort:'low',
    requested:{provider:'antigravity',model:'gemini-pro',effort:'low'},
    startedAt:1000,finishedAt:2000,
  }),{
    providerLabel:'Antigravity',
    requestedModelText:'gemini-pro',
    requestedEffortText:'低',
    actualModelText:'gemini-pro',
    actualEffortText:'低',
  });

  // 5. 不同值与工具回退：当前尝试显示请求工具 -> 实际工具，以及各自的模型与思考程度
  assert.deepEqual(format({
    id:'s-fallback',state:'completed',provider:'codex',model:'gpt-5-pro',effort:'medium',
    confirmedModel:'gpt-5-pro',confirmedEffort:'medium',
    requestedProfile:{provider:'antigravity',model:'gemini-4-neon',effort:'high'},
    startedAt:1000,
  },true),{
    providerLabel:'Antigravity → Codex',
    requestedModelText:'gemini-4-neon',
    requestedEffortText:'高',
    actualModelText:'gpt-5-pro',
    actualEffortText:'中等',
  });

  // 6. 部分确认：模型与思考程度分别判断
  assert.deepEqual(format({
    attempt:2,state:'completed',provider:'codex',model:'gpt-5-mini',effort:'',
    confirmedModel:'gpt-5-mini',
    requested:{provider:'codex',model:'gpt-5-mini',effort:'medium'},
    startedAt:1000,
  }),{
    providerLabel:'Codex',
    requestedModelText:'gpt-5-mini',
    requestedEffortText:'中等',
    actualModelText:'gpt-5-mini',
    actualEffortText:'未回报',
  });
  assert.deepEqual(format({
    attempt:3,state:'completed',provider:'antigravity',model:'gemini-4-neon',effort:'high',
    confirmedEffort:'high',
    requested:{provider:'antigravity',model:'gemini-4-neon',effort:'high'},
    startedAt:1000,
  }),{
    providerLabel:'Antigravity',
    requestedModelText:'gemini-4-neon',
    requestedEffortText:'高',
    actualModelText:'未回报',
    actualEffortText:'高',
  });

  // 7. 通过真实 WorkspaceFeed.selectedDetail 与 applyDetailPatch 验证 confirmedModel / confirmedEffort 的独立设置、清除与游标校验
  const step={
    id:'stream-1',roleId:'developer',roleName:'开发工程师',provider:'codex',model:'gpt-5',effort:'low',
    state:'running',attempt:1,output:'',diff:'',detail:'',files:[],
    role:{provider:'codex',model:'gpt-5',effort:'low'},
  };
  const thread={id:'t1',project:'',updatedAt:100,runs:[{id:'r1',state:'running',steps:[step]}]};
  const feed=new WorkspaceFeed({
    engine:{
      store:{threads:new Map([['t1',thread]])},
      threadSummary:id=>id==='t1'?{id:'t1',project:'',active:true,runCount:1,updatedAt:thread.updatedAt}:null,
      threadDetail:id=>id==='t1'?{
        ...thread,
        runs:thread.runs.map(run=>({
          ...run,
          steps:run.steps.map(({role,...visible})=>({...visible,requestedProfile:requestedProfile({role,...visible})})),
        })),
      }:null,
    },
    globals:()=>({}),
    automations:()=>({rules:[]}),
  });

  const initial=feed.selectedDetail({threadId:'t1'});
  let cursor=initial.cursor;
  let clientThread=structuredClone(initial.thread);

  step.confirmedModel='gpt-5-mini';
  step.confirmedEffort='medium';
  feed.change('t1',undefined,[{runId:'r1',stepId:'stream-1'}]);
  const res1=feed.selectedDetail({threadId:'t1',cursor});
  assert.ok(res1.patch);
  clientThread=applyDetailPatch(clientThread,cursor,res1);
  assert.equal(clientThread.runs[0].steps[0].confirmedModel,'gpt-5-mini');
  assert.equal(clientThread.runs[0].steps[0].confirmedEffort,'medium');
  const staleCursor=cursor;
  cursor=res1.cursor;

  delete step.confirmedEffort;
  feed.change('t1',undefined,[{runId:'r1',stepId:'stream-1'}]);
  const res2=feed.selectedDetail({threadId:'t1',cursor});
  assert.ok(res2.patch);
  assert.equal(applyDetailPatch(clientThread,staleCursor,res2),null);
  clientThread=applyDetailPatch(clientThread,cursor,res2);
  assert.equal(clientThread.runs[0].steps[0].confirmedModel,'gpt-5-mini');
  assert.equal(clientThread.runs[0].steps[0].confirmedEffort,undefined);
  cursor=res2.cursor;

  delete step.confirmedModel;
  step.confirmedEffort='high';
  feed.change('t1',undefined,[{runId:'r1',stepId:'stream-1'}]);
  const res3=feed.selectedDetail({threadId:'t1',cursor});
  assert.ok(res3.patch);
  clientThread=applyDetailPatch(clientThread,cursor,res3);
  assert.equal(clientThread.runs[0].steps[0].confirmedModel,undefined);
  assert.equal(clientThread.runs[0].steps[0].confirmedEffort,'high');
});
