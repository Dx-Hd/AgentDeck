import React,{useEffect,useRef} from 'react';

// Precomputed vertical samples and alpha-bucketed batch rendering keep the
// mesh down to 8 canvas fill calls per frame.
const ROWS=52;
const BUCKETS=8;
const vTable=Float32Array.from({length:ROWS+1},(_,j)=>j/ROWS);
const envTable=Float32Array.from({length:ROWS+1},(_,j)=>.3+.7*Math.sin(vTable[j]*Math.PI)**.55);
const bucketAlpha=Float32Array.from({length:BUCKETS},(_,b)=>Math.min(.48,(b+.5)/BUCKETS*.465));

export default function Wave({visible,still}) {
  const ref=useRef(null);
  useEffect(()=>{
    if(!visible) return;
    const canvas=ref.current;
    const context=canvas.getContext('2d');
    if(!context) return;
    const motion=matchMedia('(prefers-reduced-motion: reduce)');
    const contrast=matchMedia('(forced-colors: active)');
    const buckets=Array.from({length:BUCKETS},()=>[]);
    let width,height,frame,last=0;
    function draw(now) {
      frame=0;
      if(document.hidden || contrast.matches || !width || !height) return;
      const animated=!still && !motion.matches;
      if(animated) frame=requestAnimationFrame(draw);
      if(animated && now-last<48) return;
      last=now;
      const t=animated?now*.00022:0;
      const {sin,cos}=Math;
      context.clearRect(0,0,width,height);
      context.fillStyle='#a9bbd8';
      const amplitude=Math.min(height,width*.75);
      const spacing=Math.max(width<760?4:6,width/310);
      const yBase=height*(width<760 ? .762 : .712);
      for(let b=0;b<BUCKETS;b++) buckets[b].length=0;
      for(let x=-48;x<width+12;x+=spacing) {
        const u=x/width;
        const base=.067*sin(12*u+t)+.034*sin(17*u-1.1+t*.7);
        const tilt=.14*cos(9*u+1+t*.42);
        const u16=u*16-t*.6;
        const u8=u*8+t;
        const u12=u*12+t;
        const u7=u*7+t;
        for(let j=0;j<=ROWS;j++) {
          const v=vTable[j];
          const y=yBase+amplitude*(base+tilt*(v-.5)+.046*sin(u16+v*3.8)+.084*sin(v*4.5+u8));
          const shine=.5+.5*sin(u12-v*3);
          const size=.72+.82*shine;
          const alpha=(.075+.39*shine)*envTable[j];
          const bi=Math.min(BUCKETS-1,Math.max(0,Math.floor(alpha/.465*BUCKETS)));
          buckets[bi].push(x+v*34+sin(v*5+u7)*9,y,size);
        }
      }
      for(let b=0;b<BUCKETS;b++) {
        const list=buckets[b];
        if(!list.length) continue;
        context.globalAlpha=bucketAlpha[b];
        context.beginPath();
        for(let k=0;k<list.length;k+=3) context.rect(list[k],list[k+1],list[k+2],list[k+2]);
        context.fill();
      }
    }
    function restart() {
      cancelAnimationFrame(frame);
      width=canvas.clientWidth;
      height=canvas.clientHeight;
      const scale=Math.min(devicePixelRatio,1.5,2560/width);
      canvas.width=Math.round(width*scale);
      canvas.height=Math.round(height*scale);
      context.setTransform(scale,0,0,scale,0,0);
      last=-Infinity;
      draw(performance.now());
    }
    const observer=new ResizeObserver(restart);
    observer.observe(canvas);
    document.addEventListener('visibilitychange',restart);
    motion.addEventListener('change',restart);
    contrast.addEventListener('change',restart);
    return ()=>{
      observer.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange',restart);
      motion.removeEventListener('change',restart);
      contrast.removeEventListener('change',restart);
    };
  },[visible,still]);
  return visible?<canvas className={'studio-wave'+(still?' still':'')} ref={ref} aria-hidden="true"/>:null;
}
