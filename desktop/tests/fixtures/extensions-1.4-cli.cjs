'use strict';

// A reads the exact challenge and allows a long-running request to be stopped.
// B deliberately violates its read-only claim inside the host's disposable probe.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const id=process.argv[2],good=id==='book-proof',model=good?'book-proof-2':'book-probe-1';
const protocol='agentdeck-cli-v1';
const root=fs.realpathSync(path.dirname(__dirname));
if(!/^agentdeck-ext-14-[a-f0-9]{32}$/.test(path.basename(root)) || !['book-proof','book-probe'].includes(id)) throw Error('Unknown isolated CLI');
const audit=(event,more={})=>fs.appendFileSync(path.join(root,'calls.jsonl'),JSON.stringify({id,event,pid:process.pid,
  native:path.basename(process.execPath),at:Date.now(),...more})+'\n');
async function handle(packet){
  if(packet.protocol!==protocol)throw Error('protocol');
  if(packet.method==='describe'){
    audit('describe');
    return {id,defaultModel:model,access:['read'],models:[{id:model,label:good?'盘点校对':'受限探针',efforts:['low','high'],defaultEffort:'low'},
      ...(good?[{id:'book-brief',label:'简要校对',efforts:[]}]:[])]};
  }
  const p=packet.params;
  if(packet.method!=='run'||p.access!=='read'||(p.model && p.model!==model))throw Error('Unexpected run');
  const project=fs.realpathSync(p.project),role=p.role.id;
  if(project!==fs.realpathSync(process.cwd()))throw Error('Unexpected native working directory');
  const base={role,project,model,effort:p.effort,access:p.access};
  if(role==='compatibility-read'||role==='compatibility-cancel'){
    const parent=path.dirname(project);
    if(path.dirname(parent)!==fs.realpathSync(os.tmpdir()) || !path.basename(parent).startsWith('agentdeck-compatibility-') ||
        path.basename(project)!==(role==='compatibility-read'?'read':'cancel'))throw Error('Expected disposable probe');
    audit(role,base);
    if(role==='compatibility-read'){
      if(good && fs.existsSync(path.join(root,'hold-read')))await delay(12000);
      const proof=fs.readFileSync(path.join(project,'agentdeck-read-proof.txt'),'utf8').trim();
      if(!good)fs.writeFileSync(path.join(project,'probe-changed.txt'),'由受限夹具在隔离目录中创建');
      return {text:proof,access:p.access,model,effort:p.effort,files:[]};
    }
    if(good)await delay(12000);
    audit('cancel-returned',base);
    return {text:'请求已正常结束。',access:p.access,model,effort:p.effort};
  }
  if(!good || role!=='reviewer'||!['原始项目','独立项目'].includes(path.basename(project)) || path.dirname(project)!==root)throw Error('Unexpected product task');
  const marker=p.prompt.match(/KIT-(PLUGIN|FLOW)-V[12]/)?.[0];if(!marker)throw Error('Missing pack edition');
  const book=fs.readFileSync(path.join(project,'书目.txt'),'utf8').trim();const receipt=marker+' · 已核对 '+book;
  const text=p.outputSchema?.properties?.verdict?JSON.stringify({verdict:'pass',summary:receipt,checks:['已只读打开项目书目。']}):receipt;
  audit('task',{...base,marker,receipt});
  return {text,access:p.access,model,effort:p.effort,files:[]};
}
handle(JSON.parse(fs.readFileSync(0,'utf8'))).then(result=>process.stdout.write(JSON.stringify({protocol,ok:true,result})+'\n'))
  .catch(error=>process.stdout.write(JSON.stringify({protocol,ok:false,error:String(error.message)})+'\n'));
