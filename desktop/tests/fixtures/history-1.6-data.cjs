'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');

const sha = value => createHash('sha256').update(value).digest('hex');
const number = index => String(index).padStart(3, '0');
const section = (type, index, round) => 'H16'+type+'-'+number(index)+'-'+round;
const threadCount = 500;
const projectNames = ['青鸟书店','白鹿展厅','山岚图书馆','长街档案室','海湾阅览室','星河编辑部'];
const names = ['青鸟书店收货记录','白鹿展厅周末灯箱'];
function id(key) {
  const value=sha(key);
  return [value.slice(0,8),value.slice(8,12),'4'+value.slice(13,16),'a'+value.slice(17,20),value.slice(20,32)].join('-');
}

function seed(bundle, folder) {
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
  const projectRoot=path.join(folder,'projects');
  fs.mkdirSync(projectRoot);
  const projects=projectNames.map((name,index)=>{
    const root=path.join(projectRoot,name);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root,'馆藏码.txt'),'BOOK-'+index+'-'+sha(path.basename(folder)+name).slice(0,12)+'\n');
    fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'history-'+index,version:'1.0.0',scripts:{test:'node -e "process.exit(0)"'}}));
    return root;
  });
  const profile=path.join(folder,'profile'),database=path.join(profile,'workspace.sqlite');
  const script=path.join(folder,'offline.cjs');
  fs.copyFileSync(path.join(__dirname,'history-1.6-cli.cjs'),script);
  const store=new Store(database),selected=[],stats={threads:threadCount,projects:projects.length,runs:0,steps:0,utf8BodyBytes:0};
  try {
    const executable=fs.realpathSync(process.execPath);
    store.set('project',projects[0]);
    store.set('tools',{codex:path.join(folder,'absent-codex.exe'),antigravity:path.join(folder,'absent-agy.exe')});
    store.set('cliAdaptersV1',[{id:'history-offline',name:'离线编目 CLI',schemaVersion:1,protocol:'agentdeck-cli-v1',
      executable,args:[script],access:['read'],revision:'fixture-v1'}]);
    for(const roleId of ['manager','reviewer'])store.updateRole({id:roleId,provider:'history-offline',model:'catalog-1',effort:''});
    const roles=[store.findRole('developer'),store.findRole('reviewer')];
    store.db.exec('BEGIN');
    for(let index=0;index<threadCount;index++){
      const project=projects[index%projects.length], title=index<2?'深藏索引 · '+names[index]:'馆藏编目 '+number(index)+' · '+path.basename(project);
      const clock=Date.UTC(2024,0,1,8)+index*600_000, thread={id:id('archive16/thread/'+index),title,project,createdAt:clock,runs:[]};
      const rounds=2+index%2, file='馆藏/'+number(index)+'.txt';
      for(let round=0;round<rounds;round++){
        const start=clock+round*50_000, key=index+'/'+round;
        const mark=type=>section(type,index,round);
        const output=[mark('BODY')+' 复核记录。',...Array.from({length:105+(index%10)},(_,n)=>
          '第 '+(n+1)+' 项。已核对旧馆藏目录、交接表的页码及本次盘点的签字记录。'),mark('TAIL')+' 正文末行。'].join('\n');
        const diff=['diff --git a/'+file+' b/'+file,'--- a/'+file,'+++ b/'+file,'@@ -1,95 +1,95 @@',
          ...Array.from({length:95},(_,n)=>'-旧的登记项 '+n+'，页码待校\n+'+(n===0?mark('DIFF')+' ':'')+'新的登记项 '+n+'，页码已校')].join('\n');
        const step=(role,kind,name,extra)=>({id:id('archive16/'+key+'/'+name),roleId:role.id,roleName:role.name,role,provider:role.provider,model:role.model,effort:'',
          kind,access:role.access,goal:name,dependsOn:[],state:'completed',detail:'已完成',error:'',sessionId:'',
          attempt:1,startedAt:start+100,finishedAt:start+3000,files:[],output:'',diff:'',...extra});
        const writer=step(roles[0],'work','馆藏订正',{files:[file],output,diff});
        const reviewer=step(roles[1],'review','核对交付',{dependsOn:[writer.id],output:mark('REVIEW')+' 核对完成。',verdict:'pass'});
        const run={id:id('archive16/'+key+'/run'),createdAt:start,finishedAt:start+4000,state:'completed',error:'',reviewOnly:false,noDelegation:false,
          prompt:mark('PROMPT')+' 核对馆藏与交接，并保存结果。',roles,mentions:roles.map(role=>role.id),steps:[writer,reviewer]};
        if(index<2 && round===rounds-1) {
          const record={id:id('archive16/'+key+'/test'),kind:'test',state:'passed',startedAt:start+4500,finishedAt:start+4530,
            scriptId:'npm:test',command:'npm test',exitCode:0,log:mark('LOG')+' 已归档的本机验证记录。'};
          run.acceptance={path:file,replyContains:'核对完成。',freshness:'any'};
          run.deliveryChecks=[{state:'passed',fileState:'passed',checkedAt:start+4300,bytes:120,sha256:sha(output),detail:mark('CHECK')+' 已归档的交付复核。'}];
          run.verifications=[record];
          selected.push({index,id:thread.id,title,project,runId:run.id,stepId:writer.id,recordId:record.id,rounds,
            body:mark('BODY'),tail:mark('TAIL'),diff:mark('DIFF'),receipt:mark('CHECK'),verification:mark('LOG'),
            outputSHA256:sha(output),diffSHA256:sha(diff),proof:fs.readFileSync(path.join(project,'馆藏码.txt'),'utf8').trim()});
        }
        thread.runs.push(run);
        stats.runs++;stats.steps+=run.steps.length;
      }
      thread.updatedAt=thread.runs.at(-1).finishedAt;
      stats.utf8BodyBytes+=Buffer.byteLength(JSON.stringify(thread));
      store.save(thread);
    }
    store.db.exec('COMMIT');
  } finally {store.close();}
  assert.equal(selected.length,2);
  return {profile,database,projects,selected,stats};
}

module.exports={seed,sha};
