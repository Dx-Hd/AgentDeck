'use strict';
// Run only the official CLI login in a private Windows pseudoconsole. The
// parent sends answers on stdin, never via process arguments or files.
const {spawn}=require('node-pty');
const {stripVTControlCharacters}=require('node:util');
const {createInterface}=require('node:readline');
const [binary,gemini]=process.argv.slice(2);
const env={...process.env};
delete env.ELECTRON_RUN_AS_NODE;
const term=spawn(binary,['--gemini_dir',gemini,'login','--no-browser'],{
  cwd:process.cwd(),env,cols:4096,rows:24,useConpty:true,
});
let echo=false;
term.onData(chunk=>{
  let body=stripVTControlCharacters(chunk.replace(/\x1b\[\d+;\d+H/g,'\n'));
  // Never pass an echoed input line to the output parser.
  if(echo) {
    const newline=body.indexOf('\n');
    if(newline<0)return;
    echo=false;
    body=body.slice(newline+1);
  }
  if(body) process.stdout.write(body);
});
let ending=false;
term.onExit(({exitCode})=>{
  ending=true;
  process.stdout.write('',()=>process.exit(exitCode||0));
});
const input=createInterface({input:process.stdin,terminal:false});
input.on('line',line=>{
  if(ending||/[\x00-\x1f\x7f]/.test(line))return;
  echo=true;
  term.write(line+'\r');
});
input.once('close',()=>{
  if(!ending) {
    term.kill();
    setTimeout(()=>process.exit(1),2500).unref();
  }
});
