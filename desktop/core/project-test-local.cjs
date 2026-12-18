'use strict';

const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {developmentWorkspace:workspace}=require('./proposal-workspace.cjs');
const {holdNamedFiles}=require('./named-file-guard.cjs');
const {within}=require('./workspace.cjs');
const {testObserver,pythonRunner}=require('./project-test-observer.cjs');

const pythonFile=name=>/^(?:test.*|.+_test)\.py$/i.test(name);
const goFile=name=>!name.startsWith('_') && /_test\.go$/i.test(name);
const skipDirectory=/^(?:node_modules|bower_components|vendor|coverage|venv|__pycache__|target|obj|dist|build|out|site-packages|dist-packages)$/i;
const stale=()=>new Error('本机测试清单、受保护文件或测试目录已变化，需要重新核验。');
const sameList=(a,b)=>Array.isArray(a) && Array.isArray(b) && a.length===b.length && a.every((item,index)=>item===b[index]);

// Discovery only reads directory entries. A command supplied by a manifest is
// never passed to either interpreter, a shell, or a package manager.
async function localTests(root) {
  const entries=await fs.readdir(root,{withFileTypes:true});
  const go=entries.some(item=>item.name==='go.mod' && item.isFile());
  const python=entries.some(item=>item.isFile() && /(?:\.py|pyproject\.toml)$/i.test(item.name));
  const pyFiles=[],goFiles=[];
  let scanned=0;
  async function visit(rows,parent='',level=0) {
    if(level>40 || (scanned+=rows.length)>30000) throw new Error('自动发现的项目测试范围过大，请选择更具体的项目目录。');
    const submodule=parent && rows.some(row=>row.name==='go.mod');
    for(const row of rows) {
      if(row.name.startsWith('.') || row.isSymbolicLink()) continue;
      const name=parent?parent+'/'+row.name:row.name;
      if(row.isDirectory()) {
        if(skipDirectory.test(row.name) || !go && !python && !parent && !/^tests?$/i.test(row.name)) continue;
        const folder=path.join(root,name);
        if(path.relative(folder,await fs.realpath(folder))) throw stale();
        await visit(await fs.readdir(folder,{withFileTypes:true}),name,level+1);
      } else if(row.isFile()) {
        if(pythonFile(row.name)) pyFiles.push(name);
        if(go && goFile(row.name) && !name.split('/').some(part=>part.startsWith('_') || part==='testdata')) {
          if(submodule) throw new Error('请单独选择需要验证的 Go 模块。');
          goFiles.push(name);
        }
      }
    }
  }
  await visit(entries);
  const result=[];
  const add=(files,entry)=>{
    if(!files.length) return;
    if(files.length>250 || files.join(' ').length>16000) throw new Error('本机测试清单最多包含 250 个测试文件。');
    result.push({...entry,files:files.sort()});
  };
  add(pyFiles,{id:'python:unittest',kind:'python',label:'Python unittest · 可信本机测试',
    command:'python -I -B -S · unittest（'+pyFiles.length+' 个测试文件）'});
  add(goFiles,{id:'go:test',kind:'go',label:'Go 模块 · 可信本机测试',
    command:'go test -mod=readonly -count=1 -buildvcs=false -json ./...'});
  return result;
}

function testEnvironment(home) {
  const root=process.env.SystemRoot || 'C:\\Windows';
  const windows=process.platform==='win32'?{SystemRoot:root,WINDIR:root,PATH:path.join(root,'System32')}:{PATH:'/usr/bin:/bin'};
  return {...windows,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,TEMP:home,TMP:home,TMPDIR:home,
    XDG_CACHE_HOME:home,XDG_CONFIG_HOME:home,GOENV:'off',GOPROXY:'off',GOSUMDB:'off',GOVCS:'*:off',
    GOTOOLCHAIN:'local',GOWORK:'off',CGO_ENABLED:'0',GOMAXPROCS:'4',GOFLAGS:'-mod=readonly',
    GOCACHE:path.join(home,'build'),GOPATH:path.join(home,'path'),GOMODCACHE:path.join(home,'mod')};
}

async function checkGo(copy,files,hashes) {
  const manifest=await workspace.readRegular(copy,'go.mod');
  if(!manifest || manifest.hash!==hashes.get('go.mod') || manifest.links!==1n) throw stale();
  const text=manifest.bytes.toString('utf8').replace(/^\uFEFF/,'');
  const module=/^\s*module[ \t]+([A-Za-z0-9._~/-]+)[ \t]*(?:\/\/.*)?$/m.exec(text)?.[1];
  if(!module || /^\s*replace\b/m.test(text) || [...hashes.keys()].some(file=>file.endsWith('/go.mod')))
    throw new Error('目前仅支持单一的本地 Go 模块，不执行 replace 路径或嵌套模块。');
  return [...new Set(files.map(file=>path.posix.dirname(file)==='.'?module:module+'/'+path.posix.dirname(file)))];
}

async function identity(folder) {
  const stat=await workspace.statAt(folder);
  if(!stat?.isDirectory() || stat.isSymbolicLink() || path.relative(folder,await fs.realpath(folder))) throw stale();
  return workspace.identity(stat)+'/'+stat.birthtimeNs;
}

// Work on a temporary copy even for an ordinary selected project. The Job
// owns all descendants. Local test code must be trusted by the user. These
// environment restrictions disable package fetching, not OS network access.
async function runLocal({root,entry,binary,signal,execute}) {
  signal?.throwIfAborted();
  const rootId=await identity(root);
  const scratch=await fs.realpath(os.tmpdir());
  if(within(root,scratch)) throw new Error('本机临时目录位于项目内，无法建立独立测试副本。');
  const temp=await fs.mkdtemp(path.join(scratch,'ad-local-test-'));
  const tempId=await identity(temp);
  const copy=path.join(temp,'project'),home=path.join(temp,'cache');
  let held;
  try {
    await fs.mkdir(copy);
    await fs.mkdir(home);
    const copyId=await identity(copy);
    const source=await workspace.inventory(root,null,null,true);
    const hashes=await workspace.inventory(root,copy,null,true);
    const list=(await localTests(copy)).find(item=>item.id===entry.id);
    if(!isDeepStrictEqual(source,hashes) || !sameList(list?.files,entry.files) ||
       entry.files.some(file=>!hashes.has(file))) throw stale();
    const nonce=randomUUID();
    const py=entry.kind==='python';
    const packages=py?[]:await checkGo(copy,entry.files,hashes);
    const args=py?['-I','-B','-S','-X','utf8','-c',pythonRunner,nonce,JSON.stringify(entry.files)]:
      ['test','-mod=readonly','-count=1','-buildvcs=false','-json','./...'];
    const observer=testObserver(entry,nonce,packages);
    if(process.platform==='win32') {
      const paths=[...hashes.keys()].flatMap(name=>[path.join(root,name),path.join(copy,name)]);
      held=await holdNamedFiles(paths,signal);
    }
    const effective=held?AbortSignal.any([signal,held.signal].filter(Boolean)):signal;
    const verify=async()=>{
      if(rootId!==await identity(root) || copyId!==await identity(copy) ||
         !isDeepStrictEqual(source,await workspace.inventory(root,null,null,true)) ||
         !isDeepStrictEqual(hashes,await workspace.inventory(copy,null,null,true,undefined,new Map()))) throw stale();
      held?.signal.throwIfAborted();
    };
    await verify();
    effective?.throwIfAborted();
    const result=await execute({binary,args,env:testEnvironment(home),cwd:copy,onStdout:observer.push},effective);
    await verify();
    const proof=observer.finish();
    result.localTest={files:entry.files.length,
      manifest:createHash('sha256').update(JSON.stringify(entry.files.map(file=>[file,hashes.get(file)]))).digest('hex'),
      ...proof};
    if(result.state==='passed' && !proof.complete) {
      result.state='unverified';
      result.error='测试进程退出码为 0，但缺少完整的有效用例结果。请核对测试清单、跳过项和执行日志。';
    }
    return result;
  } finally {
    try {await held?.close();}
    finally {
      if(tempId!==await identity(temp) || path.dirname(temp)!==scratch) throw stale();
      await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    }
  }
}

module.exports={localTests,runLocal,sameList,pythonFile,goFile};
