'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {isSelfDevelopment}=require('./self-development.cjs');

// Only fixed, direct commands are considered browser-test candidates. In
// particular do not infer browser coverage from a name like "test:e2e".
const isPlaywrightTest=command=>/^playwright[ \t]+test$/u.test(command.trim());

async function verifyEntry(root) {
  const file=path.join(root,'verify.py');
  try {
    const stat=await fs.lstat(file);
    if(!stat.isFile() || stat.nlink!==1 || path.relative(root,await fs.realpath(file))!=='verify.py') return null;
  } catch(error) {
    if(error.code==='ENOENT' || error.code==='EACCES' || error.code==='EPERM') return null;
    throw error;
  }
  // Standalone project scripts can import sibling helpers. Ignore user packages and PYTHON* settings.
  const args=['-E','-s','-B','-X','utf8','verify.py'];
  return {id:'python:verify',kind:'python',args,label:'Python 项目校验 · verify.py',command:'python '+args.join(' ')};
}

// A parent folder may contain several unrelated projects. A hint never
// registers a command from a different root or parses a child manifest.
async function childHint(root,entries) {
  const folders=entries.filter(entry=>entry.isDirectory() &&
    !/^(?:\.|node_modules$|__pycache__$|dist$|build$|venv$|vendor$|coverage$|out$|target$)/i.test(entry.name));
  if(folders.length>32) return;
  const projects=[],pages=[];
  for(const folder of folders) {
    const candidate=path.join(root,folder.name);
    try {
      if(path.relative(root,await fs.realpath(candidate))!==folder.name) continue;
      const dir=await fs.opendir(candidate);
      let count=0,page=false;
      for await(const entry of dir) {
        if(++count>256) return;
        if(!entry.isFile() || !/^(?:package\.json|verify\.py|pyproject\.toml|go\.mod|index\.html)$/i.test(entry.name)) continue;
        if(/^index\.html$/i.test(entry.name)) {page=true;continue;}
        if(projects.length) return;
        projects.push(candidate);
        break;
      }
      if(page) pages.push(candidate);
    } catch(error) {
      if(!['ENOENT','EACCES','EPERM','ENOTDIR'].includes(error.code)) throw error;
    }
  }
  return projects[0] || (pages.length===1?pages[0]:undefined);
}

async function recommendTests(root,manifest,tests) {
  const entries=await fs.readdir(root,{withFileTypes:true});
  const files=entries.filter(item=>item.isFile()).map(item=>item.name);
  const has=id=>tests.some(test=>test.id===id);
  const scripts=manifest?.scripts || {};
  const dependencies=new Set([...Object.keys(manifest?.dependencies || {}),...Object.keys(manifest?.devDependencies || {})]);
  const invokes=tool=>Object.values(scripts).some(command=>typeof command==='string' && tool.test(command));
  const electron=dependencies.has('electron') || invokes(/\belectron\b/i);
  const configured=entries.some(item=>/^playwright\.config\.[cm]?[jt]s$/i.test(item.name));
  const playwright=configured || dependencies.has('@playwright/test') || dependencies.has('playwright') ||
    invokes(/\bplaywright\b/i);
  const web=playwright || files.some(name=>/\.html?$/i.test(name)) ||
    ['react','vue','svelte','@angular/core','next','vite'].some(name=>dependencies.has(name));
  const stack=[];
  if(has('python:unittest') || files.some(name=>/\.py$|^pyproject\.toml$/i.test(name))) stack.push('Python');
  if(files.includes('go.mod')) stack.push('Go');
  if(manifest || has('node:test')) stack.push('Node.js');
  if(electron) stack.push('Electron');
  if(web) stack.push('Web');
  if(playwright) stack.push('Playwright');
  const result=(scriptId,reason)=>({stack,scriptId,reason,browser:electron || web});
  const noHooks=name=>!Object.hasOwn(scripts,'pre'+name) && !Object.hasOwn(scripts,'post'+name);

  if(electron) {
    if(has('npm:test:review') && isSelfDevelopment(root) &&
       scripts['test:review']==='node desktop/scripts/test-review.mjs' && noHooks('test:review'))
      return result('npm:test:review','依次运行 Node 和 Electron 窗口测试。仅使用唯一右侧副屏，不激活窗口。');
    return result('', 'Electron 需要真实窗口回归。请先核对测试入口能限定右侧副屏并保持不激活。');
  }
  if(playwright && !configured) {
    const candidate=tests.find(item=>item.playwright && noHooks(item.label));
    if(candidate) return result(candidate.id,'Playwright 默认无头运行。启用前请确认测试未自行启动可见窗口，并覆盖本次改动。');
  }
  const supplement=web?' 仍需浏览器实测，接口或单元测试通过不能证明页面交互正常。':'';
  if(has('python:verify')) return result('python:verify','verify.py 可执行项目校验，请先核对脚本内容。'+supplement);
  if(has('python:unittest')) return result('python:unittest','已发现 Python 单元测试。'+supplement);
  if(has('go:test')) return result('go:test','已发现 Go 测试。'+supplement);
  if(has('node:test')) return result('node:test','已发现 Node 测试文件。'+supplement);
  if(web) return result('',playwright?'请先核对 Playwright 的配置与启动参数，使用无头模式验证页面交互。':
    '请为网页关键交互添加无头 Playwright 测试。');
  const npm=['npm:test:review','npm:test','npm:verify','npm:check'].find(has);
  if(npm) return result(npm,'来自 package.json，请确认脚本内容与覆盖范围后启用。');
  if(!stack.length && !tests.length) {
    const projectHint=await childHint(root,entries);
    if(projectHint) return {...result('','检测到子项目，请切换到该目录后配置测试。'),projectHint};
  }
  return result('',stack.length?'尚未发现合适的测试入口，请补充测试或手动选择。':'');
}

module.exports={verifyEntry,recommendTests,isPlaywrightTest};
