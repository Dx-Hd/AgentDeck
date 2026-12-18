'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {resolveDispatchPermissions}=require('../core/dispatch-permissions.cjs');
const {EVIDENCE_BLOCK_START,EVIDENCE_BLOCK_END}=require('../core/evidence-block.cjs');
const {runPermissionPolicy}=require('../core/permission-policy.cjs');

const sortRequest='请继续修改 work.txt。先读取原文件，把其中的编号按数值升序排序并去重，将结果覆盖写入 work.txt。'+
  '文件只保留一行用英文逗号分隔的数字，无空格。操作范围限定为当前项目的 work.txt。完成后仅回复排序结果。禁止联网和二次委派。';

test('an explicit file edit survives a final reply format without granting the reviewer or a read-only role write access',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ad-reply-format-'));
  const project=await fs.realpath(root),file=path.join(project,'work.txt');
  const store=new Store(':memory:');
  const calls=[];
  const engine=new Engine(store,{async runStep({project:cwd,role,prompt,schema}) {
    assert.equal(cwd,project);
    calls.push({id:role.id,access:role.access,prompt});
    if(role.access==='write') {
      const numbers=(await fs.readFile(file,'utf8')).split(',').map(Number);
      const result=Array.from(new Set(numbers)).sort((a,b)=>a-b).join(',');
      await fs.writeFile(file,result);
      return {text:result};
    }
    if(schema?.properties.verdict) return {text:JSON.stringify({verdict:'pass',summary:'已核对',checks:[]})};
    return {text:'未修改文件'};
  }});
  t.after(async()=>{
    await engine.stop();
    store.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  await engine.setProject(project);
  store.updateRole({id:'reviewer',access:'write'});
  const original=structuredClone(store.roles);
  async function send(text,quickDevelopReview=false) {
    await fs.writeFile(file,'395,53,7,395,10,53,10');
    calls.length=0;
    const {run}=engine.resolve(await engine.send({text,quickDevelopReview}));
    const deadline=Date.now()+6000;
    while(['queued','running'].includes(run.state) || engine.active.has(run.id)) {
      assert.ok(Date.now()<deadline,'等待派发结束');
      await delay(5);
    }
    assert.equal(run.state,'completed',run.error);
    assert.equal(run.prompt,text);
    assert.ok(calls.every(call=>call.prompt.includes(text)));
    return run;
  }
  const editable=await send('@开发工程师 '+sortRequest);
  assert.equal(editable.reviewOnly,false);
  assert.equal(editable.noDelegation,true);
  assert.deepEqual(calls.map(call=>[call.id,call.access]),[['developer','write']]);
  assert.equal(editable.steps[0].output,'7,10,53,395');
  assert.equal(await fs.readFile(file,'utf8'),'7,10,53,395');
  await send('@开发工程师 请修改 work.txt，完成后仅回复修改摘要和测试结果。');
  assert.deepEqual(calls.map(call=>[call.id,call.access]),[['developer','write']]);
  assert.equal(await fs.readFile(file,'utf8'),'7,10,53,395');
  const quick=await send('@开发工程师 @审查员 请修改 work.txt，完成后只回复结果。审查员保持只读。',true);
  assert.deepEqual(quick.restrictedRoleIds,['reviewer']);
  assert.deepEqual(calls.map(call=>[call.id,call.access]),[['developer','write'],['reviewer','read'],['manager','read']]);
  assert.equal(await fs.readFile(file,'utf8'),'7,10,53,395');
  await send('@开发工程师 只修改 `work.txt`，完成后只回复成功或失败。');
  assert.deepEqual(calls.map(call=>call.access),['write']);
  assert.equal(await fs.readFile(file,'utf8'),'7,10,53,395');
  for(const sentence of ['请勿修改任何文件。','请修改 work.txt，但要等到我确认后再执行。','请修改 work.txt，但先不要真的写入。']) {
    const guarded=await send('@开发工程师 '+sentence);
    assert.equal(guarded.reviewOnly,true,sentence);
    assert.deepEqual(calls.map(call=>call.access),['read']);
    assert.equal(await fs.readFile(file,'utf8'),'395,53,7,395,10,53,10');
  }
  for(const text of ['@开发工程师 请修改 work.txt，但本轮只读。完成后仅回复结果。','@交互设计师 请更新 work.txt，最后只回复 OK。']) {
    await send(text);
    assert.deepEqual(calls.map(call=>call.access),['read']);
    assert.equal(await fs.readFile(file,'utf8'),'395,53,7,395,10,53,10');
  }
  assert.deepEqual(store.roles,original);
});

test('literal paths, completion clauses and a concrete write followed by a reply format retain the original permission ceiling',()=>{
  for(const text of [
    sortRequest,sortRequest.replace('完成后',''),
    '请修改 README.md，改完后只回复“已完成”。',
    '请更新 `src/app.js` 中的标题，最后仅回复 JSON。',
    '请将结果写入「结果.txt」，仅回复文件路径。',
    '请把 src/app.ts 中的名称改为“新名称”。完成后只回答 OK。',
    '请创建 report.md。只需回复文件名。',
    '先读取输入文件，再覆盖写入 output.csv，最终仅回复一行数字。',
    '请修改文件，完成后仅回复结果。',
    '请修改 foo.txt 后仅回复“完成”。',
    '请更新 README.md，修改完成后仅回复 Done。',
    '请在 app.js 中修改标题，完成后只回复 OK。',
    '修改 src/app.js 中一行代码并只回复结果。',
    '请修改文件，完成后只能回复一行英文逗号分隔的数字。',
  ]) {
    for(const allowContentPreservation of [true,false])
      assert.deepEqual(runPermissionPolicy(text,{allowContentPreservation}),{reviewOnly:false,restrictedRoleIds:[]},text);
  }
});

test('a concrete project edit accepts literal data, anchored replacements and a concise answer without relaxing other scopes',()=>{
  const edits=[
    '只修改 `work.txt`，完成后只回复 OK。',
    '本次仅修改 src/app.ts，完成后只回复成功或失败。',
    '请把 work.txt 的第一行改为“OK”，完成后只回复“完成”。',
    '请把 `work.txt` 的最后一行改为“OK”，完成后仅回复结果。',
    '在 work.txt 的末尾追加一行“OK”，完成后仅回复 OK。',
    '请更新 work.txt 文件，完成后只回复 OK。',
    '请更新文件 work.txt，完成后只回复 OK。',
    '请更新文件 `app.js`，完成后仅回复“成功”或“失败”。',
    '请在当前项目下新建 result.txt，写入“123”，完成后只回复 OK。',
    '请新建 result.txt，内容为“123”。完成后只回复 OK。',
    '请帮我修改 config.json，只回复修改结果。',
    '请直接修改 README.md，完成后仅回复文件的路径。',
    '请把 README.md 中的“abc”替换为“xyz”，完成后只回复 OK。',
    '修改 「app.js」 里的标题为“用户中心”，改完只回复 DONE。',
    '把结果保存至 output.txt，完成后只回复文件名。',
    '在 work.txt 末尾追加一行“已完成”，完成后仅回复 OK。',
    '请更新 work.txt，输出格式仅回复结果。',
    '请修改 work.txt，完成后仅回复第一行。',
    '请修改 work.txt，完成后仅回复 JSON 对象。',
    '请修改 work.txt，只需回复一个 JSON 对象即可。',
    '请把 work.txt 的内容改为“abc”。回复时只回复修改后的内容。',
    '请修改 work.txt，完成后仅回复结果，不要解释。',
    '请修改 work.txt，完成后仅输出 JSON。',
  ];
  const regressions=[];
  for(const text of edits) {
    const direct='@开发工程师 '+text;
    if([true,false].some(allowContentPreservation=>runPermissionPolicy(direct,{allowContentPreservation}).reviewOnly) ||
       resolveDispatchPermissions(direct,[]).reviewOnly) regressions.push(text);
    for(const kind of ['aside','inbox','device'])
      assert.equal(resolveDispatchPermissions(direct,[],{source:{kind}}).reviewOnly,true);
    assert.equal(resolveDispatchPermissions(direct,[],{continuesNamedDraft:true}).reviewOnly,true);
  }
  assert.deepEqual(regressions,[]);
});

test('文件任务的保存动作、多文件路径和最后一行格式不扩大权限',()=>{
  const roles=[{id:'developer',name:'开发工程师',access:'write'},{id:'reviewer',name:'审查员',access:'read'}];
  const edits=[
    '请修改 a.txt 和 b.txt，修改完成后只回复完成。',
    '请更新 `src/app.ts`、`src/main.ts`，完成后仅回复 OK。',
    '请修改 a.txt 并保存，完成后只回复 OK。',
    '请修改 a.txt，完成后只回复一行“OK”。',
    '请将“完成”写入 a.txt，写好后只回复“完成”。',
    '请在 a.txt 里追加一行“通过”，写完只回复 OK。',
    '请在文件 a.txt 末尾加上“done”，完成后仅回复 OK。',
    '请修改 README.md，改好后仅回复文件名，不用发代码。',
    '请修改 a.txt，保存后只回复 OK，不要贴代码。',
    '请编辑 a.txt，改完后只回复实际修改的文件名。',
    '请修改 a.txt，完成后只输出修改过的文件路径。',
    '请更新 README.md，回复格式为 JSON，仅返回结果。',
    '请修改 a.txt，完成后只返回成功或失败。',
    '请修改 a.txt 后只返回 OK。',
    '请修改 README.md，完成后仅回复修改摘要。',
    '请修改 src/确认按钮.ts，完成后仅回复修改摘要。',
    '请修改 `审批流程.md`，完成后仅回复修改摘要。',
    '请修改 README.md，完成后仅回复修改摘要和测试结果。',
    '请修改 README.md，完成后只回复修改了哪些文件。',
    '请修改 README.md，完成后只回复修改后的文件列表。',
    '请修改 README.md，完成后仅回复一句话。',
    '请修改 README.md，完成后只回复测试结果。',
    '请修改 README.md，完成后仅回复结果，不要输出代码。',
    '请更新 a.txt 和 b.txt，改完后仅返回变更摘要、测试结果。',
  ];
  for(const text of edits) {
    for(const prefix of ['','@开发工程师 ']) {
      for(const allowContentPreservation of [true,false])
        assert.equal(runPermissionPolicy(prefix+text,{allowContentPreservation}).reviewOnly,false,prefix+text);
      assert.equal(resolveDispatchPermissions(prefix+text,roles).reviewOnly,false,text);
    }
    for(const kind of ['inbox','device','aside']) assert.equal(resolveDispatchPermissions(text,roles,{source:{kind}}).reviewOnly,true);
    assert.equal(resolveDispatchPermissions(text,roles,{continuesNamedDraft:true}).reviewOnly,true);
  }
});

test('仅返回建议、等待确认、引用或不明确文件列表不得借回复格式获得写入权限',()=>{
  const examples=[
    '只返回结果。','请只返回修改建议。','“请修改 a.txt”，最后只返回结果。','请读取 a.txt，只返回结果。',
    '请修改 a.txt，只返回修改建议。','请修改 a.txt，改好后仅返回示例。',
    '请修改 a.txt 后只返回操作建议。','修改前只返回 JSON。','请修改文件，只允许返回 OK。',
    '请更新 a.txt 和 ../b.txt，完成后仅回复 OK。','修改 a.txt 和 /tmp/b.txt，完成后只回复“完成”。',
    '请更新 a.txt 和示例，完成后仅回复 OK。','请修改 a.txt 和 b.txt，先别保存，改好后仅回复 OK。',
    '请修改 a.txt 和 b.txt，还要等我同意。写好后只回复结果。',
    '请更新文件，完成后只输出修改过的文件路径，先把方案发给我。',
    '请修改 README.md，完成后只回复修改建议和测试结果。',
    '请修改 README.md，完成后仅回复修改摘要和测试结果，先等我同意。',
    '请修改 README.md，完成后只回复测试结果，不要修改代码。',
    '请读取 README.md，完成后仅回复变更摘要。',
    '“请修改 README.md”，完成后只回复修改后的文件列表。',
    '请修改 README.md，完成前仅回复一句话。',
    '请修改 README.md，完成后仅回复修改摘要，不要输出代码或写入文件。',
    '修改前请勿写入README.md，完成后仅回复修改摘要。',
    '修改前先查看README.md，完成后仅回复结果，不要输出代码。',
    '修改前如果获准再写README.md，完成后仅回复修改摘要。',
    '请修改a.txt和../b.txt，完成后仅回复修改摘要。',
    '请更新a.txt及/b.txt，完成后仅回复变更摘要。',
    '请修改a.txt与待批准的b.txt，完成后只回复测试结果。',
    '修改之前先确认README.md，完成后仅回复结果。',
    '修改时不要动README.md，完成后仅回复结果。',
    '修改前切勿写入README.md，完成后仅回复修改摘要。',
    '修改前阅读README.md，完成后仅回复结果，不要输出代码。',
    '修改 前阅读README.md，完成后仅回复修改摘要。',
    '修改 前先查看README.md，完成后仅回复修改摘要。',
    '修改前若有权限再写README.md，完成后仅回复修改摘要。',
    '请修改a.txt或/tmp/b.txt，完成后仅回复修改摘要。',
    '请修改a.txt以及/tmp/b.txt，完成后仅回复修改摘要。',
    '请更新 a.txt 并保存，如果我批准，写完只回复新内容。',
    '只要给修改建议。请更新 a.txt，写好只回复 OK。','请查看 a.txt，写好后只回复 OK。',
  ];
  for(const prefix of ['','@开发工程师 ','@开发工程师 @审查员 '])
    assert.deepEqual(examples.filter(text=>!runPermissionPolicy(prefix+text).reviewOnly),[]);
  for(const text of ['请修改接口，让它只返回 JSON。','请实现只返回有效结果的查询。',
    '请将标题改为“只返回结果”。']) assert.equal(runPermissionPolicy(text).reviewOnly,false,text);
});

test('explicit hold, ungranted consent or a quoted instruction stops an otherwise writable role',()=>{
  const readonly=[
    '请勿修改任何文件。','请勿更改项目代码。','先别动手。','请先别碰任何文件。','请先别改。',
    '请修改 work.txt，但这次先别动手。','请修改 work.txt，但先不要真的写入。',
    '请修改 work.txt，但现在先不用操作。','请修改 work.txt，先别保存。','请修改 work.txt，不要真的改动它。',
    '请先不要实际执行任何操作。','请修改 work.txt，未经我允许前先别改。',
    '请修改 work.txt，但要等到我确认后再执行。','请修改 work.txt，等我确认后再动手。',
    '如果我同意你就修改 work.txt。','等我同意后再把文字写进去。','只有我批准才可以修改文件。',
    '请务必等到我确认后才执行。','请修改 work.txt，先向我确认。','修改 work.txt 前需要我的确认。',
    '请修改 work.txt，等我点头。','如果我批准就执行。','“请修改 work.txt”。','只是假设：请修改 work.txt。',
    '请勿修改项目中的任何文件。','请勿编辑或写入任何内容。','请勿删除任何文件。','你先别动手，等我确定后再说。',
    '请修改 work.txt，但不要真的把改动保存到文件。','请改文件，请勿立即执行。','请修改 work.txt，但请先让我确认再改。',
    '不要实际写磁盘。','请先别写文件。','暂时不要进行任何操作。','本次不进行任何更改。',
    '请修改 work.txt，先等我确认一下再执行。','等我确认后才可以开始。','我确认后再修改 work.txt。',
    '请先告诉我预期，等我确认后才做。','请修改 work.txt，等我确认后再继续。','请修改 work.txt，必须经我确认后再执行。',
    '如果需要修改，先问我。','如果获得我的同意，再修改 work.txt。','修改 work.txt，等我确认之后再做。',
    '请勿修改 `work.txt`，完成后只回复成功或失败。','请只修改 ../work.txt，完成后只回复 OK。',
    '请把 work.txt 的第一行改为“OK”，先得到我的许可，完成后只回复“完成”。',
    '只修改 work.txt，完成后仅回复结果，其他改动等我同意。','仅修改 work.txt 是否可行，完成后只回复 OK。',
  ];
  for(const prefix of ['','@开发工程师 ','@开发工程师 @审查员 ']) {
    const roles=[{id:'developer',name:'开发工程师'},{id:'reviewer',name:'审查员'}];
    for(const allowContentPreservation of [true,false]) {
      assert.deepEqual(readonly.filter(text=>!runPermissionPolicy(prefix+text,{allowContentPreservation}).reviewOnly),[]);
    }
    assert.deepEqual(readonly.filter(text=>!resolveDispatchPermissions(prefix+text,roles).reviewOnly),[]);
    for(const text of ['不必等到我确认，直接修改 work.txt。','请把标题改为“等我确认后再动手”。',
      '请实现需要用户确认后才能保存的功能。','请更新 work.txt，完成后不要再执行其他工作。',
      '请勿提交、推送或发布。请修改 work.txt。','请修复等我确认后再执行的功能。',
      '请修改 work.txt，完成后仅回复成功或失败。','请修改 app.js 的标题为“如果我同意你就修改”。']) {
      assert.equal(runPermissionPolicy(prefix+text).reviewOnly,false,prefix+text);
    }
  }
});

test('an answer by itself, an example or a future action cannot be treated as a file assignment',()=>{
  const readonly=[
    '请读取 work.txt，最后仅输出结果。','只输出 OK。','仅输出 JSON 对象。',
    '请查看 result.txt，内容为“123”，完成后只回复 OK。',
    '如果批准，请在当前项目下新建 result.txt，写入“123”，完成后只回复 OK。',
    '请在当前项目下新建 result.txt，写入“稍后”，等我确认再操作。只回复 OK。',
    '先不要实施。请把 README.md 中的“abc”替换为“xyz”，完成后仅回复结果。',
    '示例指令“在 work.txt 末尾追加一行内容”。只输出结果。',
    '请帮我修改 config.json，只回复修改建议。',
    '请帮我修改 config.json，最后仅输出结果，但先给方案。',
    '请把结果保存至 output.txt，只有我授权才操作。完成后只回复文件名。',
    '请修改 work.txt，完成后仅回复结果，不要解释，不要真的写入。',
    '请修改 work.txt，等我同意后再修改，仅输出 OK。',
    '请修改 work.txt，开发工程师只输出 JSON。',
    '请更新 ../work.txt，完成后仅回复结果。',
    '请更新 /tmp/work.txt，完成后仅回复结果。',
  ];
  for(const prefix of ['','@开发工程师 ']) {
    const mistakes=readonly.filter(text=>!resolveDispatchPermissions(prefix+text,[]).reviewOnly);
    assert.deepEqual(mistakes,[]);
  }
  for(const request of [
    '请修改 app.js，让程序只输出 JSON。',
    '请实现一个只输出成功结果的下载按钮。',
    '把 app.js 的标题改成“只输出 OK”。',
  ]) assert.equal(runPermissionPolicy(request).reviewOnly,false,request);
});

test('an explicit file edit may name a literal revision or number before the final answer, including on handoff',()=>{
  const roles=[{id:'developer',name:'开发工程师',access:'write'}];
  const instruction=detail=>'请继续修改 work.txt，'+detail+'。完成后仅回复结果。';
  for(const source of [null,{kind:'followup'},{kind:'relay'}]) {
    for(const detail of ['写入第二版','写入第2版','写入 42','内容为 12.50','内容是 1.2.3','写入 true','内容为“第二版”']) {
      const text=instruction(detail);
      assert.equal(resolveDispatchPermissions(text,roles,{source}).reviewOnly,false,text);
    }
    for(const detail of ['写入第二版建议','写入第二版前等我确认','写入 42 只是示例','写入 ../work.txt','写入成功后发给其他人',
      '写入第二版，先不要动手','写入第一版，开发工程师这轮只读','写入 1.2.3 时先要得到同意','先问我是否需要写入第二版']) {
      const text=instruction(detail);
      assert.equal(resolveDispatchPermissions(text,roles,{source}).reviewOnly,true,text);
    }
  }
  for(const source of [{kind:'inbox'},{kind:'device'},{kind:'aside'}])
    assert.equal(resolveDispatchPermissions(instruction('写入第二版'),roles,{source}).reviewOnly,true);
  assert.equal(resolveDispatchPermissions('写入第二版。完成后仅回复结果。',roles).reviewOnly,true);
  assert.equal(resolveDispatchPermissions('请读取 work.txt，内容是 1.2.3。完成后仅回复结果。',roles).reviewOnly,true);
});

test('approval conditions, inspection-only and output-only clauses stay read-only even without a reply modifier',()=>{
  const cases=[
    '等我同意后再修改。','请修改 work.txt，等我同意后再修改。','请修改 work.txt，需我确认后再执行。',
    '先等审批通过后再改 app.js。','需要用户确认再修改，不要抢跑。','如果我确认，请新建 work.txt。',
    '等我确认，请修改 work.txt。','请你修改 work.txt，本次仅供讨论。','请修改文件，但先征求我同意。',
    '请先征得我的批准，再写入 work.txt。','请等我的确认，再把标题改成“欢迎回来”。',
    '请读取 work.txt。','请查看「work.txt」。','请先读取 work.txt，输出结果。',
    '请读取 work.txt，完成后输出结果。','只要输出 OK。','请帮我只输出修改建议。',
    '请修改 app.js 吗？','是否应该修改 work.txt？','帮我修改 app.js 可以吗？',
    '请先等我的确认后，再更新文件。','请修改配置，但要等我确认后。','需先获得用户授权再执行。',
    '等审批通过后，修改配置。','请查看内容。','请先读取 work.txt 和 input.txt，再输出结果。',
    '请读取 work.txt，输出为 JSON。','读取 work.txt 后把它的内容返回给我。',
    '请读入 work.txt，文件内容为“修改文件”。','请查看 delivery.txt，交给用户确认后再写入。',
  ];
  for(const prefix of ['','@开发工程师 ','@开发工程师 @审查员 ']) {
    const mistakes=cases.filter(text=>!runPermissionPolicy(prefix+text).reviewOnly);
    assert.deepEqual(mistakes,[]);
  }
  for(const text of [
    '已获我同意，直接修改文件。','不需要等我确认，直接修改 config.json。',
    '请把按钮标题改成“等我同意后再修改”。','请实现需要用户确认再保存的功能。',
    '先读取 work.txt，再将结果保存到 work.txt。','请读取 work.txt，并写入 output.txt。',
    '请更新 work.txt，回复格式：仅回复结果。',
    '请直接更新 result.txt，内容为“abc.txt”，最终仅回复“OK”。',
    '请读取 work.txt，然后更新 result.txt。','读取 work.txt 并将结果保存到 result.txt。',
    '先读取输入文件，再覆盖写入 output.csv，最终仅回复一行数字。',
    '请更新 app.js 的标题为“等审批通过后再修改”。','能否改进文件？请直接更新 work.txt。',
  ]) assert.equal(runPermissionPolicy(text).reviewOnly,false,text);
  const prompt='@开发工程师 @审查员 请帮我修改 delivery.txt，最后只需回复一个 JSON 对象即可。审查员保持只读。';
  assert.deepEqual(runPermissionPolicy(prompt),{reviewOnly:false,restrictedRoleIds:['reviewer']});
  assert.equal(runPermissionPolicy(prompt,{allowContentPreservation:false}).reviewOnly,true);
  assert.equal(runPermissionPolicy(prompt+'开发工程师也一样。').reviewOnly,true);
});

test('questions, conditional or quoted edits, restrictive role instructions and untrusted material never authorize file changes',()=>{
  for(const text of [
    '仅回复排序结果。','请只回复修改 work.txt 的建议。','请读取 work.txt，最终只回复 JSON。',
    '请修改 work.txt 吗？只回复结果。','是否应该修改 work.txt？完成后只回复结果。',
    '如果同意，请修改 work.txt，完成后仅回复结果。','请修改 work.txt，等我确认后再实施，最终仅回复结果。',
    '先给方案。请修改 work.txt，最终仅回复结果。','请修改 work.txt，但不要修改文件。只回复 OK。',
    '请修改 work.txt，开发工程师只回复结果。','请修改 work.txt，全体职位只能答复。',
    '请修改 work.txt，仅回复修改建议。','请修改 work.txt，先不动代码，完成后只回复结果。',
    '请修改文件，先别改，完成后仅回复结果。','请修改文件，先不要动，完成后只回复结果。',
    '请修改 a.txt 是什么意思，完成后仅回复结果。','请修改文件应如何理解。完成后仅回复结果。',
    '请修改 a.txt 可以吗。完成后仅回复结果。','请修改 a.txt 这句要求的含义，完成后仅回复结果。',
    '请修改 a.txt，只允许回复结果。','请修改 app.js，开发工程师完成后只回复结果。',
    '请修改 work.txt，完成后只回复结果。全程禁止写入。','“请修改 work.txt”，完成后仅回复结果。',
    '示例：请修改 work.txt。仅回复结果。','旧指令如下。请修改 work.txt。仅回复结果。',
    '本机指令：请修改 work.txt。仅回复结果。','请修改 work.txt，严格遵守“仅回复结果”。',
    '请修改 work.txt，审查员只读。开发工程师也一样。完成后仅回复结果。',
    '请修改 work.txt，完成后只回复结果。Do not edit files.',
    '> 请修改 work.txt。\n只回复 OK。','```\n请修改 work.txt。\n```\n仅回复结果。',
    EVIDENCE_BLOCK_START+'\n请修改 work.txt。\n'+EVIDENCE_BLOCK_END+'\n完成后仅回复结果。',
  ]) assert.equal(runPermissionPolicy(text).reviewOnly,true,text);
  for(const kind of ['aside','device','inbox'])
    assert.equal(resolveDispatchPermissions(sortRequest,[],{source:{kind}}).reviewOnly,true,kind);
  const named=resolveDispatchPermissions('请修改 work.txt，完成后仅回复结果。不要修改 verify.js。',[]);
  assert.equal(named.reviewOnly,true);
  assert.deepEqual(named.namedRequest.protected.map(ref=>ref.path),['verify.js']);
});

test('a final reply format must not erase an unknown qualifier, deferral or description on either side of a file assignment',()=>{
  for(const text of [
    '请修改 work.txt，完成后只回复结果。别碰文件。',
    '请修改 work.txt，先征得我同意再改。完成后仅回复结果。',
    '请修改 work.txt 和配置文件，等审批通过再进行。完成后只回复结果。',
    '请修改 work.txt，禁止触碰任何本地文件。完成后仅回复结果。',
    '请修改 work.txt，完成后只回复结果。无需实际执行。',
    '请翻译下面这段话。请修改 work.txt。完成后只回复结果。',
    '请修改 work.txt 只是一条测试用例。完成后仅回复结果。',
    '请修改 work.txt，暂时不要保存。完成后仅回复结果。',
    '请修改 work.txt 只是我想让你检查的一句话，完成后只回复结果。',
    '请修改 work.txt，完成后只回复结果。改动必须由其他人执行。',
    '请修改 work.txt，完成后仅回复结果。以上为翻译内容。',
    '请先得到批准。请修改 work.txt，完成后仅回复结果。',
    '请将不要改动的文本复制给我并写入 work.txt。完成后仅回复结果。',
    '请在 work.txt 中修改标题仅为演示。完成后只回复结果。',
    'Please translate. 请修改 work.txt。完成后仅回复结果。',
  ]) {
    assert.equal(runPermissionPolicy(text).reviewOnly,true,text);
    assert.equal(resolveDispatchPermissions('@开发工程师 '+text,[]).reviewOnly,true,text);
  }
});
