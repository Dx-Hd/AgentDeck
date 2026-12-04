'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');

async function run({protocol,method,params}) {
  const id='copy-delivery-test',model='copy-local';
  if(protocol!=='agentdeck-cli-v1') throw new Error('Unexpected CLI protocol');
  if(method==='describe') return {id,access:['read','write'],defaultModel:model,models:[{id:model}]};
  if(method!=='run' || params.model!==model) throw new Error('Unexpected CLI request');
  const {role,outputSchema}=params;
  const schema=outputSchema?.properties;
  let text;
  if(schema?.tasks) {
    text=JSON.stringify({reply:'本轮分工说明',tasks:[
      {key:'work',role:'developer',goal:'提供开发结果',after:[]},
      {key:'review',role:'reviewer',goal:'独立核对结果',after:['work']},
    ]});
  } else if(schema?.verdict) {
    text=JSON.stringify({verdict:'pass',summary:'本轮审查经过',checks:[]});
  } else if(role.id==='manager') {
    const release=path.join(__dirname,'release-copy-summary');
    const deadline=Date.now()+15000;
    while(!fs.existsSync(release) && Date.now()<deadline) await delay(30);
    if(!fs.existsSync(release)) throw new Error('Timed out waiting to complete the summary');
    text='  多职位最终回复 🧭\r\n\r\n'+('- 正文保留空格  \n').repeat(270)+'\r\n结尾  \r\n';
  } else if(schema?.action && role.id==='developer') {
    text=JSON.stringify({protocol:schema.protocol.enum[0],stepId:schema.stepId.enum[0],action:'complete',
      reply:'  普通单职位最终回复 🧭\r\n\r\n- 单独一轮  \n',targetRoleId:'',goal:''});
  } else if(role.id==='developer') {
    text='本轮实施经过';
  } else {
    throw new Error('Unexpected CLI role '+role.id);
  }
  return {text,model,access:params.access};
}

const request=JSON.parse(fs.readFileSync(0,'utf8'));
run(request).then(result=>{
  process.stdout.write(JSON.stringify({protocol:request.protocol,ok:true,result})+'\n');
},error=>{
  process.stdout.write(JSON.stringify({protocol:request.protocol,ok:false,error:error.message})+'\n');
});
