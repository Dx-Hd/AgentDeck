'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {runInNewContext}=require('node:vm');
const {webcrypto}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {DeviceBridge}=require('../core/device-bridge.cjs');

async function until(predicate,feedback) {
  const deadline=Date.now()+5000;
  while(!predicate()) {
    if(Date.now()>deadline) assert.fail(feedback.textContent || '未收到设备回执');
    await delay(5);
  }
}

function mobileDocument() {
  const nodes=new Map();
  function element(tag) {
    return {tag,dataset:{},children:[],value:'',isConnected:true,
      append(...children) {this.children.push(...children);},
      replaceChildren(...children) {this.children=children;},
      setAttribute(key,value) {this[key]=value;},
      addEventListener(name,handler) {this[name]=handler;},
    };
  }
  const byId=id=>{
    if(!nodes.has(id)) nodes.set(id,element(id));
    return nodes.get(id);
  };
  const flatten=node=>[node,...node.children.filter(child=>typeof child==='object').flatMap(flatten)];
  const all=()=>flatten(byId('tasks'));
  return {getElementById:byId,createElement:element,addEventListener(){},
    querySelectorAll:selector=>all().filter(node=>selector.split(',').includes(node.tag)),
    control:id=>all().find(node=>node.dataset.testid==='device-'+id),
    text:()=>all().map(node=>node.textContent).join(' '),
  };
}

test('手机脚本通过真实回环签名提交四种动作，兼容旧摘要，撤权后清除任务与输入',async context=>{
  const submitted=[];
  const ref='ab12',version='revision',checked={passed:1,failed:0,unverified:1};
  const original={ref,version,checked,state:'interrupted',round:1,kind:'只读任务',actions:[]};
  const actionNames=['decision','rework','resume','cancel'];
  const permissions=Object.fromEntries(actionNames.map(action=>[action,true]));
  const task={...original,progress:{completed:1,total:3},risks:['待决策','内部原因正文'],
    changes:{files:1,added:2,removed:1,path:'private.js'},actions:[
      ...actionNames.map(action=>({action,id:action+'-id',...(action==='rework'?{item:2}:{})})),
      {action:'reply',id:'unauthorized'},
    ]};
  const bridge=new DeviceBridge({
    onState:async device=>({projectRef:'project',deviceId:device.id,expiresAt:device.expiresAt,permissions,
      tasks:[task,{...original,ref:'legacy'}]}),
    onAction:async(device,body)=>{submitted.push(body);return {state:'applied',duplicate:false};},
  });
  context.after(()=>bridge.close());
  const {url,code}=await bridge.open();
  const {origin}=new URL(url);
  const document=mobileDocument(),byId=document.getElementById,feedback=byId('feedback');
  const script=await (await fetch(url+'client.js')).text();
  runInNewContext(script,{crypto:webcrypto,document,location:{origin},window:{addEventListener(){}},
    fetch:(endpoint,options)=>fetch(origin+endpoint,{...options,headers:{...options.headers,Origin:origin}}),
    TextEncoder,Uint8Array,btoa,AbortController,setTimeout:()=>0,clearTimeout(){}},{timeout:3000});
  byId('code').value=code;
  byId('connect').click();
  await until(()=>byId('pair').hidden,feedback);
  assert.ok(document.control('row-legacy'));
  assert.equal(document.control('reply-'+ref),undefined);
  assert.match(document.text(),/步骤 1 \/ 3.*1 个文件.*＋2.*−1.*待决策/);
  assert.doesNotMatch(document.text(),/内部原因正文|private\.js/);
  for(const action of actionNames) {
    if(action==='decision') document.control('decision-text-'+ref).value='  请本机核对  ';
    const button=document.control(action+'-'+ref+(action==='rework'?'-2':''));
    const count=submitted.length;
    button.click();
    button.click();
    await until(()=>submitted.length>count && feedback.textContent.includes('已完成'),feedback);
    assert.equal(submitted.length,count+1);
    assert.deepEqual(submitted.at(-1),{id:action+'-id',ref,version,action,...(action==='decision'?{text:'请本机核对'}:{})});
  }
  document.control('decision-text-'+ref).value='待清理输入';
  bridge.revoke(bridge.devices()[0].id);
  byId('refresh').click();
  await until(()=>byId('summary').hidden,feedback);
  assert.equal(document.control('decision-text-'+ref),undefined);
  assert.equal(byId('overview').textContent,'');
  assert.ok(!document.text().includes(ref));
});
