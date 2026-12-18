'use strict';

const {schedule,journal,inspect,beijing}=require('./fixtures/overnight-goal-record.cjs');
const {exercise}=require('./fixtures/overnight-goal-run.cjs');

const help=[
  'node desktop/tests/soak-goal-overnight.cjs --quick',
  'node desktop/tests/soak-goal-overnight.cjs --overnight',
  'node desktop/tests/soak-goal-overnight.cjs --check <本机日志目录>',
].join('\n');

function parse(args) {
  if(!args.length || args.length===1 && args[0]==='--help') return {mode:'help'};
  if(args.length===1 && ['--quick','--overnight'].includes(args[0])) return {mode:args[0].slice(2)};
  if(args.length===2 && args[0]==='--check' && args[1] && !args[1].startsWith('-')) return {mode:'check',dir:args[1]};
  throw new Error(help);
}

async function run(mode,{signal,onWait,announce}={}) {
  const plan=schedule(Date.now(),mode);
  const log=journal(plan);
  const stop=new AbortController();
  const deadline=setTimeout(()=>stop.abort(new Error('已到验收截止时间。')),plan.deadline-Date.now());
  // The CLI has a final watchdog beyond the cooperative deadline, including
  // clean-up. Library users and node:test never terminate their parent.
  const hard=require.main===module?setTimeout(()=>process.exit(124),plan.deadline-Date.now()+15000):null;
  try {
    announce?.(log.dir,plan);
    await exercise(plan,log,signal?AbortSignal.any([signal,stop.signal]):stop.signal,onWait);
    stop.signal.throwIfAborted();
    return inspect(log.dir);
  } catch(error) {
    log.add('incomplete',{message:String(error.message).slice(0,500)});
    error.logDir=log.dir;
    throw error;
  } finally {
    clearTimeout(deadline);
    clearTimeout(hard);
    log.close();
  }
}

async function main(args) {
  const {mode,dir}=parse(args);
  if(mode==='help') return console.log(help);
  const stop=new AbortController();
  const cancel=()=>stop.abort(new Error('人工中断验收。'));
  const signals=['SIGTERM','SIGINT','SIGHUP'];
  for(const signal of signals) process.on(signal,cancel);
  try {
    const result=mode==='check'?inspect(dir):await run(mode,{signal:stop.signal,announce:(folder,plan)=>{
      console.log(mode==='quick'?'短时自测，未验证跨夜。':'真实跨夜验收，模拟提供方，返工等待至北京时间 '+beijing(plan.releaseAt));
      console.log('本机日志 '+folder+'\n北京时间截止 '+beijing(plan.deadline));
    }});
    console.log(JSON.stringify(result,null,2));
    if(result.status!=='passed') process.exitCode=2;
  } finally {
    for(const signal of signals) process.off(signal,cancel);
  }
}

if(require.main===module) main(process.argv.slice(2)).catch(error=>{
  console.error(error.message);
  if(error.logDir) console.error('验收未完成，日志保留在 '+error.logDir);
  process.exitCode=1;
});

module.exports={parse,quick:options=>run('quick',options)};
