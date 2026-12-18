'use strict';

// Evaluated only in the disposable renderer. Never request a workspace
// snapshot, set an input's value or update the React store from this file.
async function visible({id,run,writer,active,draft,action,expect}) {
  const byId=key=>document.querySelector('[data-testid="'+key+'"]');
  const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  function exposed(node) {
    if(!node?.checkVisibility({visibilityProperty:true,opacityProperty:true})) return false;
    const box=node.getBoundingClientRect();
    const x=Math.max(0,box.left),y=Math.max(0,box.top);
    const w=Math.min(innerWidth,box.right)-x,h=Math.min(innerHeight,box.bottom)-y;
    return w>=2 && h>=2 && [0.1,0.35,0.6,0.9].some(ratio=>
      node.contains(document.elementFromPoint(x+w/2,y+h*ratio)));
  }
  const article=()=>byId('reply-'+writer);
  let start=performance.now();
  if(action==='switch' || action==='expand') {
    const button=action==='switch'?byId('thread-'+id):
      [...article()?.querySelectorAll('button') || []].find(node=>node.textContent==='展开完整回复');
    if(!button || button.disabled || button.getAttribute('aria-current')==='page') throw Error('无可操作的历史入口');
    button.scrollIntoView({block:'center',behavior:'instant'});
    await frame();
    if(!exposed(button)) throw Error('历史入口不可见');
    start=performance.now();
    button.click();
  }
  const input=action==='input'?window[Symbol.for('conversation-trace')]:null;
  if(action==='input' && (!input?.trusted || input.count!==1 || input.text!==draft))
    throw Error('没有收到唯一且完整的 Chromium 输入事件');
  if(input) start=input.started;
  let frames=0,consecutive=0,prior=start,maxGapMs=0;
  for(;;) {
    await frame();
    const at=performance.now();
    maxGapMs=Math.max(maxGapMs,at-prior);prior=at;frames++;
    const selected=document.querySelector('.history-item[aria-current="page"]');
    const latest=document.querySelector('.transcript-inner > .run-block:last-child');
    const output=article()?.querySelector('.rich-text');
    const prompt=byId('prompt');
    const ready=document.visibilityState==='visible' && selected?.dataset.testid==='thread-'+id &&
      latest===byId('run-'+run) && latest?.contains(output) && exposed(output) &&
      Boolean(byId('stop'))===active && Boolean(byId('send'))!==active &&
      output.textContent===expect && prompt?.value===draft &&
      (!input || input.count===1 && document.activeElement===prompt && exposed(prompt) &&
        byId('send-supplement')?.disabled===false && prompt.selectionStart===draft.length && prompt.selectionEnd===draft.length);
    consecutive=ready?consecutive+1:0;
    if(consecutive>=2) return {action,frames,elapsedMs:at-start,maxGapMs};
    if(at-start>8500) throw Error('对话未按期呈现 '+JSON.stringify({action,frames,
      selected:selected?.dataset.testid==='thread-'+id,last:latest===byId('run-'+run),active:!!byId('stop'),
      textLength:output?.textContent.length,shown:exposed(output),draftLength:prompt?.value.length,
      inputActive:prompt===document.activeElement,errors:document.querySelectorAll('[role=alert]').length}));
  }
}

async function aimInput() {
  const prompt=document.querySelector('[data-testid="prompt"]');
  const sample=()=>{
    const {x,y,width,height}=prompt.getBoundingClientRect();
    const point={x:Math.round(x+width/2),y:Math.round(y+height/2)};
    return document.hasFocus() && !prompt.readOnly && !prompt.disabled && prompt.value==='' &&
      document.elementFromPoint(point.x,point.y)===prompt?point:null;
  };
  let previous;
  for(let i=0;i<120;i++) {
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const current=sample();
    if(current && previous && previous.x===current.x && previous.y===current.y) return current;
    previous=current;
  }
  throw Error('输入框没有稳定的点击位置');
}

function armInput(before) {
  const prompt=document.querySelector('[data-testid="prompt"]');
  if(!document.hasFocus() || !prompt || document.activeElement!==prompt || prompt.value!==before)
    throw Error('选中对话的输入焦点或上一步草稿不符');
  const key=Symbol.for('conversation-trace');
  if(!window[key]) prompt.addEventListener('input',event=>{
    const sample=window[key];
    sample.count++;
    sample.started=event.timeStamp;
    sample.trusted=event.isTrusted;
    sample.text=event.target.value;
  },true);
  window[key]={count:0};
}

function readScreen() {
  const selected=document.querySelectorAll('.history-item[aria-current="page"]');
  if(selected.length!==1) throw Error('当前对话不唯一');
  const [row]=selected;
  if(localStorage.getItem('agentdeck:last-thread')!==row.dataset.testid.slice('thread-'.length))
    throw Error('保存的会话与选中内容不一致');
  return {id:row.dataset.testid.slice('thread-'.length),title:row.querySelector('.history-item-title').textContent,
    project:row.closest('[data-testid="project-group"]').dataset.project,
    draft:document.querySelector('[data-testid="prompt"]').value,
    runs:[...document.querySelectorAll('.transcript-inner > .run-block')].map(block=>({
      id:block.dataset.testid.slice('run-'.length),prompt:block.querySelector('.user-bubble').textContent,
      replies:[...block.querySelectorAll('article.step-response')].map(article=>[
        article.dataset.testid.slice('reply-'.length),article.querySelector('.rich-text').textContent,
      ]).sort(([a],[b])=>a<b?-1:a>b?1:0),
    }))};
}

module.exports={visible,aimInput,armInput,readScreen};
