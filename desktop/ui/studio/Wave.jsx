import React,{useEffect,useRef} from 'react';

// One canvas behind the layout. The mesh never enters the React render loop.
export default function Wave({visible,still}) {
  const ref=useRef(null);
  useEffect(()=>{
    if(!visible) return;
    const canvas=ref.current;
    const context=canvas.getContext('2d');
    if(!context) return;
    const motion=matchMedia('(prefers-reduced-motion: reduce)');
    const contrast=matchMedia('(forced-colors: active)');
    let width,height,frame,last=0;
    function draw(now) {
      frame=0;
      if(document.hidden || contrast.matches || !width || !height) return;
      const animated=!still && !motion.matches;
      if(animated) frame=requestAnimationFrame(draw);
      if(animated && now-last<48) return;
      last=now;
      const t=animated?now*.00022:0;
      const {sin,cos,PI}=Math;
      context.clearRect(0,0,width,height);
      context.fillStyle='#a9bbd8';
      const amplitude=Math.min(height,width*.75);
      const spacing=Math.max(width<760?4:6,width/310);
      for(let x=-48;x<width+12;x+=spacing) {
        const u=x/width;
        const base=.067*sin(12*u+t)+.034*sin(17*u-1.1+t*.7);
        const tilt=.14*cos(9*u+1+t*.42);
        for(let j=0;j<=52;j++) {
          const v=j/52;
          const y=height*(width<760 ? .762 : .712)+amplitude*(base+tilt*(v-.5)+
            .046*sin(u*16-t*.6+v*3.8)+.084*sin(v*4.5+u*8+t));
          const shine=.5+.5*sin(u*12-v*3+t);
          const size=.72+.82*shine;
          context.globalAlpha=(.075+.39*shine)*(.3+.7*sin(v*PI)**.55);
          context.fillRect(x+v*34+sin(v*5+u*7+t)*9,y,size,size);
        }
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
