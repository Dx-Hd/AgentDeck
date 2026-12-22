'use strict';

// No Python application or database is executed. Only the HTTP contract of the
// revision editor is simulated; the page and its JS come from the project.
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
  async function respond(route,pathname) {
    const request=route.request();
    const send=(status,json)=>{
      calls.push(request.method()+' '+pathname+' '+status);
      return route.fulfill({status,json});
    };
    if(request.method()==='GET' && pathname==='/api/projects') {
      await send(200,{configured:false,dimensions:['剧情'],stages:['导入','分析'],projects:[{id:1,name:'隔离验收',head}]});
    } else if(request.method()==='GET' && pathname==='/api/projects/1') {
      if(offline) {offline=false;await send(503,{error:'模拟同步中断'});}
      else await send(200,snapshot());
    } else if(request.method()==='POST' && pathname==='/api/projects/1/revise') {
      const data=request.postDataJSON();
      attempts++;
      if(data.base!==head || data.body!==[draft,saved,conflict][attempts-1]) {
        await send(400,{error:'版本或正文不符'});
      } else if(attempts===1) await send(503,{error:'模拟网络中断'});
      else if(attempts===2) {body=saved;head++;await send(200,{head});}
      else {body=remote;head++;offline=true;await send(409,{error:'版本冲突'});}
    } else return false;
    return true;
  }
  async function exercise(page,check,checks) {
    const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
    await page.getByRole('tab',{name:'逐集三栏审改'}).click();
    await button('编辑修订').click();
    const editor=page.locator('#script-editor-input');
    await editor.fill(draft);
    await page.locator('#editor-dirty-hint').filter({hasText:'模拟网络中断'}).waitFor();
    check(await editor.inputValue()===draft && await page.locator('#btn-confirm-lock').isDisabled(),'自动保存失败后草稿丢失或定稿未锁定');
    checks.push('503 后保留草稿并锁定定稿');
    await editor.fill(saved);
    await page.locator('#editor-dirty-hint').filter({hasText:'已自动派生新版本'}).waitFor();
    check(await editor.inputValue()===saved && attempts===2 && body===saved,'自动保存重试未同步完整正文');
    checks.push('再次编辑后成功自动保存');
    await editor.fill(conflict);
    const refresh=button('刷新同步最新版本');
    await refresh.waitFor();
    const adopt=button('采用最新版本'),submit=button('保留本地草稿并提交为新版');
    check(await editor.inputValue()===conflict && await adopt.isDisabled() && await submit.isDisabled(),'409 后同步失败时未阻止覆盖');
    checks.push('409 后同步失败时禁止覆盖');
    await refresh.click();
    await button('对比本地草稿与最新版本').waitFor();
    check(await submit.isEnabled() && await adopt.isEnabled(),'同步恢复后操作未解锁');
    for(const compare of [false,true]) {
      const modal=page.locator('#modal');
      if(compare) await button('对比本地草稿与最新版本').click();
      await button('采用最新版本',compare?modal:page).click();
      await button('确认采用最新版本',modal).waitFor();
      await button('取消',modal).click();
      check(await editor.inputValue()===conflict && attempts===3 && body===remote,'取消采用最新版本后草稿被覆盖或发生重复提交');
    }
    checks.push('恢复同步后，冲突栏和差异弹窗均二次确认，取消保留本地草稿');
  }
  return {respond,exercise,calls};
}

module.exports={revisionScenario};
