'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os'),path=require('node:path'),fs=require('node:fs/promises');
const {createAccounts,profile,identity,usage}=require('../core/agy-accounts.cjs');
const {randomUUID}=require('node:crypto');
const id=randomUUID();
const native={fingerprint:'first',label:'A'},second={fingerprint:'second',label:'B'};
function setup(){
 const config={selected:'local',rows:[{id:'local',name:'A'},{id,name:'B',fingerprint:'second'}],bindings:{}};
 const settings=new Map([['agyAccountsV1',config]]);
 const store={settings,set:(...a)=>settings.set(...a),roles:[{id:'design'},{id:'manager'}]};
 const engine={catalogs:new Map(),hasActiveWork:()=>false};
 const io={identity:async(_,p)=>p.id==='local'?native:second,usage:async(_,p)=>({status:'ready',windows:[{remainingPercent:p.id==='local'?65:2}]})};
 const accounts=createAccounts(store,os.tmpdir(),io);
 return {store,io,engine,accounts,action:req=>accounts.action(engine,'agy',req)};
}
test('official CLI arguments isolate settings and token storage without changing the parent',()=>{
 const root=path.join(os.tmpdir(),'test');
 const a=profile(root,id),b=profile(root,randomUUID());
 assert.notEqual(a.env.USERPROFILE,b.env.USERPROFILE);
 assert.notEqual(a.args[1],b.args[1]);
 assert.equal(a.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,'true');
 assert.equal(profile(root,'local').env,undefined);
 assert.throws(()=>profile(root,'../../anywhere'));
});
test('active account, labels and role pins persist without mixing account windows',async()=>{
 const {action,accounts,store,io}=setup();
 await action({op:'rename',id,name:'backup'});
 await action({op:'bind',role:'design',id:'local'});
 await action({op:'select',id});
 const restored=createAccounts(store,os.tmpdir(),io);
 const data=await restored.read('agy');
 assert.equal(data.selected,id);assert.equal(data.windows[0].remainingPercent,2);
 assert.equal(data.accounts[0].windows[0].remainingPercent,65);
 assert.equal(data.accounts[1].name,'backup');
 assert.equal(data.bindings.design,'local');
 assert.ok(!JSON.stringify(data).includes('fingerprint'));
 await assert.rejects(action({op:'remove',id}));
 await action({op:'select',id:'local'});
 await action({op:'bind',role:'design',id});
 await assert.rejects(action({op:'remove',id}));
 await action({op:'bind',role:'design',id:''});
 assert.deepEqual((await accounts.read('agy')).bindings,{});
});
test('parallel calls preserve each role and switching is refused until both finish',async()=>{
 const {action,accounts,engine}=setup();
 await action({op:'bind',role:'design',id});
 const ready=Promise.withResolvers(),seen=[];
 const run=async o=>{
   seen.push(o.agyProfile.id);
   if(seen.length===2)ready.resolve();
   await ready.promise;
   await assert.rejects(action({op:'select',id}),/任务/);
   return {sessionId:'same'};
 };
 const [a,b]=await Promise.all(['design','manager'].map(role=>accounts.dispatch({role:{id:role}},run)));
 assert.deepEqual(seen,[id,'local']);
 assert.notEqual(a.sessionId,b.sessionId);
 const resume=await accounts.dispatch({role:{id:'design'},sessionId:a.sessionId},async o=>o.sessionId);
 assert.equal(resume,'same');
 await assert.rejects(accounts.dispatch({role:{id:'design'},sessionId:b.sessionId},run),/属于其他/);
 await assert.rejects(accounts.dispatch({role:{id:'manager'},sessionId:a.sessionId},run),/属于其他/);
 engine.hasActiveWork=()=>true;
 await assert.rejects(action({op:'bind',role:'design',id:''}),/任务/);
});
test('unexpected account identity blocks switching, quota and execution',async()=>{
 const {accounts,action,io}=setup();
 await action({op:'bind',role:'design',id});
 io.identity=async()=>native;
 await assert.rejects(action({op:'select',id}),/身份/);
 assert.equal((await accounts.read('agy')).accounts[1].windows,undefined);
 await assert.rejects(accounts.dispatch({role:{id:'design'}},o=>o.agyProfile.validate('agy')),/身份/);
});
test('real isolated login status and usage do not fall through to Windows sign-in',{skip:!process.env.AGENTDECK_REAL_AGY},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'agy-account-test-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const binary=process.env.AGENTDECK_REAL_AGY;
 await Promise.all([id,randomUUID()].map(async key=>{
   const p=profile(root,key);
   await fs.mkdir(p.gemini,{recursive:true});
   assert.equal(await identity(binary,p),null);
   await assert.rejects(usage(binary,p),/sign in/);
 }));
});

test('login validates the current callback before consuming a CLI attempt',()=>{
 const {prepareAnswer,reasonOf}=require('../core/agy-accounts.cjs');
 const redirect='https://antigravity.google/oauth-callback';
 const link='https://accounts.google.com/o/oauth2/auth?state=this-attempt&redirect_uri='+encodeURIComponent(redirect);
 const callback=redirect+'?state=this-attempt&code=4%2Ffake-example-123';
 assert.equal(prepareAnswer(callback,link).answer,callback);
 assert.ok(prepareAnswer(callback.replace('this-attempt','stale'),link).retry);
 assert.ok(prepareAnswer(callback+'&state=stale',link).retry);
 assert.ok(prepareAnswer(link,link).retry);
 assert.ok(prepareAnswer('https://example.org/?code=test',link).retry);
 assert.equal(prepareAnswer(' code=4%2Ffake-example-123 ',link).answer,'4/fake-example-123');
 assert.ok(prepareAnswer('invalid %zz',link).retry);
 assert.equal(reasonOf('Error: oauth callback state mismatch'),'state');
 assert.equal(reasonOf('Error: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."'),'invalid');
 assert.equal(reasonOf('token exchange failed: dial tcp timeout'),'network');
 assert.equal(reasonOf('failed to save token'),'storage');
});

test('CLI keeps stdin open through split plan prompts and waits for explicit choice',async()=>{
 const {loginInput,planMenu}=require('../core/agy-accounts.cjs');
 const {PassThrough}=require('node:stream');
 const child={stdout:new PassThrough(),stderr:new PassThrough(),stdin:new PassThrough()};
 const finished=Promise.withResolvers();
 const send=loginInput(child,finished.promise);
 const reply=send('test-code');
 assert.equal(child.stdin.read().toString(),'test-code\n');
 child.stderr.write('\nSelect a plan for test@example.org:\r\n  1. Personal\r\n  2. Business\r\nEnter plan num');
 child.stderr.write('ber (1-2, or q to cancel): ');
 assert.deepEqual(await reply,{plans:[{number:1,label:'Personal'},{number:2,label:'Business'}]});
 assert.equal(child.stdin.read(),null);
 assert.ok(child.stdin.writable);
 const picked=send('2');
 assert.equal(child.stdin.read().toString(),'2\n');
 finished.resolve(true);
 assert.deepEqual(await picked,{ok:true});
 assert.equal(planMenu('Select a plan:\n  2. Incorrect\nEnter plan number (1-2, or q to cancel): '),null);
});
test('login without a plan prompt also returns on normal CLI exit',async()=>{
 const {loginInput}=require('../core/agy-accounts.cjs');
 const {PassThrough}=require('node:stream');
 const child={stdout:new PassThrough(),stderr:new PassThrough(),stdin:new PassThrough()};
 assert.deepEqual(await loginInput(child,Promise.resolve(false))('test'),{ok:false});
});

test('only error vocabulary survives in the local login diagnostic',()=>{
 const {diagnosticSummary}=require('../core/agy-accounts.cjs');
 const details=diagnosticSummary('Error: failed to write token to file: C:\\Users\\person\\auth.json\nError: invalid_grant secret@example.com https://test.com/?code=123 Bearer token456\n4/example-code');
 assert.deepEqual(details,['error failed to write token to file','error invalid_grant']);
});

test('account plan mismatch from sanitized login receipt is actionable',()=>{
 const {reasonOf}=require('../core/agy-accounts.cjs');
 assert.equal(reasonOf('error account is required for personal plan account to select plan or in with a personal google account'),'accountPlan');
 assert.equal(reasonOf('Select a plan for user:\n  1. Personal plan\nEnter plan number (1-1, or q to cancel):'),'plan');
});
test('a temporary quota failure retries once without signing the account out',async()=>{
 const {accounts,io}=setup();let calls=0;
 io.usage=async(_,p)=>{
   if(p.id==='local'&&++calls===1)throw Error('network');
   return {status:'ready',windows:[{remainingPercent:42}]};
 };
 const first=await accounts.read('agy');
 assert.equal(first.windows[0].remainingPercent,42);
 assert.equal(calls,2);
 io.usage=async()=>{throw Error('offline')};
 const second=await accounts.read('agy');
 assert.equal(second.status,'quotaUnavailable');
 assert.equal(second.accounts[0].signedIn,true);
 assert.deepEqual(second.windows,[]);
});

test('classic login stays opt-in and follows only the saved account for status, usage and tasks',async()=>{
 const {store,io}=setup();
 const observed=[];
 const saved=store.settings.get('agyAccountsV1');
 saved.rows[1].mode='classic';
 saved.bindings.design=id;
 const original=io.identity;
 io.identity=async(b,p)=>{observed.push([p.id,p.env?.AGY_UNIFIED_LOGIN]);return original(b,p);};
 io.usage=async(b,p)=>{observed.push([p.id,p.env?.AGY_UNIFIED_LOGIN]);return {status:'ready',windows:[]};};
 const manager=createAccounts(store,os.tmpdir(),io);
 await manager.read('agy');
 await manager.dispatch({role:{id:'design'}},async o=>{
   assert.equal(o.agyProfile.env.AGY_UNIFIED_LOGIN,'false');
   await o.agyProfile.validate('agy');
 });
 assert.equal(observed.filter(([i])=>i===id).length,4);
 assert.ok(observed.every(([i,v])=>v===(i===id?'false':undefined)));
 assert.equal(profile(os.tmpdir(),randomUUID()).env.AGY_UNIFIED_LOGIN,undefined);
});

test('native login follows desktop sign-in: show a shared identity once and restore two distinct readings',async()=>{
 const {accounts,io,action}=setup();
 const original=io.identity;
 io.identity=async()=>second;
 for(const selected of ['local',id]){
   await action({op:'select',id:selected});
   const result=await accounts.read('agy');
   const other=result.accounts.find(r=>r.id!==selected);
   assert.equal(other.status,'duplicate');
   assert.equal(other.windows,undefined);
   assert.equal(other.duplicateOf,result.accounts.find(r=>r.id===selected).name);
   assert.equal(result.status,'ready');
   assert.equal(result.windows[0].remainingPercent,selected===id?2:65);
   assert.ok(!JSON.stringify(result).includes('second'));
 }
 io.identity=original;
 io.usage=async()=>({status:'ready',windows:[{remainingPercent:100}]});
 const restored=await accounts.read('agy');
 assert.deepEqual(restored.accounts.map(a=>a.windows[0].remainingPercent),[100,100]);
});

test('verification is scoped to one account and quota responses contain no verification URL',async()=>{
 const {accounts,io}=setup();
 const url='https://accounts.google.com/v3/signin/continue?plt=test-only';
 const err=Object.assign(new Error('blocked'),{stderr:'Please verify your account in your browser:\n'+url});
 const original=io.usage;
 io.usage=async(b,p)=>{if(p.id===id)throw err;return original(b,p);};
 const status=await accounts.read('agy');
 assert.equal(status.accounts[0].status,'ready');
 assert.equal(status.accounts[1].status,'verificationRequired');
 assert.equal(status.accounts[1].signedIn,true);
 assert.ok(!JSON.stringify(status).includes('plt'));
 assert.equal(await accounts.verification('agy',id),url);
 await assert.rejects(accounts.verification('agy','local'));
 const {verificationLink}=require('../core/agy-accounts.cjs');
 assert.equal(verificationLink({stderr:err.stderr.replace('google.com','google.com.example.org')}),null);
});
