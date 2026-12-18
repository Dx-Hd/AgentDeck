'use strict';

// Verify a locally built ZIP against the complete release and launch its extracted executable.
// node desktop/tests/smoke-portable-release.cjs <release folder> <zip> <report.json>
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto'),{spawnSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {nativeRestart}=require('./fixtures/extensions-1.4-native.cjs');
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function inventory(dir,sub='') {
  const names=[];
  for(const item of fs.readdirSync(path.join(dir,sub),{withFileTypes:true})) {
    const name=path.posix.join(sub,item.name);
    assert.ok(!item.isSymbolicLink(),name);
    if(item.isDirectory()) names.push(...inventory(dir,name));else {assert.ok(item.isFile(),name);names.push(name);}
  }
  return names.sort();
}
async function wait(label,check,ms=18000) {
  const until=Date.now()+ms;
  do {const value=await check();if(value)return value;await delay(50);} while(Date.now()<until);
  throw new Error('等待超时：'+label);
}
async function main() {
  const [folder,archive,reportFile]=process.argv.slice(2);
  const dir=fs.realpathSync(folder),zip=fs.realpathSync(archive);
  const manifest=JSON.parse(fs.readFileSync(path.join(dir,'.agentdeck-package.json'),'utf8'));
  assert.equal(manifest.kind,'agentdeck-windows-distribution');
  const names=[...manifest.files,'.agentdeck-package.json'].sort();
  assert.deepEqual(inventory(dir),names);
  const temp=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(temp,'ad-portable-'));
  try {
    const app=path.join(root,'中文便携目录'),profile=path.join(root,'profile'),fixture=path.join(root,'project');
    fs.mkdirSync(app);fs.mkdirSync(fixture);
    const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    // Compare names before extraction. File hashes are checked before launching anything.
    const expand=`$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$z=[IO.Compression.ZipFile]::OpenRead($env:AGENTDECK_ZIP_SOURCE)
try {
  $items=@($z.Entries | Where-Object { $_.Name.Length -gt 0 } | ForEach-Object { $_.FullName.Replace('\\','/') } | Sort-Object -CaseSensitive)
  $names=@((Get-Content -Raw -Encoding UTF8 -LiteralPath $env:AGENTDECK_EXPECT_NAMES | ConvertFrom-Json) | Sort-Object -CaseSensitive)
  if($items.Count -ne $names.Count -or (Compare-Object -CaseSensitive $items $names)){throw 'Zip entries differ from the package manifest'}
  foreach($entry in $z.Entries){
    $base=[IO.Path]::GetFullPath($env:AGENTDECK_ZIP_TARGET)+[IO.Path]::DirectorySeparatorChar
    $to=[IO.Path]::GetFullPath([IO.Path]::Combine($base,$entry.FullName))
    if(!$to.StartsWith($base,[StringComparison]::OrdinalIgnoreCase)){throw 'Unexpected archive entry'}
  }
} finally {$z.Dispose()}
[IO.Compression.ZipFile]::ExtractToDirectory($env:AGENTDECK_ZIP_SOURCE,$env:AGENTDECK_ZIP_TARGET)`;
    const expected=path.join(root,'names.json');fs.writeFileSync(expected,JSON.stringify(names));
    const child=spawnSync(shell,['-NoProfile','-NonInteractive','-Command',expand],{windowsHide:true,timeout:90000,encoding:'utf8',
      env:{...process.env,AGENTDECK_ZIP_SOURCE:zip,AGENTDECK_ZIP_TARGET:app,AGENTDECK_EXPECT_NAMES:expected}});
    if(child.error) throw child.error;
    assert.equal(child.status,0,child.stderr);
    assert.deepEqual(inventory(app),names);
    for(const name of names) assert.equal(hash(path.join(app,name)),hash(path.join(dir,name)),name);
    const bundle=path.join(app,'resources','app'),{Store}=require(path.join(bundle,'desktop/core/store.cjs'));
    const store=new Store(path.join(profile,'workspace.sqlite'));
    try {store.set('tools',{codex:path.join(root,'absent-codex.exe'),antigravity:path.join(root,'absent-agy.exe')});} finally {store.close();}
    const runtime=await nativeRestart({bundle,profile,project:fixture,wait,env:{...process.env,AGENTDECK_RELAY_TRIAL:'1',AGENTDECK_SAMPLE_ROOT:path.join(root,'sample')},
      check:async(dom,exe)=>{
        const click=async id=>{await wait(id,()=>dom(id=>{const n=document.querySelector('[data-testid="'+id+'"]');if(n&&!n.disabled&&n.getClientRects().length){n.click();return true;}return false;},id));};
        const state=await dom(()=>window.agentDeck.workspaceState());
        assert.equal(state.version,manifest.version);assert.ok(state.roles.some(r=>r.id==='developer'));
        const {handoff,eventSync,mobile,projectHandoff,publicEventSync,iphoneSharing}=state.features;
        assert.deepEqual([handoff,eventSync,mobile,projectHandoff,publicEventSync,iphoneSharing],[false,false,false,true,true,true]);
        const screens={};
        for(const id of ['roles','workflows','automations','plugins','tools','search']) {
          await click('nav-'+id);
          screens[id]=await wait(id,()=>dom(id=>{
            const n=document.querySelector('[data-testid="nav-'+id+'"]');
            return n?.getAttribute('aria-current')==='page' && document.querySelector('.top-title h1')?.innerText;
          },id));
        }
        await click('nav-settings');
        await wait('外观',()=>dom(()=>Boolean(document.querySelector('[data-testid="appearance-page"]')?.getClientRects().length)));
        await click('settings-back');await click('new-thread');
        await wait('并行试改',()=>dom(()=>Boolean(document.querySelector('[data-testid="composer-parallel"]')?.getClientRects().length)));
        assert.equal((await dom(()=>window.agentDeck.workspaceState())).threads.length,0);
        return {exeSHA256:hash(exe),version:state.version,roles:state.roles.length,screens,standardFeatures:true,appearance:true,parallelComposer:true,createdConversations:0};
      }});
    const report={version:manifest.version,archive:path.basename(zip),archiveBytes:fs.statSync(zip).size,sha256:hash(zip),verifiedFiles:names.length,runtime};
    fs.writeFileSync(path.resolve(reportFile),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify(report));
  } finally {
    const actual=fs.realpathSync(root);
    assert.equal(actual,root);assert.equal(path.dirname(actual),temp);assert.match(path.basename(actual),/^ad-portable-[A-Za-z0-9]{6}$/);
    fs.rmSync(actual,{recursive:true,force:true,maxRetries:6,retryDelay:120});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
