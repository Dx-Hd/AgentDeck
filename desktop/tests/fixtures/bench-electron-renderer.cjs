'use strict';

// Runs in the real workbench renderer. Do not call the preload API or request
// additional snapshots here: the page must obtain the history through its own IPC.
async function measureView({action,id,title,last,writer,prefix,tail}) {
  const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const byId=key=>document.querySelector('[data-testid="'+key+'"]');
  const article=()=>byId('reply-'+writer);
  const answer=()=>article()?.querySelector('.rich-text');
  const labels=()=>[...article()?.querySelectorAll('button') || []];
  const notice=()=>document.querySelector('[role=alert]')?.innerText?.slice(0,120) || '';
  function exposed(node) {
    if(!node?.checkVisibility({visibilityProperty:true,opacityProperty:true})) return false;
    const box=node.getBoundingClientRect();
    const x=Math.max(0,box.left),y=Math.max(0,box.top);
    const w=Math.min(innerWidth,box.right)-x,h=Math.min(innerHeight,box.bottom)-y;
    if(w<2 || h<2) return false;
    return [0.1,0.35,0.6,0.9].some(portion=>node.contains(document.elementFromPoint(x+w/2,y+h*portion)));
  }
  let control;
  if(action==='switch') control=byId('thread-'+id);
  if(action==='expand') control=labels().find(button=>button.textContent==='展开完整回复');
  if(action!=='first') {
    if(!control || control.disabled || control.getAttribute('aria-current')==='page') throw Error('历史交互入口不可用。');
    control.scrollIntoView({block:'center',behavior:'instant'});
    await frame();
    if(!exposed(control)) throw Error('历史交互入口被遮挡。');
  }
  const start=performance.now();
  control?.click();
  let frames=0,consecutive=0,elapsed;
  do {
    await frame();
    frames++;
    const chosen=document.querySelector('.history-item[aria-current=page]');
    const text=answer()?.textContent || '';
    const ready=document.visibilityState==='visible' && chosen?.dataset.testid==='thread-'+id &&
      chosen.querySelector('.history-item-title')?.textContent===title &&
      document.querySelector('.transcript-inner > .run-block:last-child')===byId('run-'+last) &&
      byId('final-result-'+last)?.dataset.stepId===writer && text.startsWith(prefix) &&
      (action==='expand'?text.endsWith(tail) && labels().some(button=>button.textContent==='收起长回复'):text.endsWith('…')) &&
      exposed(answer());
    consecutive=ready?consecutive+1:0;
    elapsed=performance.now()-start;
    if(elapsed>12000) throw Error('等待历史详情超时 '+JSON.stringify({action,id,frames,selected:chosen?.dataset.testid,
      replyLength:text.length,visible:exposed(answer()),state:document.visibilityState,notice:notice(),
      document:location.pathname.split('/').slice(-2),api:typeof window.agentDeck,rows:document.querySelectorAll('.history-item').length,
      first:document.querySelector('.history-item')?.dataset.testid,last:localStorage.getItem('agentdeck:last-thread'),
      groups:document.querySelectorAll('.project-group').length,transcript:document.querySelector('.transcript')?.innerText?.slice(0,110),
      root:document.querySelector('#root')?.innerText?.slice(0,160),loaded:document.readyState}));
  } while(consecutive<2);
  return {elapsed,frames};
}

// Read only after each timed interaction. Compare text and IDs against the
// fixture, not just the other build: two empty or stale pages are never a pass.
function readView(sidebar) {
  const item=document.querySelector('.history-item[aria-current=page]');
  const screen={id:item.dataset.testid.slice('thread-'.length),title:item.querySelector('.history-item-title').textContent,
    project:item.closest('[data-testid="project-group"]').dataset.project,
    runs:[...document.querySelectorAll('.transcript-inner > .run-block')].map(block=>({
      id:block.dataset.testid.slice('run-'.length),prompt:block.querySelector('.user-bubble')?.textContent,
      writer:block.querySelector('[data-final-delivery]')?.dataset.stepId,
      text:block.querySelector('[data-final-delivery] .step-response .rich-text')?.textContent,
      review:block.querySelector('.collaboration-process .step-response .rich-text')?.textContent,
    }))};
  if(sidebar) screen.sidebar=[...document.querySelectorAll('[data-testid="project-group"]')].map(group=>({
    project:group.dataset.project,more:Number(group.querySelector('.history-older > span')?.textContent),
    threads:[...group.querySelectorAll('.history-item')].map(row=>[row.dataset.testid,row.querySelector('.history-item-title').textContent]),
  }));
  return screen;
}

module.exports={measureView,readView};
