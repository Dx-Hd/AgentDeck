'use strict';

require('./windows-ui-display.cjs');
const {app,BrowserWindow,screen}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {stamp,bytes}=require('./desktop-night-proof.cjs');
const {parse,sha,version,verifyFolder}=require('../observe-public-window.cjs');
const {endpoint,localReader}=require('../../scripts/verify-public-pr.cjs');
const {projectTeamKey}=require('../../core/project-team.cjs');

let phase='setup',diagnostics;
async function wait(label,check,timeout=14000) {
  phase=label;
  const end=Date.now()+timeout;
  while(Date.now()<end) {
    if(await check()) return;
    await delay(85);
  }
  throw Error('incomplete');
}
async function main() {
  const profile=app.commandLine.getSwitchValue('user-data-dir'),work=path.dirname(profile);
  assert.equal(path.dirname(work),fs.realpathSync.native(os.tmpdir()));
  assert.match(path.basename(work),/^ad-public-window-[\w-]{6}$/);
  assert.equal(profile,path.join(work,'profile'));
  const raw=bytes(path.join(work,'config.json'),4096);
  assert.equal(sha(raw),app.commandLine.getSwitchValue('watch-proof'));
  const config=JSON.parse(raw);
  const {dir:project,scope,commit,display,original}=config;
  const home=path.join(work,'home');
  assert.deepEqual(parse(['--read',project,scope.url,commit]),{dir:project,scope,commit});
  assert.equal(config.id,stamp(work));
  assert.equal(config.profile,stamp(profile));
  assert.equal(config.home,stamp(home));
  assert.equal(config.version,version());
  assert.equal(verifyFolder(project),original);
  assert.equal(process.env.AGENTDECK_DATA_DIR,profile);
  assert.equal(process.env.AGENTDECK_SAMPLE_ROOT,path.join(home,'unused-sample'));
  assert.equal(process.env.AGENTDECK_UI_TEST_DISPLAY_ID,String(display));
  assert.equal(process.env.AGENTDECK_UI_TEST_PRESERVE_FOCUS,'1');
  app.setPath('appData',home);
  app.setPath('userData',profile);
  app.setPath('sessionData',profile);
  const db=path.join(profile,'workspace.sqlite');
  assert.ok(!fs.existsSync(db));
  const {Store}=require('../../core/store.cjs');
  const alternate=path.join(work,'other-project');
  if(config.bannerProof===1) fs.mkdirSync(alternate);
  const seed=new Store(db);
  try {
    seed.set('project',project);
    seed.set('selectedProjectsV1',config.bannerProof===1?[project,alternate]:[project]);
  } finally {seed.close();}
  const result={phase:'live-public-window',version:config.version,project:original,repository:sha(scope.repository),
    number:scope.prNumber,commit:sha(commit),display,electron:process.versions.electron,opened:Date.now(),
    requests:[],dispatches:0,accounts:0,blocked:0,notices:0,events:{},pages:{}};
  diagnostics=result;
  let armed=false,inbox;
  const leftInbox=Promise.withResolvers();
  const deny=key=>()=>{result[key]++;throw Error('unexpected call');};
  require('../../core/providers.cjs').createProviders=()=>({
    probeTools:async()=>[],findBinary:()=>null,listModels:deny('accounts'),runStep:deny('dispatches'),
  });
  const git=localReader();
  require('../../core/git-delivery.cjs').GitDelivery=class {
    constructor() {
      return {repo:git.repo.bind(git),remotes:git.remotes.bind(git),text:git.text.bind(git),
        ghContext:deny('accounts'),ghCommand:deny('accounts'),findPR:deny('accounts')};
    }
  };
  const moduleInbox=require('../../core/event-inbox.cjs');
  const originalFetch=globalThis.fetch;
  const read=async(url,options)=>{
    let item;
    try {
      assert.ok(armed && result.requests.length<14);
      item=endpoint(scope,commit,url,options);
    } catch {return deny('blocked')();}
    result.requests.push(item);
    if(config.bannerProof===1 && result.requests.length===2) await leftInbox.promise;
    const response=await originalFetch(url,options);
    item.status=response.status;
    return response;
  };
  moduleInbox.EventInbox=class extends moduleInbox.EventInbox {
    constructor(engine,options) {
      super(engine,{...options,publicFetch:read,onChange:(notice,version)=>{
        if(notice) result.notices++;
        options.onChange(notice,version);
      }});
      engine.dispatchInbox=deny('dispatches');
      inbox=this;
    }
  };
  await app.whenReady();
  assert.notEqual(screen.getPrimaryDisplay().id,display);
  assert.ok(screen.getAllDisplays().some(item=>item.id===display));
  require('../../main.cjs');
  const window=()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html'));
  await wait('workbench',()=>window()?.isVisible());
  const win=window(),web=win.webContents;
  web.setBackgroundThrottling(false);
  const isolated=()=>{
    assert.equal(screen.getDisplayMatching(win.getBounds()).id,display);
    assert.ok(win.isVisible() && !win.isFocused() && !win.isFocusable());
    assert.equal(app.getPath('userData'),profile);
  };
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')');
  const press=async id=>{
    await wait(id,()=>dom(key=>{
      const button=document.querySelector('[data-testid="'+key+'"]');
      if(!button || button.disabled || !button.getClientRects().length) return false;
      button.scrollIntoView({block:'nearest',behavior:'instant'});
      button.click();
      return true;
    },id));
  };
  const change=async(id,value)=>{
    await wait(id,()=>dom((key,next)=>{
      const field=document.querySelector('[data-testid="'+key+'"]');
      if(!field || field.disabled || !field.getClientRects().length) return false;
      const select=field.tagName==='SELECT';
      if(select && !Array.from(field.options).some(o=>o.value===next)) return false;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,next);
      field.dispatchEvent(new Event(select?'change':'input',{bubbles:true}));
      return true;
    },id,value));
    await wait(id+'-value',()=>dom((key,next)=>document.querySelector('[data-testid="'+key+'"]')?.value===next,id,value));
  };
  const list=(rule,offset=0)=>inbox.list({project,state:'pending',rule,limit:20,offset});
  isolated();
  const features=await dom(()=>window.agentDeck.snapshot().then(value=>value.features));
  if(config.standard) {
    assert.equal(features.publicEventSync,true);
    assert.equal(features.eventSync,false);
    assert.equal(inbox.publicOnly,true);
    assert.equal(list().policy.enabled,false);
    assert.equal(list().policy.nextAt,null);
    assert.equal(result.requests.length,0);
    Object.assign(result,{policyMode:'public-only',accountSync:features.eventSync,initiallyDisabled:true});
  } else assert.equal(features.eventSync,true);
  await press('nav-board');
  await change('task-board-project',projectTeamKey(project));
  await press('board-view-inbox');
  if(config.standard) {
    await press('board-public-subscribe');
    await wait('public-form',()=>dom(()=>!!document.querySelector('[data-testid="board-policy-public-url"]')));
    assert.equal(await dom(()=>!!document.querySelector('[data-testid="board-policy-source"]')),false);
    assert.equal(await dom(()=>document.querySelector('[data-testid="board-policy-preview"]').disabled),true);
    assert.deepEqual(await dom(()=>Array.from(document.querySelector('[data-testid="board-policy-interval"]').options,o=>o.value)),['15','30','60']);
  } else {
    await press('board-policy-edit');
    await change('board-policy-source','public');
  }
  await change('board-policy-public-url',scope.url);
  await press('board-policy-preview');
  await wait('preview',()=>dom(()=>!!document.querySelector('[data-testid="board-policy-save"]')));
  phase='preview-guard';
  assert.equal(result.requests.length,0);
  assert.ok(!result.accounts && !result.dispatches && !result.blocked);
  assert.equal(list().total,0);
  assert.equal(list().policy.enabled,false);
  armed=true;
  await press('board-policy-save');
  if(config.bannerProof===1) {
    // Keep the real poll behind a UI barrier so the incoming notice is
    // delivered while a different project's task list is being viewed.
    try {
      await wait('policy-enabled',()=>list().policy.enabled);
      await press('board-view-tasks');
      await change('task-board-project',projectTeamKey(alternate));
      await wait('other-tasks',()=>dom(()=>document.querySelector('[data-testid="board-view-tasks"]')?.ariaPressed==='true'));
    } finally {leftInbox.resolve();}
  }
  await wait('automatic-read',()=>{
    const {policy}=list();
    if(policy.message || policy.publicRetryAt) throw Error('reading stopped');
    return policy.enabled && policy.lastAt && !inbox.watch.polling;
  },75000);
  armed=false;
  const {policy,total}=list();
  assert.equal(policy.publicPull.commit,commit);
  assert.equal(policy.publicPull.url,scope.url);
  assert.equal(policy.filters.interval,15);
  assert.equal(policy.partial,false);
  assert.ok(total>0 && result.notices===1);
  assert.ok(result.requests.every(r=>r.status===200));
  assert.equal(result.requests.filter(r=>r.type==='pr').length,3);
  for(const type of ['check-runs','statuses','pr-comment','review-comment','issue'])
    assert.ok(result.requests.some(r=>r.type===type));
  result.reads=result.requests.length;
  result.total=total;
  result.synced=policy.lastAt;
  if(config.bannerProof===1) {
    const paint=()=>dom(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
    const banner=()=>dom(()=>{
      const item=document.querySelector('[data-testid="github-event-reminder"]');
      return item?.getClientRects().length && !document.hidden?item.innerText:'';
    });
    phase='banner-off-project';
    await paint();
    assert.equal(await banner(),'');
    await change('task-board-project',projectTeamKey(project));
    const high=list('failed-check').total;
    const expected='GitHub 有 '+total+' 条新事件'+(high?'，优先处理 '+high+' 条':'')+'。请查看任务看板的事件收件箱。';
    await wait('banner-visible',async()=>await banner()===expected);
    await paint();
    assert.equal(await banner(),expected);
    await change('task-board-project',projectTeamKey(alternate));
    await paint();
    assert.equal(await banner(),'');
    await change('task-board-project',projectTeamKey(project));
    await paint();
    assert.equal(await banner(),'');
    assert.equal(result.requests.length,result.reads);
    result.banner={count:total,high,otherProjectHidden:true,visible:true,consumed:true};
    await press('board-view-inbox');
  }
  await wait('display-policy',()=>dom(n=>document.querySelector('[data-testid="board-inbox-policy"]')?.innerText.includes('公开 PR #'+n),scope.prNumber));
  await change('board-inbox-filter-state','pending');
  let count=0;
  const seen=new Set();
  for(const rule of ['failed-check','pr-comment','review-comment','issue']) {
    const expected=list(rule).total;
    result.events[rule]=expected;
    const pages=Math.ceil(expected/20) || 1,ids=[];
    await change('board-inbox-filter-rule',rule);
    for(let page=1;page<=pages;page++) {
      if(page>1) await press('board-insights-next');
      const subset=list(rule,(page-1)*20);
      assert.equal(subset.total,expected);
      assert.ok(subset.rows.every(row=>row.rule===rule && row.state==='pending' && !row.task && row.publicPull && row.commit===commit));
      const current=subset.rows.map(row=>row.id);
      await wait('filtered-'+rule,()=>dom((values,page,pages,expected)=>{
        const cards=[...document.querySelectorAll('[data-testid^="board-inbox-row-"]')];
        const get=id=>document.querySelector('[data-testid="'+id+'"]');
        return get('board-inbox')?.getAttribute('aria-busy')==='false' &&
          get('board-insights-page')?.textContent==='共 '+expected+' 条 · 第 '+page+' / '+pages+' 页' &&
          get('board-insights-prev')?.disabled===(page===1) && get('board-insights-next')?.disabled===(page===pages) &&
          cards.length===values.length && cards.every((card,i)=>card.dataset.testid==='board-inbox-row-'+values[i] &&
            card.getClientRects().length && card.innerText.includes('待确认'));
      },current,page,pages,expected));
      for(const id of current) {
        assert.ok(!seen.has(id));
        seen.add(id);ids.push(id);
      }
    }
    assert.equal(ids.length,expected);
    result.pages[rule]={count:pages,ids:sha(JSON.stringify(ids.sort()))};
    count+=ids.length;
  }
  assert.equal(count,total);
  assert.equal(result.requests.length,result.reads);
  await press('board-policy-pause');
  await wait('paused',()=>!list().policy.enabled && list().policy.repositories.length===1);
  await press('board-policy-disable');
  await wait('reset',()=>!list().policy.enabled && !list().policy.repositories.length &&
    !list().policy.publicPull && !inbox.watch.polling);
  await wait('visual-reset',()=>dom(()=>document.querySelector('[data-testid="board-policy-state"]')?.innerText.includes('未启用')));
  phase='after-reset';
  isolated();
  result.reset=true;
  assert.equal(list().total,total);
  phase='unexpected-request';
  assert.ok(!result.accounts && !result.dispatches && !result.blocked && result.requests.length===result.reads);
  phase='source-intact';
  assert.equal(verifyFolder(project),original);
  assert.equal(inbox.store.threads.size,0);
  result.finished=Date.now();
  fs.writeFileSync(path.join(work,'result.json'),JSON.stringify(result),{flag:'wx'});
  app.quit();
}

main().catch(error=>{
  const line=/public-window\.cjs:(\d+):\d+/.exec(String(error.stack))?.[1] || '0';
  const {accounts=0,dispatches=0,blocked=0,requests=[]}=diagnostics || {};
  console.error('PHASE '+phase+' at '+line+' counts '+[accounts,dispatches,blocked,requests.length].join('/'));
  app.exit(1);
});
