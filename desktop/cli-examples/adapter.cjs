'use strict';

// A working offline bridge, for inspecting the message exchange before binding a real vendor CLI.
const fs=require('node:fs');
const protocol='agentdeck-cli-v1';
const id='local-demo', model='local-echo';
function handle(message) {
  if(message.protocol!==protocol) throw new Error('Unsupported protocol');
  if(message.method==='describe') return {id,access:['read'],defaultModel:model,models:[{id:model,label:'本地回显'}]};
  const p=message.params;
  if(message.method!=='run' || p.access!=='read') throw new Error('This example only supports read requests');
  if((p.model && p.model!==model) || p.effort) throw new Error('Unknown model or effort');
  const check=p.prompt.match(/AGENTDECK_CONNECTION_OK_[a-f0-9]{32}/);
  const text=check?check[0]:'本地回显示例已接收「'+p.role.name+'」的只读请求。';
  return {text,model,access:'read'};
}
try {
  const message=JSON.parse(fs.readFileSync(0,'utf8'));
  process.stdout.write(JSON.stringify({protocol,ok:true,result:handle(message)})+'\n');
} catch(error) {
  process.stdout.write(JSON.stringify({protocol,ok:false,error:error.message})+'\n');
}
