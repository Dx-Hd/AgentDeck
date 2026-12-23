'use strict';

// No Python application or database is executed. Only the HTTP contract of the
// revision editor is simulated; the page and its JS come from the project.
function jsonResponse(status, json) {
  return {
    status,
    contentType: 'application/json; charset=utf-8',
    body: Buffer.from(JSON.stringify(json), 'utf8'),
  };
}

function revisionScenario() {
  const initial='第1集 试验\n第1场 室内\n测试角色：初始台词';
  const draft=initial+'，本地修改';
  const saved=draft+'，再次编辑';
  const conflict=saved+'，待比对';
  const remote=initial+'，其他窗口修改';
  let head=2,body=initial,offline=false,attempts=0;
  function snapshot() {
    const outline=[{number:1,title:'试验',line:1,scenes:[{number:1,title:'室内',id:'s1',line:2,
      paragraphs:[{id:'p1',line:3,text:body.split('\n')[2]}]}]}];
    return {id:1,name:'隔离验收',head,confirmed:null,lock:null,
      current:{v:head,source:'revise',outline,body,report:false,job:null},
      history:Array.from({length:head},(_,i)=>({v:head-i,source:'revise',chars:body.length}))};
  }
  const calls=[];
  function respond(method,pathname,postData) {
    const send=(status,json)=>{
      calls.push(method+' '+pathname+' '+status);
      return jsonResponse(status,json);
    };
    if(method==='GET' && pathname==='/api/projects') {
      return send(200,{configured:false,dimensions:['剧情'],stages:['导入','分析'],projects:[{id:1,name:'隔离验收',head}]});
    }
    if(method==='GET' && pathname==='/api/projects/1') {
      if(offline) {offline=false;return send(503,{error:'模拟同步中断'});}
      return send(200,snapshot());
    }
    if(method==='POST' && pathname==='/api/projects/1/revise') {
      const data=JSON.parse(postData || '{}');
      attempts++;
      if(data.base!==head || data.body!==[draft,saved,conflict][attempts-1]) {
        return send(400,{error:'版本或正文不符'});
      }
      if(attempts===1) return send(503,{error:'模拟网络中断'});
      if(attempts===2) {body=saved;head++;return send(200,{head});}
      body=remote;head++;offline=true;return send(409,{error:'版本冲突'});
    }
    return null;
  }
  async function exercise(cdp,check,checks) {
    await cdp.clickRole('tab','逐集三栏审改');
    await cdp.clickRole('button','编辑修订');
    const editor='#script-editor-input';
    await cdp.fillSelector(editor,draft);
    await cdp.waitForText('#editor-dirty-hint','模拟网络中断');
    check(await cdp.inputValue(editor)===draft && await cdp.isDisabledSelector('#btn-confirm-lock'),'自动保存失败后草稿丢失或定稿未锁定');
    checks.push('503 后保留草稿并锁定定稿');
    await cdp.fillSelector(editor,saved);
    await cdp.waitForText('#editor-dirty-hint','已自动派生新版本');
    check(await cdp.inputValue(editor)===saved && attempts===2 && body===saved,'自动保存重试未同步完整正文');
    checks.push('再次编辑后成功自动保存');
    await cdp.fillSelector(editor,conflict);
    await cdp.waitForRoleButton('刷新同步最新版本');
    check(await cdp.inputValue(editor)===conflict && await cdp.isDisabledRoleButton('采用最新版本') && await cdp.isDisabledRoleButton('保留本地草稿并提交为新版'),'409 后同步失败时未阻止覆盖');
    checks.push('409 后同步失败时禁止覆盖');
    await cdp.clickRole('button','刷新同步最新版本');
    await cdp.waitForRoleButton('对比本地草稿与最新版本');
    check(!(await cdp.isDisabledRoleButton('保留本地草稿并提交为新版')) && !(await cdp.isDisabledRoleButton('采用最新版本')),'同步恢复后操作未解锁');
    for(const compare of [false,true]) {
      const scope=compare?'#modal':undefined;
      if(compare) await cdp.clickRole('button','对比本地草稿与最新版本');
      await cdp.clickRole('button','采用最新版本',scope);
      await cdp.waitForRoleButton('确认采用最新版本','#modal');
      await cdp.clickRole('button','取消','#modal');
      check(await cdp.inputValue(editor)===conflict && attempts===3 && body===remote,'取消采用最新版本后草稿被覆盖或发生重复提交');
    }
    checks.push('恢复同步后，冲突栏和差异弹窗均二次确认，取消保留本地草稿');
  }
  return {respond,exercise,calls};
}

module.exports={revisionScenario};
