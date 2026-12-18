const test=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const {join}=require('node:path');

const bundle=buildSync({
  stdin:{contents:`export {readConditions,conditionLines} from './DeliveryConditions.jsx';
    export {readChecklist} from './ChecklistEditor.jsx';`,resolveDir:join(__dirname,'../ui')},
  platform:'node',bundle:true,write:false,packages:'external',loader:{'.css':'empty'}
});
const editor={};
new Function('module','require',bundle.outputFiles[0].text)(editor,require);
const {readChecklist,readConditions,conditionLines}=editor.exports;
const save=items=>readChecklist(items,readConditions);
const manual=(text='要求')=>({id:crypto.randomUUID(),text,kind:'manual',required:true});

test('checklist preserves order, identity and original text without leaking inactive targets',()=>{
  const original=manual('  原文\n第二行  ');
  const file={...manual(),kind:'file',path:'out\\result.txt',contains:'完成',freshness:'changed',required:false};
  const reply={...manual(),kind:'reply',replyContains:'结果'};
  const script={...manual(),kind:'test',scriptId:'npm:test'};
  const draft=[script,reply,{...original,path:'ignored.txt',steps:[]},file];
  assert.deepEqual(save(draft),{version:1,items:[script,reply,original,{...file,path:'out/result.txt'}]});
  assert.equal(file.path,'out\\result.txt');
  assert.deepEqual(conditionLines(save([original])),['必需 · '+original.text]);
  assert.deepEqual(readConditions({path:'original.txt',contains:'',replyContains:'OK',freshness:'any'}),
    {path:'original.txt',contains:'',replyContains:'OK'});
});

test('checklist bounds, required flag, duplicate IDs and invalid targets',()=>{
  const item=manual();
  assert.throws(()=>save([]),/1 至 20/);
  assert.equal(save(Array.from({length:20},()=>manual('字'.repeat(1000)))).items.length,20);
  assert.throws(()=>save(Array.from({length:21},()=>manual())),/1 至 20/);
  assert.throws(()=>save([item,item]),/重复/);
  assert.throws(()=>save([{...item,required:false}]),/必需/);
  for(const invalid of [{text:' '},{text:'字'.repeat(1001)},{kind:'file',path:'../file'},
    {kind:'reply',replyContains:' '},{kind:'test',scriptId:'npm:start'}]) {
    assert.throws(()=>save([{...item,...invalid}]),/第 1 条/);
  }
});

test('browser preserves ordered interactions, requires final assertion and validates local targets',()=>{
  const steps=[{action:'fill',selector:'#query',value:'关键词'},{action:'click',selector:'#go'},
    {action:'assertText',selector:'#status',value:'完成'},{action:'assertCount',selector:'.item',value:'0'}];
  const browser={...manual(),kind:'browser',url:'http://localhost:3000/',steps};
  assert.deepEqual(save([browser]).items[0].steps,[...steps.slice(0,3),{...steps[3],value:0}]);
  assert.throws(()=>save([{...browser,steps:[...steps,steps[1]]}]),/最后一步/);
  assert.throws(()=>save([{...browser,url:'https://example.com'}]),/本机/);
  assert.throws(()=>save([{...browser,steps:[]}]),/步骤/);
});
