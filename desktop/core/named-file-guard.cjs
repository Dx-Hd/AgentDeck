'use strict';

const path=require('node:path');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {terminateProcessTree,awaitChildClose}=require('./process-tree.cjs');

const command=String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$request = ConvertFrom-Json -InputObject ([Console]::ReadLine())
$held = New-Object 'System.Collections.Generic.List[System.IO.FileStream]'
try {
  foreach ($name in $request.paths) {
    $held.Add([IO.File]::Open($name, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read))
  }
  [Console]::WriteLine('held')
  [Console]::Out.Flush()
  [void][Console]::ReadLine()
} finally {
  foreach ($file in $held) { $file.Dispose() }
}
`;

async function holdNamedFiles(paths,signal) {
  signal?.throwIfAborted();
  if(process.platform!=='win32' || !paths.length || paths.some(file=>!path.isAbsolute(file))) {
    throw new Error('无法建立 Windows 具名原文件的共享保护。');
  }
  const shell=path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const child=spawn(shell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',
    Buffer.from(command,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  const protection=new AbortController();
  const lines=createInterface({input:child.stdout});
  let released=false, diagnostic='';
  child.stderr.setEncoding('utf8').on('data',text=>{diagnostic=(diagnostic+text).slice(-800);});
  child.stdin.on('error',()=>{});
  const closed=new Promise(resolve=>child.once('close',resolve));
  const ready=new Promise((resolve,reject)=>{
    lines.on('line',line=>{if(line==='held') resolve();});
    child.once('error',reject);
    void closed.then(()=>{
      if(released) return;
      const error=new Error('具名原文件的共享保护不可用。'+diagnostic.trim());
      reject(error);
      protection.abort(error);
    });
  });
  const stop=()=>{void terminateProcessTree(child);};
  signal?.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,10000);
  try {
    child.stdin.write(JSON.stringify({paths})+'\n','utf8');
    await ready;
    signal?.throwIfAborted();
  } catch(error) {
    stop();
    await awaitChildClose(child,closed,3000);
    lines.close();
    throw error;
  } finally {
    clearTimeout(timer);signal?.removeEventListener('abort',stop);
  }
  return {signal:protection.signal,async close(){
    released=true;try {child.stdin.end('\n');} catch {}await awaitChildClose(child,closed,5000);lines.close();
  }};
}

module.exports={holdNamedFiles};
