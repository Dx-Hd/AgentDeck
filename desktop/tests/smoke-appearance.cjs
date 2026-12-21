'use strict';

// Launch twice with Electron against the same disposable profile, adding --verify-restart on the second launch.
const {app, BrowserWindow, nativeTheme} = require('electron');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');

const profile = app.commandLine.getSwitchValue('user-data-dir');
const restart = app.commandLine.hasSwitch('verify-restart');
const scratch = path.dirname(profile || '.');
const database = path.join(profile, 'workspace.sqlite');
const output = path.join(scratch, '验证');
const reportFile = path.join(output, '验收.json');
if (path.dirname(scratch) !== path.resolve(os.tmpdir()) || !/^agentdeck-appearance-smoke-[a-f\d]{32}$/.test(path.basename(scratch)) ||
    path.basename(profile) !== 'profile' || fs.existsSync(database) !== restart || fs.existsSync(reportFile) !== restart) {
  console.error('Use an isolated agentdeck-appearance-smoke-<32 hex digits>/profile under the temporary directory.');
  app.exit(1);
  return;
}

const bundle = path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname, '../..'));
const {Store} = require(path.join(bundle, 'desktop/core/store.cjs'));
process.env.AGENTDECK_DATA_DIR = profile;
process.env.AGENTDECK_SAMPLE_ROOT = path.join(scratch, 'samples');
const project = path.join(scratch, '进行中', '山间书店');
const archivedProject = path.join(scratch, '已归档', '山间书店');
const fixture = path.join(project, 'index.html');
const hash = value => createHash('sha256').update(value).digest('hex');
const defaults = {mode:'system', accent:'graphite', fontSize:'standard'};
const customized = {mode:'dark', accent:'teal', fontSize:'large'};
const view = (prefs, systemTheme) => ({...prefs, systemTheme, resolvedTheme:prefs.mode === 'system' ? systemTheme : prefs.mode});

function seed() {
  for (const dir of [profile, output, project, archivedProject]) fs.mkdirSync(dir, {recursive:true});
  execFileSync('git',['init','-q','-b','feature/search-copy',project],{windowsHide:true});
  fs.writeFileSync(fixture, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>body{background:rgb(245,242,239)}@media(prefers-color-scheme:dark){body{background:rgb(27,34,46)}}</style><title>山间书店</title><main id="theme-probe">山间书店</main></html>');
  const store = new Store(database);
  try {
    store.set('project', project);
    const role = store.roles.find(item => item.id === 'designer');
    const now = Date.now();
    const step = {id:'copy', role, roleName:role.name, roleId:role.id, provider:role.provider, model:role.model, effort:role.effort,
      access:role.access, kind:'work', state:'completed', attempt:1, startedAt:now-64000, finishedAt:now-60000, files:[],
      output:'可以这样写：\n\n**没有找到相关书籍**\n\n试试书名中的两个字，或改用作者名搜索。\n\n把“清除搜索”放在提示下方，读者可以一键回到全部书籍。'};
    const primary = {id:'bookstore', project, title:'优化书店的搜索提示', createdAt:now-65000, updatedAt:now, runs:[{
      id:'copy-run', state:'completed', createdAt:now-65000, finishedAt:now-60000, roles:store.roles,
      prompt:'@交互设计师 读者在书店搜不到书时，该怎么提示？给我一版可以直接用的文案。', steps:[step]}]};
    primary.visualEdits=[{id:'appearance-copy',runId:'copy-run',state:'ready',files:['index.html'],revision:1,
      target:{file:'index.html',selector:'#theme-probe',tag:'main',text:'山间书店'},instruction:'调整标题',updatedAt:now-2000}];
    store.save(primary);
    store.save({id:'shelves', project, title:'整理本周新书', createdAt:now-85000, updatedAt:now-80000, runs:[]});
    store.save({id:'archive', project:archivedProject, title:'校对旧书目录', createdAt:now-95000, updatedAt:now-90000, runs:[]});
  } finally { store.close(); }
}

function historyDigest() {
  const {DatabaseSync} = require('node:sqlite');
  const db = new DatabaseSync(database, {readOnly:true});
  try { return hash(JSON.stringify(db.prepare('SELECT id,body FROM threads ORDER BY id').all())); }
  finally { db.close(); }
}

if (!restart) seed();
const report = restart ? JSON.parse(fs.readFileSync(reportFile,'utf8')) : {
  sample:'独立测试工作区与示例对话', projectSHA256:hash(fs.readFileSync(fixture)), historySHA256:historyDigest(), checks:[], screenshots:[],
};
nativeTheme.themeSource = 'light'; // Only this test process. Never write Windows preferences.
app.on('browser-window-created', (_event, w) => { w.show = () => {}; });
require(path.join(bundle, 'desktop/main.cjs'));

async function waitFor(name, read) {
  const deadline = Date.now()+12000;
  while (Date.now()<deadline) {
    const value = await read();
    if (value) return value;
    await delay(80);
  }
  throw new Error('等待超时：'+name);
}

async function verify() {
  await app.whenReady();
  const w = await waitFor('主窗口', () => BrowserWindow.getAllWindows().find(item => item.webContents.getURL().endsWith('/compiled/index.html')));
  // The hidden test window supports keyboard focus without taking the user's foreground window.
  w.webContents.debugger.attach('1.3');
  await w.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  const dom = (fn,...args) => w.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true)
    .catch(error=>{throw new Error('外观检查失败 '+fn.toString().slice(0,120)+' '+JSON.stringify(args),{cause:error});});
  const read = () => dom(() => window.agentDeck.snapshot());
  const click = id => dom(id => document.querySelector('[data-testid="'+id+'"]').click(),id);
  const visible = id => dom(id => !!document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length,id);
  const key = (key,ctrl=false) => dom((key,ctrl) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown',{
    key,code:key===','?'Comma':'Escape',ctrlKey:ctrl,bubbles:true,cancelable:true})),key,ctrl);
  const type = (id,value) => dom((id,value) => {
    const field = document.querySelector('[data-testid="'+id+'"]');
    field.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
    field.dispatchEvent(new Event('input',{bubbles:true}));
  },id,value);
  const applied = async (prefs,systemTheme) => {
    const expected = view(prefs,systemTheme);
    await waitFor('外观 '+JSON.stringify(expected),async () => {
      const actual = (await read()).appearance;
      if (!Object.keys(expected).every(key => actual[key] === expected[key])) return false;
      return dom(expected => {const data=document.documentElement.dataset; return data.theme===expected.resolvedTheme &&
        data.systemTheme===expected.systemTheme && data.fontSize===expected.fontSize && data.accent===expected.accent;},expected);
    });
  };
  const capture = async name => {
    await dom(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    const pixels = await w.webContents.capturePage();
    assert.ok(!pixels.isEmpty());
    fs.writeFileSync(path.join(output,name+'.png'),pixels.toPNG());
    report.screenshots.push(name+'.png');
  };
  const check = name => { report.checks.push(name); console.log('PASS '+name); };
  await waitFor('进入示例任务',() => visible('reply-copy'));
  assert.deepEqual(await dom(() => window.agentDeck.initialAppearance),view(restart?customized:defaults,'light'));
  assert.equal((await read()).threads.length,3);
  report.version = (await read()).version;
  if (restart) {
    await applied(customized,'light');
    assert.equal(await dom(() => getComputedStyle(document.querySelector('#task-prompt')).fontSize),'17px');
    check('冷启动从磁盘恢复深色、青绿与大字号');
    await key(',',true);
    await waitFor('设置快捷键',() => visible('appearance-page'));
    for (const id of ['theme-dark','accent-teal','font-large']) assert.ok(await dom(id=>document.querySelector('[data-testid="'+id+'"]').checked,id));
    await click('appearance-reset');
    await applied(defaults,'light');
    assert.ok(await dom(() => document.querySelector('[data-testid="appearance-reset"]').disabled));
    await click('settings-back');
    await waitFor('返回任务',()=>visible('reply-copy'));
    assert.equal(await dom(() => getComputedStyle(document.querySelector('#task-prompt')).fontSize),'15px');
    check('恢复默认后主题、强调色及字号同步还原');
  } else {
    await applied(defaults,'light');
    check('首次打开旧工作区默认跟随系统');
    const pinned = await dom(() => {const r=document.querySelector('[data-testid="nav-settings"]').getBoundingClientRect();return r.left<50 && innerHeight-r.bottom<35 && r.width>60;});
    assert.ok(pinned,'设置入口应位于左下角');
    const groups = await dom(() => [...document.querySelectorAll('.project-group-name')].map(b=>b.innerText));
    assert.equal(groups.length,2);
    assert.ok(groups.some(text=>text.includes('已归档')) && groups.some(text=>text.includes('进行中')));
    await click('project-search-toggle');
    await type('project-search','校对');
    await waitFor('跨项目搜索结果', async()=>await visible('thread-archive') && !(await visible('thread-bookstore')));
    await key('Escape');
    check('固定设置入口、同名项目区分和跨项目搜索');
    assert.equal(await visible('project-panel'),false,'初始双栏工作台应收起项目面板');
    await click('toggle-inspector');
    await waitFor('当前 Git 分支',()=>dom(()=>document.querySelector('[data-testid="environment-git"]')?.innerText.includes('feature/search-copy')));
    await capture('任务工作区');
    await click('new-thread');
    await waitFor('新任务入口',()=>visible('use-sample'));
    assert.ok(await visible('welcome-project') && await visible('welcome-preview'));
    await capture('新任务');
    await click('composer-model');
    await waitFor('本轮模型设置',()=>visible('round-model-panel'));
    const picker = await dom(()=>{const r=document.querySelector('[data-testid="round-model-panel"]').getBoundingClientRect();
      const select=document.querySelector('[data-testid="round-provider"]');
      return {fits:r.top>=0 && r.bottom<=innerHeight && r.right<=innerWidth,providers:[...select.options].map(item=>item.value)};});
    assert.ok(picker.fits);
    assert.ok(picker.providers.includes('antigravity') && picker.providers.includes('codex'));
    assert.ok(picker.providers.every(id=>['antigravity','claude-code','codex'].includes(id)));
    await key('Escape');
    await waitFor('关闭模型选择',async()=>!(await visible('round-model-panel')));
    await click('thread-bookstore');
    await waitFor('继续原任务',()=>visible('reply-copy'));
    check('新任务页能选择项目、试用示例、预览网页和打开双 CLI 模型选择器');
    await type('prompt','请保留这段尚未发送的修改意见');
    await click('panel-tab-diff');
    await click('nav-settings');
    await waitFor('外观设置',()=>visible('appearance-page'));
    await capture('外观设置-浅色');
    nativeTheme.themeSource='dark';
    await applied(defaults,'dark');
    await click('theme-light');
    await applied({...defaults,mode:'light'},'dark');
    nativeTheme.themeSource='light';
    await applied({...defaults,mode:'light'},'light');
    check('系统主题变化与手动指定浅色');
    await click('theme-dark');
    for (const accent of ['blue','violet','teal','graphite','teal']) {
      await click('accent-'+accent);
      await applied({...defaults,mode:'dark',accent},'light');
    }
    for (const [fontSize,pixels] of [['small','13px'],['standard','15px'],['large','17px']]) {
      await click('font-'+fontSize);
      await applied({...customized,fontSize},'light');
      await click('settings-back');
      await waitFor('检查对话字号',()=>visible('prompt'));
      assert.equal(await dom(()=>getComputedStyle(document.querySelector('#task-prompt')).fontSize),pixels);
      assert.equal(await dom(()=>document.querySelector('#task-prompt').value),'请保留这段尚未发送的修改意见');
      await click('nav-settings');
      await waitFor('继续设置外观',()=>visible('appearance-page'));
    }
    await capture('外观设置-深色');
    check('四种强调色和三档对话字号即时生效');
    await key('Escape');
    await waitFor('回到原任务',()=>visible('reply-copy'));
    assert.equal(await dom(()=>document.querySelector('#task-prompt').value),'请保留这段尚未发送的修改意见');
    assert.equal(await dom(()=>document.querySelector('[data-testid="panel-tab-diff"]').getAttribute('aria-selected')),'true');
    check('从设置返回保留任务、草稿及差异标签');
    const {ProposalWorkspaces}=require(path.join(bundle,'desktop/core/proposal-workspace.cjs'));
    const draft=await new ProposalWorkspaces(profile).create('appearance-copy',project,'index.html');
    fs.writeFileSync(path.join(draft,'index.html'),fs.readFileSync(fixture,'utf8').replace('<title>山间书店','<title>书店试改标题'));
    await click('panel-tab-preview');
    await waitFor('嵌入的项目预览',()=>visible('preview-frame'));
    const webpage = await waitFor('项目网页',()=>w.webContents.mainFrame.framesInSubtree.find(frame=>/^http:\/\/127\.0\.0\.1[:/]/.test(frame.url)));
    const sampleColor = await waitFor('项目配色',()=>webpage.executeJavaScript("document.querySelector('#theme-probe') && getComputedStyle(document.body).backgroundColor"));
    assert.equal(sampleColor,'rgb(245, 242, 239)');
    check('深色工作台中，嵌入的网页仍按系统浅色绘制');
    await click('visual-diff');
    await waitFor('累计试改',()=>visible('visual-diff-back'));
    const hasTitleChange=()=>dom(()=>document.querySelector('[data-testid="diff-content"]')?.innerText.includes('书店试改标题'));
    await waitFor('试改原文',hasTitleChange);
    await click('nav-settings');
    await waitFor('从试改打开设置',()=>visible('appearance-page'));
    await click('settings-back');
    await waitFor('返回累计试改',()=>visible('visual-diff-back'));
    await waitFor('恢复试改原文',hasTitleChange);
    assert.equal(await dom(()=>document.querySelector('[data-testid="panel-tab-diff"]').getAttribute('aria-selected')),'true');
    await click('visual-diff-back');
    await waitFor('返回试改预览',()=>visible('preview-frame'));
    check('从设置返回时区分累计试改与普通差异');
    await click('thread-shelves');
    await waitFor('切换到新书任务',()=>dom(()=>document.querySelector('[data-testid="thread-shelves"]')?.getAttribute('aria-current')==='page' &&
      document.querySelector('[data-testid="panel-tab-environment"]')?.getAttribute('aria-selected')==='true'));
    assert.equal(await dom(()=>document.querySelector('#task-prompt').value),'');
    assert.equal(await visible('preview-frame'),false);
    await click('thread-bookstore');
    await waitFor('回到原书店任务',()=>visible('reply-copy'));
    assert.equal(await dom(()=>document.querySelector('#task-prompt').value),'请保留这段尚未发送的修改意见');
    check('同项目不同任务不沿用上一任务的预览和草稿');
    await click('panel-tab-environment');
    await capture('深色对话');
    await click('nav-roles');
    await waitFor('职位管理',()=>visible('role-card-manager'));
    await key(',',true);
    await waitFor('职位页设置',()=>visible('appearance-page'));
    await click('settings-back');
    await waitFor('返回职位管理',()=>visible('role-card-manager'));
    await click('nav-tools');
    await key(',',true);
    await waitFor('工具页设置',()=>visible('appearance-page'));
    await key('Escape');
    await waitFor('返回工具连接',()=>dom(()=>document.querySelector('.topbar h1')?.innerText==='工具连接'));
    check('快捷键可从职位和工具页打开设置并返回来源');
    await click('thread-bookstore');
    await waitFor('输入框重新挂载',()=>visible('prompt'));
    await click('insert-mention');
    try { await waitFor('职位菜单',()=>visible('mention-reviewer')); }
    catch (error) {
      const state = await dom(()=>({focus:document.hasFocus(), active:document.activeElement?.tagName,
        value:document.querySelector('#task-prompt')?.value, selection:document.querySelector('#task-prompt')?.selectionStart,
        menu:document.querySelector('[data-testid="mention-picker"]')?.innerText}));
      throw new Error(error.message+' '+JSON.stringify(state));
    }
    await click('mention-reviewer');
    assert.ok(await dom(()=>document.querySelector('#task-prompt').value.includes('@审查员')));
    check('原有 @职位菜单仍能选择职位');
    w.setContentSize(790,600);
    await waitFor('窄窗口布局',()=>dom(()=>innerWidth<=800));
    if (!await dom(()=>{const b=document.querySelector('[data-testid="nav-settings"]').getBoundingClientRect();return b.left>=0 && b.right>0;})) await dom(()=>document.querySelector('.topbar .side-menu').click());
    await click('nav-settings');
    await waitFor('窄窗口设置',()=>visible('appearance-page'));
    const fits=await dom(()=>{const pane=document.querySelector('.appearance-page');return document.documentElement.scrollWidth<=innerWidth+1 &&
      pane.scrollWidth<=pane.clientWidth+1 && [...pane.querySelectorAll('label')].every(label=>{const r=label.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth+1;});});
    assert.ok(fits,'窄窗口中的外观选项不应溢出');
    await capture('窄窗口');
    check('790 × 600 窗口可打开设置，主题、强调色和字号控件无横向溢出');
  }
  assert.equal(hash(fs.readFileSync(fixture)),report.projectSHA256);
  assert.equal(historyDigest(),report.historySHA256);
  if (restart) check('两次启动后示例项目及三条任务原文校验一致');
  fs.writeFileSync(reportFile,JSON.stringify(report,null,2)+'\n');
}

verify().then(()=>app.quit()).catch(error=>{console.error(error);app.exit(1);});
