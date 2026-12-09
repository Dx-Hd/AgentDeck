'use strict';

import type { BrowserWindow as ElectronWindow } from 'electron';
import type { ChildProcess } from 'node:child_process';

type Provider = string;
type RunRef = {threadId: string; runId: string};
type ModelChoice = {provider?: Provider; model: string; effort?: string};
type RoleInput = {id: string; name: string; prompt: string; provider: Provider; model: string; effort?: string; access: 'read' | 'write'};
type CommandRef = {pluginId:string; pluginVersion?:string; packId?:string; packVersion?:string; commandId:string; values?:Record<string,string>; roleId?:string};
type Acceptance = {path?: string; contains?: string; replyContains?: string; freshness?: 'any'|'changed'};
type SendInput = {threadId?: string; text: string; modelOverrides?: Record<string, ModelChoice>; pluginCommands?:CommandRef[]; acceptance?:Acceptance; developThenReview?:boolean; quickDevelopReview?:boolean};
type AppearancePatch = {mode?:'system'|'light'|'dark'; accent?:'graphite'|'blue'|'teal'|'violet'; fontSize?:'small'|'standard'|'large'};

const {app,BrowserWindow,clipboard,dialog,ipcMain,shell,Menu,Tray,powerMonitor,nativeTheme} = require('electron');
const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {Store} = require('./core/store.cjs');
const {HistorySearch}=require('./core/history-search.cjs');
const {resolveAppearance,updateAppearance} = require('./core/appearance.cjs');
const {Engine} = require('./core/engine.cjs');
const {WorkspaceFeed}=require('./core/workspace-feed.cjs');
const {getTaskBoard}=require('./core/task-board.cjs');
const {finalDeliveryCopy}=require('./core/automation-delivery-preview.cjs');
const {GitDelivery}=require('./core/git-delivery.cjs');
const {saveDeliveryRecord,openAutomationDeliveryRecord}=require('./core/delivery-record.cjs');
const {saveAutomationOverviewSummary}=require('./core/automation-overview-summary.cjs');
const providers = require('./core/providers.cjs');
const {Plugins} = require('./core/plugins.cjs');
const {Automations} = require('./core/automations.cjs');
const {Workflows} = require('./core/workflows.cjs');
const {ExtensionPacks} = require('./core/extension-packs.cjs');
const {CliCompatibility} = require('./core/cli-compatibility.cjs');
const {ManifestIntake,writeManifest} = require('./core/manifest-intake.cjs');
const {directory,ensureSample,within} = require('./core/workspace.cjs');
const {ProjectPreview} = require('./core/preview.cjs');
const {LocalBrowser} = require('./core/local-browser.cjs');
const {ProjectCommands} = require('./core/project-commands.cjs');
const {ProjectVerification} = require('./core/project-verification.cjs');
const {projectTeamKey} = require('./core/project-team.cjs');
const {ParallelJobs} = require('./core/parallel-jobs.cjs');
const {ParallelWorkspaces} = require('./core/parallel-workspaces.cjs');
const {ProposalWorkspaces} = require('./core/proposal-workspace.cjs');
const {observeVisualTarget,observeFrame} = require('./core/visual-observation.cjs');
const {version:packageVersion} = require('../package.json');
const {buildSingleInstanceData,resolveSecondInstanceLaunch} = require('./core/single-instance-version.cjs');

app.setName('AgentDeck');
app.setAppUserModelId('AgentDeck.Windows');
const dataDir=process.env.AGENTDECK_DATA_DIR || app.commandLine.getSwitchValue('user-data-dir') || path.join(app.getPath('appData'),'AgentDeck');
if (!path.isAbsolute(dataDir)) throw new Error('AgentDeck 数据目录需要使用绝对路径。');
fs.mkdirSync(dataDir,{recursive:true});
app.setPath('userData',dataDir);

let window: ElectronWindow | null = null;
let store: InstanceType<typeof Store> | null = null;
let historySearch: InstanceType<typeof HistorySearch> | null=null;
let engine: InstanceType<typeof Engine> | null = null;
let plugins: InstanceType<typeof Plugins> | null = null;
let automations: InstanceType<typeof Automations> | null = null;
let workflows: InstanceType<typeof Workflows> | null = null;
let packs: InstanceType<typeof ExtensionPacks> | null = null;
let compatibility: InstanceType<typeof CliCompatibility> | null = null;
let verification: InstanceType<typeof ProjectVerification> | null = null;
let parallel: InstanceType<typeof ParallelJobs> | null = null;
let adapters: ReturnType<typeof providers.createProviders> | null = null;
let tray: InstanceType<typeof Tray> | null = null;
let startupPreference={supported:false,enabled:false};
let feed:InstanceType<typeof WorkspaceFeed> | null=null;
type LaunchNotice={id:string;runningVersion:string;launchedVersion:string;at:number};
let launchNotice:LaunchNotice | null=null;
const intake=new ManifestIntake();
let closing = false;
const loginChildren = new Map<Provider, ChildProcess>();
const preview = new ProjectPreview();
const index=path.join(__dirname,'compiled','index.html');

function appearance() {
  return resolveAppearance(store?.settings.get('appearance'),nativeTheme.shouldUseDarkColors);
}
function workspaceSettings() {
  return {appearance:appearance(),plugins:plugins?.snapshot() || [],workflows:workflows?.snapshot() || [],packs:packs?.snapshot() || [],
    compatibility:compatibility?.snapshot() || {},automations:automations?.snapshot() || {rules:[]},startupPreference,
    userDataDir:app.getPath('userData'),executablePath:app.getPath('exe'),launchNotice};
}
function snapshot() {return {...engine.snapshot(),...workspaceSettings()};}
function windowColor() {
  return appearance().resolvedTheme==='dark'?'#1e1e1e':'#ffffff';
}
function broadcast(threadId?:string,refreshProject?:string,streamSteps?:{runId:string;stepId:string}[]) {
  if(window && !window.isDestroyed() && feed && !window.webContents.isDestroyed()) {
    window.webContents.send('deck:workspace',feed.change(threadId,refreshProject,streamSteps));
  }
}
function broadcastSettings(read:()=>Record<string,unknown>) {
  if(window && !window.isDestroyed() && feed && !window.webContents.isDestroyed()) {
    window.webContents.send('deck:workspace',feed.globalChange(read()));
  }
}
function appearanceChanged() {
  if(window && !window.isDestroyed()) window.setBackgroundColor(windowColor());
  broadcastSettings(()=>({appearance:appearance()}));
}

function showWorkbench(page?:'automations'|'automation-overview') {
  if(!window || window.isDestroyed()) return;
  if(window.isMinimized()) window.restore();
  window.show(); window.focus();
  if(page) window.webContents.send('deck:navigate',page);
}

function ensureTray() {
  if(tray && !tray.isDestroyed()) return true;
  try {
    tray=new Tray(path.join(__dirname,'scripts','agentdeck.ico'));
    tray.setToolTip('AgentDeck · 协作工作台');
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:'打开工作台',click:()=>showWorkbench()},
      {label:'查看自动化',click:()=>showWorkbench('automations')},
      {label:'运行总览',click:()=>showWorkbench('automation-overview')},
      {type:'separator'},
      {label:'退出 AgentDeck',click:()=>app.quit()},
    ]));
    tray.on('click',()=>showWorkbench());
    return true;
  } catch {tray?.destroy();tray=null;return false;}
}

function loginArgs() {return {path:app.getPath('exe'),args:['--background']};}
function readStartup() {
  const supported=process.platform==='win32' && app.isPackaged && path.resolve(dataDir).toLowerCase()===path.join(app.getPath('appData'),'AgentDeck').toLowerCase();
  if(!supported) return {supported:false,enabled:false};
  const options=loginArgs();
  const registered=app.getLoginItemSettings(options);
  const own=registered.launchItems?.find(item=>item.scope==='user' && item.name==='AgentDeck.Windows' &&
    item.path.toLowerCase()===options.path.toLowerCase() && item.args.length===1 && item.args[0]==='--background');
  return {supported:true,enabled:own?own.enabled:registered.openAtLogin};
}

async function chooseDirectory(purpose?:string) {
  const title=purpose==='deliveryRecord'?'选择交付记录保存目录':'选择项目文件夹';
  const result=await dialog.showOpenDialog(window,{title,defaultPath:engine.project || undefined,properties:['openDirectory']});
  return result.canceled?null:result.filePaths[0];
}

async function previewManifest(kind:'plugin'|'provider'|'pack') {
  const title={plugin:'选择插件清单',provider:'选择 CLI 适配器清单',pack:'选择扩展包'}[kind];
  const result=await dialog.showOpenDialog(window,{title,properties:['openFile'],filters:[{name:'JSON 清单',extensions:['json']}]});
  if(result.canceled) return null;
  return intake.preview(kind,result.filePaths[0],manifest=>kind==='pack'?packs.preview(manifest):kind==='plugin'?plugins.preview(manifest):adapters.previewProvider(manifest));
}

async function savePackFile(manifest:Record<string,unknown>) {
  const result=await dialog.showSaveDialog(window,{title:'导出扩展包',defaultPath:manifest.id+'-'+manifest.version+'.agentdeck.json',filters:[{name:'AgentDeck 扩展包',extensions:['json']}]});
  if(result.canceled || !result.filePath) return null;
  await writeManifest(result.filePath,manifest,{maxBytes:256*1024});
  return result.filePath;
}

function pluginSource(refs:CommandRef[]|undefined) {
  if(refs===undefined || Array.isArray(refs) && !refs.length) return null;
  if(!Array.isArray(refs) || refs.length>8) throw new Error('每轮最多引用八条插件命令。');
  const commands=refs.map(ref=>{
    const {pluginId,commandId,name,pluginVersion,packId,packVersion}=plugins.resolve(ref);
    if(ref.packId && (ref.packId!==packId || ref.packVersion!==packVersion)) throw new Error('草稿中的扩展包版本已更换，请重新选择该命令。');
    const prepared=typeof ref.pluginVersion==='string' && ref.pluginVersion.length<=80 && /^[0-9][0-9A-Za-z.+-]*$/.test(ref.pluginVersion)?ref.pluginVersion:pluginVersion;
    return {pluginId,commandId,name,pluginVersion:prepared,...(packId?{packId,packVersion}:{})};
  });
  return {kind:'plugin',commands};
}

function sampleProject() {
  const parent=process.env.AGENTDECK_SAMPLE_ROOT || path.join(app.getPath('documents'),'AgentDeck');
  if(!path.isAbsolute(parent)) throw new Error('示例项目需要使用绝对路径。');
  return ensureSample(parent,path.join(__dirname,'sample'));
}

function currentProject(threadId?: string) {
  if(!threadId) return engine.project;
  const th=store.threads.get(threadId);
  if(!th) throw new Error('任务不存在。');
  return th.project;
}

function previewProject(threadId?: string,proposalId?: string) {
  return proposalId?engine.visualProject(threadId,proposalId):currentProject(threadId);
}

async function observeDraft(project:string,target:{file:string;selector:string}) {
  const opened=await preview.open(project,target.file);
  if(window && !window.isDestroyed()) {
    const root=window.webContents.mainFrame;
    const frames=root.framesInSubtree.filter(frame=>frame!==root && frame.url===opened.url);
    if(frames.length===1) {
      try {
        const data=await observeFrame(frames[0],target);
        if(data.viewport?.width>0 && data.viewport?.height>0 && data.element?.rect?.width>0) return data;
      } catch { /* The view may navigate or close while a review starts. */ }
    }
  }
  return observeVisualTarget({BrowserWindow,preview,project,target});
}

function registerHandlers() {
  // One in-memory read before the document is painted also covers renderer reloads.
  ipcMain.on('deck:initialAppearance',event=>{
    event.returnValue = window && event.sender===window.webContents && event.senderFrame===window.webContents.mainFrame ? appearance() : null;
  });
  const handlers={
    snapshot:()=>snapshot(),
    workspaceState:()=>feed.state(),
    taskBoard:options=>getTaskBoard(store.threads.values(),options,store.removedProjects,{
      projectTeam:(project:string)=>store.projectTeam(project),
      roles:store.roles,
      tools:engine.tools,
    }),
    taskBoardDelivery:(threadId:string,runId:string)=>{
      if(typeof threadId!=='string' || !threadId || typeof runId!=='string' || !runId) return null;
      return finalDeliveryCopy(store.threads.get(threadId),runId);
    },
    projectTeamVerification:async(project:string)=>verification.info(await directory(project)),
    projectTeamDraft:(project:string,source:string)=>store.projectTeamDraft(project,source),
    saveProjectTeam:async(ref:{project:string;team:{requiredTest?:string;autoReviewTest?:string;autoReviewTiming?:string;continueOriginalReview?:boolean;antigravityQuotaFallback?:{provider:string;model?:string;effort?:string;codexReservePercent?:number|null}|null}|null})=>{
      const project=await directory(ref.project);
      const saved=store.projectTeam(project);
      // An existing selection may outlive its script. Validate newly selected scripts against this project.
      if(ref.team?.requiredTest!==saved?.requiredTest) await verification.validateRequiredTest(project,ref.team?.requiredTest);
      if(ref.team?.autoReviewTest!==saved?.autoReviewTest ||
          ref.team?.autoReviewTiming==='before-review' && saved?.autoReviewTiming!=='before-review') {
        await verification.validateRequiredTest(project,ref.team?.autoReviewTest,'自动审查测试脚本');
      }
      return engine.saveProjectTeam(project,ref.team);
    },
    adoptionUndoPreview:(ref:RunRef & {proposalId?:string;choices?:Record<string,unknown>})=>engine.adoptionUndoPreview(ref),
    adoptionUndoApply:(ref:RunRef & {proposalId?:string;choices?:Record<string,unknown>;reviewKey:string})=>engine.adoptionUndoApply(ref),
    reviewDiff:(ref:RunRef & {stepId?:string;proposalId?:string;selection:unknown})=>engine.reviewDiff(ref),
    gitDeliveryPreview:(ref:RunRef & {files?:string[]})=>engine.gitDeliveryPreview(ref),
    copyDelivery:(text:string)=>{
      if(typeof text!=='string' || !text.trim()) throw new Error('没有可复制的交付正文。');
      return clipboard.writeText(text);
    },
    saveDeliveryRecord:(ref:RunRef & {stepId:string;attempt:number})=>
      saveDeliveryRecord(store,ref,options=>dialog.showSaveDialog(window,options)),
    openAutomationDeliveryRecord:(ref:RunRef)=>openAutomationDeliveryRecord(store,ref,file=>shell.openPath(file)),
    retryAutomationDeliveryRecord:(ref:RunRef)=>engine.retryAutomationDeliveryRecord(ref),
    gitDeliveryCommit:(ref:RunRef & {files:string[];reviewKey:string;message:string})=>engine.gitDeliveryAction('commit',ref),
    gitDeliveryPush:(ref:RunRef & {remote:string})=>engine.gitDeliveryAction('push',ref),
    gitDeliveryPullRequest:(ref:RunRef & {remote:string;title:string})=>engine.gitDeliveryAction('pullRequest',ref),
    gitDeliveryStatus:(ref:RunRef & {remote:string})=>engine.gitDeliveryAction('pullRequestStatus',ref),
    gitDeliveryFailure:(ref:RunRef & {remote:string;commit:string;jobId:string})=>engine.gitDeliveryAction('failureDetails',ref),
    gitDeliveryRepair:(ref:RunRef & {remote:string;commit:string;jobId:string;roleId:string})=>engine.gitDeliveryAction('repair',ref),
    gitDeliveryOpenArtifact:async(ref:RunRef & {commit:string;artifactId:string})=>{
      const {run,thread}=engine.resolve(ref);
      const receipt=run.gitDelivery;
      if(!receipt || receipt.commit!==ref.commit) throw new Error('请刷新当前提交的构建产物。');
      const artifact=receipt.artifacts?.find((item:{id:string})=>item.id===ref.artifactId);
      const {repository}=await engine.gitDelivery.ghContext({project:thread.project,receipt,remote:receipt.remote});
      const prefix='https://'+repository+'/actions/runs/';
      if(!artifact || !artifact.url.toLowerCase().startsWith(prefix.toLowerCase()) ||
          !/^\d+\/artifacts\/\d+$/.test(artifact.url.slice(prefix.length)) || !artifact.url.endsWith('/'+ref.artifactId)) throw new Error('没有可打开的本次构建产物。');
      await shell.openExternal(artifact.url);
    },
    threadDetail:(ref:{threadId:string})=>feed.detail(ref),
    selectedDetail:(ref:{threadId:string;cursor?:string})=>feed.selectedDetail(ref),
    searchHistory:(ref:{query:string;kind?:string;project?:string;offset?:number;limit?:number})=>historySearch.query(ref,{latest:true}),
    chooseDirectory,
    verificationInfo:(ref:Partial<RunRef>={})=>verification.info(currentProject(ref.threadId),ref),
    verificationStartServer:async(ref:{threadId?:string;scriptId:string})=>verification.commands.startServer(await directory(currentProject(ref.threadId)),ref.scriptId),
    verificationStopServer:(ref:{threadId?:string})=>verification.commands.stopServer(currentProject(ref.threadId)),
    verificationPreview:async(ref:{threadId?:string;url:string})=>{
      await directory(currentProject(ref.threadId));
      return verification.browser.preview(ref.url);
    },
    verifyProject:(ref:RunRef & Record<string,unknown>)=>verification.run(ref),
    verificationContinueReview:(ref:RunRef & {id:string})=>verification.continueReview(ref),
    verificationReReview:(ref:RunRef & {stepId:string;expectedAttempt:number;previewKey:string})=>verification.reReview(ref),
    recheckRequiredTest:(ref:RunRef & {id?:string})=>verification.recheckRequired(ref),
    verificationCancel:(ref:RunRef & {id:string})=>verification.cancel(ref),
    verificationImage:(ref:RunRef & {id:string})=>verification.image(ref),
    verificationRecord:(ref:RunRef & {id:string;boardInterruption?:boolean;boardFailure?:boolean})=>{
      if(ref.boardInterruption!==true && ref.boardFailure!==true) return verification.record(ref);
      const {thread,run}=engine.resolve(ref);
      const row=getTaskBoard([thread],undefined,store.removedProjects).find(row=>row.runId===run.id);
      const receipt=row?.verificationReceipt;
      if(ref.boardInterruption===true) {
        if(!receipt?.interruption || receipt.recordId!==ref.id) throw new Error('找不到这条绑定的中断回执。');
      } else if(row?.status!=='review' || receipt?.state!=='failed' || receipt.interruption || receipt.legacy ||
        receipt.recordId!==ref.id || !receipt.recordId.trim() || receipt.recordId.startsWith('index:')) {
        throw new Error('找不到这条绑定的失败回执。');
      }
      return run.verifications.find(record=>record?.id===ref.id);
    },
    startParallel:(input:Record<string,unknown>)=>parallel.start(input),
    parallelInfo:(ref:RunRef)=>parallel.info(ref),
    parallelConflictText:(ref:RunRef & {reviewKey:string;file:string})=>parallel.conflictText(ref),
    parallelSaveConflictText:(ref:RunRef & {reviewKey:string;file:string;text:string;eol:'lf'|'crlf';bom:boolean;choices?:Record<string,string>})=>parallel.saveConflictText(ref),
    parallelRecheckBranch:(ref:RunRef & {stepId:string;expectedAttempt:number})=>parallel.recheckBranch(ref),
    parallelOpenBranch:async(ref:RunRef & {stepId:string})=>{
      const folder=await parallel.branchLocation(ref);
      const error=await shell.openPath(folder);
      if(error) throw new Error(error);
    },
    parallelPreview:(ref:RunRef & {choices?:Record<string,string>})=>parallel.preview(ref),
    parallelVerify:(ref:RunRef & {reviewKey:string;scriptId?:string;phase?:string})=>parallel.verify(ref),
    parallelCancelCheck:(ref:RunRef & {id:string})=>parallel.cancelCheck(ref),
    parallelAccept:(ref:RunRef & {reviewKey:string})=>parallel.accept(ref),
    parallelDiscard:(ref:RunRef)=>parallel.discard(ref),
    previewWorkflow:(ref:RunRef)=>workflows.preview(ref),
    saveWorkflow:(input:Record<string,unknown>)=>workflows.save(input),
    resolveWorkflow:async(value:{id:string;values?:Record<string,string>;project:string})=>{
      const project=await directory(value.project);
      return workflows.resolve({id:value.id,values:value.values},{project,at:Date.now()});
    },
    runWorkflow:async(value:{id:string;values?:Record<string,string>;project:string})=>{
      const project=await directory(value.project);
      const workflow=await workflows.resolve({id:value.id,values:value.values},{project,at:Date.now()});
      return engine.dispatchWorkflow({project,workflow,source:{kind:'workflow',id:workflow.id,name:workflow.name}});
    },
    removeWorkflow:(id:string)=>{
      const result=workflows.remove(id);
      automations.pauseWorkflow(id);
      return result;
    },
    saveAutomation:(rule:Record<string,unknown>)=>automations.save(rule),
    toggleAutomation:({id,enabled}:{id:string;enabled:boolean})=>automations.toggle(id,enabled),
    runAutomation:(id:string)=>automations.run(id),
    automationOverview:(query:Record<string,unknown>)=>automations.readOverview(query),
    saveAutomationOverviewSummary:(filters:{range:string;project:string;category:string})=>
      saveAutomationOverviewSummary(store,automations,filters,options=>dialog.showSaveDialog(window,options)),
    recheckDelivery:(ids:RunRef)=>engine.recheckDelivery(ids),
    remediateDelivery:(ids:RunRef & {stepId?:string; expectedCheckAt?:number})=>engine.remediateDelivery(ids),
    removeAutomation:(id:string)=>automations.remove(id),
    setStartupPreference:(enabled:boolean)=>{
      if(typeof enabled!=='boolean' || !startupPreference.supported) throw new Error('此项仅对正式 Windows 工作台可用。');
      app.setLoginItemSettings({...loginArgs(),openAtLogin:enabled,enabled});
      startupPreference=readStartup();broadcastSettings(()=>({startupPreference}));
      if(startupPreference.enabled!==enabled) throw new Error('Windows 没有应用这次更改，请检查启动应用设置。');
      return startupPreference;
    },
    previewPlugin:()=>previewManifest('plugin'),
    previewPack:()=>previewManifest('pack'),
    installPack:(token:string)=>packs.install(intake.take('pack',token)),
    pinPack:(ref:{id:string;pinned:boolean})=>packs.pin(ref.id,ref.pinned),
    rollbackPack:(ref:{id:string;version:string})=>packs.rollback(ref.id,ref.version),
    removePack:(id:string)=>{
      const removed=packs.remove(id);
      automations.pausePackEntries(removed);
      return removed;
    },
    exportPack:(spec:Record<string,unknown>)=>savePackFile(packs.export(spec)),
    exportInstalledPack:(id:string)=>savePackFile(packs.record(id).manifest),
    compatibilityCheck:(ref:ModelChoice & {provider:string})=>compatibility.check(ref),
    compatibilityCancel:(id:string)=>compatibility.cancel(id),
    installPlugin:(token:string)=>plugins.install(intake.take('plugin',token)),
    togglePlugin:({id,enabled}:{id:string;enabled:boolean})=>plugins.toggle(id,enabled),
    removePlugin:(id:string)=>plugins.remove(id),
    resolvePluginCommand:(ref:CommandRef)=>plugins.resolve(ref),
    exportPluginExample:async()=>{
      const result=await dialog.showSaveDialog(window,{title:'保存插件示例',defaultPath:'agentdeck-plugin.json',filters:[{name:'JSON 清单',extensions:['json']}]});
      if(result.canceled || !result.filePath) return null;
      await writeManifest(result.filePath,plugins.example());
      return result.filePath;
    },
    previewProvider:()=>previewManifest('provider'),
    previewBundledProvider:async(id:string)=>{
      const result=await dialog.showOpenDialog(window,providers.bundledProviderSelection(id));
      if(result.canceled || !result.filePaths[0]) return null;
      const manifest=providers.bundledProviderManifest(id,result.filePaths[0]);
      return intake.previewValue('provider',{...manifest,bundled:true},()=>({...adapters.previewProvider(manifest),bundled:true}));
    },
    installProvider:async(token:string)=>{
      const {bundled,...manifest}=intake.take('provider',token);
      const result=await adapters.installProvider(manifest,{bundled});
      await engine.connections.invalidate(manifest.id);
      await engine.refreshTools();
      return result;
    },
    removeProvider:async(id:string)=>{
      const result=await adapters.removeProvider(id);
      await engine.connections.invalidate(id);
      await engine.refreshTools();
      return result;
    },
    exportProviderExample:async()=>{
      const result=await dialog.showOpenDialog(window,{title:'选择 CLI 示例保存目录',properties:['openDirectory','createDirectory']});
      return result.canceled?null:providers.exportProviderExample(result.filePaths[0],path.join(__dirname,'cli-examples'));
    },
    setAppearance:(patch:AppearancePatch)=>{
      const value=updateAppearance(store.settings.get('appearance'),patch);
      store.set('appearance',value);
      appearanceChanged();
      return appearance();
    },
    environment:(ids:{threadId?:string;runId?:string;stepId?:string})=>engine.environment(ids),
    readContext:(ids:RunRef & {stepId:string;expectedSessionId:string})=>engine.readContext(ids),
    compactContext:(ids:RunRef & {stepId:string;expectedSessionId:string})=>engine.compactContext(ids),
    selectProject:async()=>{
      const result=await dialog.showOpenDialog(window,{title:'选择本机项目',defaultPath:engine.project||undefined,properties:['openDirectory']});
      return result.canceled?null:engine.setProject(result.filePaths[0]);
    },
    switchProject:(project:string)=>engine.setProject(project,{listedOnly:true}),
    pinProject:(ref:{project:string;pinned:boolean})=>engine.pinProject(ref?.project,ref?.pinned),
    removeProject:(project:string)=>{
      const removed=engine.removeProject(project,automations.projectRemovalSettings(project));
      if (removed) automations.arm();
      return removed;
    },
    useSample:()=>engine.setProject(sampleProject()),
    previewInfo:async(threadId?: string,proposalId?: string)=>preview.info(await previewProject(threadId,proposalId)),
    previewOpen:async(threadId?: string,file?: string,proposalId?: string)=>preview.open(await previewProject(threadId,proposalId),file || ''),
    listModels:async(provider: Provider, threadId?: string, project?: string)=>
      engine.listModels(provider,threadId,false,project===undefined?undefined:await directory(project)),
    connectionModels:(provider: Provider)=>engine.listModels(provider,undefined,true),
    refreshTools:()=>engine.refreshTools(),
    checkConnection:(choice: ModelChoice & {provider:Provider})=>engine.connections.check(choice),
    cancelConnection:(provider:Provider)=>engine.connections.cancel(provider),
    readCodexRateLimits:(request:{id:string;path:string})=>engine.readCodexRateLimits(request,dataDir),
    cancelCodexRateLimits:(id:string)=>{if(typeof id==='string') void engine.cancelCodexRateLimits(id);},
    antigravityQuotaStatus:()=>engine.antigravityQuotaStatus(),
    setBinary:async(provider: Provider)=>{
      if(!adapters.isBuiltin(provider)) throw new Error('要更换外部 CLI 程序，请重新导入适配器清单。');
      const result=await dialog.showOpenDialog(window,{title:'选择 '+(provider==='codex'?'codex.exe':'agy.exe'),properties:['openFile'],filters:[{name:'Windows 程序',extensions:['exe']}]});
      if(result.canceled) return null;
      if(path.extname(result.filePaths[0]).toLowerCase()!=='.exe') throw new Error('请选择官方 CLI 的 exe 文件。');
      return engine.setBinary(provider,result.filePaths[0]);
    },
    login:async(provider: Provider)=>{
      if(loginChildren.has(provider)) return '官方登录已启动。';
      const {binary,args}=adapters.loginCommand(provider,engine.overrides[provider]);
      // The CLI opens its own OAuth page and owns its credentials.
      const child=spawn(binary,args,{windowsHide:true,stdio:'ignore',cwd:dataDir,shell:false});
      loginChildren.set(provider,child);
      child.once('exit',()=>{loginChildren.delete(provider);if(!closing)engine.refreshTools().catch(()=>{});});
      await new Promise((resolve,reject)=>{
        child.once('spawn',resolve);
        child.once('error',error=>{loginChildren.delete(provider);reject(error);});
      });
      return '已启动官方登录流程。';
    },
    openProject:async(id: string)=>{
      const p=currentProject(id);
      const error=await shell.openPath(p);
      if(error) throw new Error(error);
    },
    openArtifact:async({threadId,path:filename,proposalId,runId,stepId}: {threadId:string;path:string;proposalId?:string;runId?:string;stepId?:string})=>{
      if(typeof filename!=='string' || !filename || filename.includes('\0')) throw new Error('产物路径无效。');
      const item=runId && stepId?engine.resolve({threadId,runId}):null;
      let folder;
      if(item?.run.parallel) {
        if(!item.run.parallel.branches.some(branch=>branch.id===stepId)) throw new Error('该步骤不属于本次并行试改。');
        folder=await parallel.workspaces.branchDirectory(runId,item.thread.project,stepId);
      } else folder=await previewProject(threadId,proposalId);
      const root=await fs.promises.realpath(folder);
      const resolved=await fs.promises.realpath(path.resolve(root,filename));
      if(!within(root,resolved)) throw new Error('该路径不在当前项目目录内。');
      shell.showItemInFolder(resolved);
    },
    saveRole:(value: RoleInput)=>engine.saveRole(value),
    createRole:(value: Omit<RoleInput,'id'>)=>engine.createRole(value),
    setRoleEnabled:(id: string,enabled: boolean)=>engine.setRoleEnabled(id,enabled),
    send:(value: SendInput)=>engine.send(value,pluginSource(value?.pluginCommands)),
    addRunSupplement:(value:RunRef & {text:string})=>engine.addRunSupplement(value),
    reviseRunSupplement:(value:RunRef & {supplementId:string;expectedAt:number;text:string|null})=>engine.reviseRunSupplement(value),
    sendQueuedSupplement:(value:RunRef & {supplementId:string})=>engine.sendQueuedSupplement(value),
    steerRunSupplement:(value:RunRef & {stepId:string;text:string})=>engine.steerRunSupplement(value),
    transferRunStep:(value:RunRef & {stepId:string;expectedAttempt:number;modelOverride:ModelChoice})=>engine.transferRunStep(value),
    visualSubmit:(value: Record<string,unknown>)=>engine.visualSubmit(value),
    visualAccept:(value: {threadId:string;proposalId:string})=>engine.visualAccept(value),
    acceptNamedDraft:(value: RunRef & {version:string})=>engine.acceptNamedDraft(value),
    visualDiff:(value: {threadId:string;proposalId:string})=>engine.visualDiff(value),
    visualDiscard:(value: {threadId:string;proposalId:string})=>engine.visualDiscard(value),
    cancel:(value: RunRef)=>engine.cancel(value),
    retry:(value: RunRef & {stepId: string; expectedAttempt?: number; modelOverride?: ModelChoice; previewNote?: string;
      reviewEvidence?: string; verificationId?: string; useProjectConflictFallback?: boolean})=>engine.retry(value)
  };
  for(const [method,handle] of Object.entries(handlers)) {
    ipcMain.handle('deck:'+method,(event,...args)=>{
      if(!window || event.sender!==window.webContents || event.senderFrame!==window.webContents.mainFrame) throw new Error('无法从此窗口调用。');
      return handle(...args);
    });
  }
}

async function open() {
  Menu.setApplicationMenu(null);
  store=new Store(path.join(dataDir,'workspace.sqlite'));
  historySearch=new HistorySearch({database:path.join(dataDir,'workspace.sqlite')});
  adapters=providers.createProviders(store);
  engine=new Engine(store,adapters,broadcast,new ProposalWorkspaces(dataDir),observeDraft);
  engine.gitDelivery=new GitDelivery();
  verification=new ProjectVerification({engine,commands:new ProjectCommands(),browser:new LocalBrowser(BrowserWindow),dataDir});
  engine.hasActiveProjectVerification=project=>verification.projectJobs(projectTeamKey(project)).length>0;
  engine.requiredValidation=(...args)=>verification.runRequired(...args);
  engine.autoReviewValidation=(...args)=>verification.runAutomaticReviewTest(...args);
  engine.preReviewValidation=(...args)=>verification.runPreReviewTest(...args);
  parallel=new ParallelJobs({engine,workspaces:new ParallelWorkspaces(dataDir),commands:verification.commands});
  verification.recover();
  plugins=new Plugins({store,builtinDir:path.join(__dirname,'extensions'),onChange:broadcast});
  workflows=new Workflows({store,onChange:broadcast});
  packs=new ExtensionPacks({store,plugins,workflows,onChange:broadcast});
  compatibility=new CliCompatibility({store,adapters,overrides:()=>engine.overrides,
    onChange:()=>broadcastSettings(()=>({compatibility:compatibility.snapshot()}))});
  engine.readAutomationQuota=(signal:AbortSignal,reservePercent:number,expectedBinary?:string,project?:string)=>
    engine.readAutomationCodexQuota(project ?? dataDir,signal,reservePercent,expectedBinary);
  automations=new Automations({store,
    dispatch:job=>job.workflow?engine.dispatchWorkflow(job):engine.dispatchAutomation(job),
    readCodexQuota:engine.readAutomationQuota,
    resolveCommand:ref=>plugins.resolve(ref),resolveWorkflow:(ref,context)=>workflows.resolve(ref,context),
    onChange:()=>broadcastSettings(()=>({automations:automations.snapshot()}))});
  feed=new WorkspaceFeed({engine,globals:()=>({...engine.globals(),...workspaceSettings()}),automations:()=>automations.snapshot()});
  engine.isAutomationPaused=(id:string)=>!automations.rules.some(rule=>rule.id===id && rule.enabled);
  engine.automationCodexReserve=(id:string)=>automations.rules.find(rule=>rule.id===id)?.codexReservePercent;
  startupPreference=readStartup();
  const background=app.commandLine.hasSwitch('background');
  if(background && !automations.hasScheduled()){app.quit();return;}
  await engine.recoverVisual();
  await engine.recoverDeliveries();
  await parallel.recover();
  await engine.recoverAutomationRuns();
  if(!store.settings.has('project')) await engine.setProject(sampleProject(),{remember:false});
  registerHandlers();
  window=new BrowserWindow({
    title:'AgentDeck · 协作工作台',width:1340,height:870,minWidth:775,minHeight:555,
    backgroundColor:windowColor(),show:false,
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true},
  });
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  window.webContents.on('will-frame-navigate',event=>{
    if(!event.isMainFrame && event.url!=='about:blank' && !preview.allowsFrameUrl(event.url)) event.preventDefault();
  });
  window.webContents.on('will-attach-webview',event=>event.preventDefault());
  window.webContents.session.setPermissionCheckHandler(()=>false);
  window.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  window.webContents.session.on('will-download',event=>event.preventDefault());
  window.once('ready-to-show',()=>{if(!background || !ensureTray()) window?.show();});
  window.on('focus',()=>{
    if(!startupPreference.supported) return;
    const current=readStartup();
    if(current.enabled!==startupPreference.enabled){startupPreference=current;broadcastSettings(()=>({startupPreference}));}
  });
  window.on('close',event=>{
    void engine.cancelCodexRateLimits();
    if(!closing) {
      const active=engine.hasActiveWork() || verification.active.size>0 ||
        parallel.jobs.size>0 || automations.inFlight.size>0;
      if(active || automations.hasScheduled()) {
        const canHide=ensureTray();
        // Keep the window available if active work cannot be moved to the tray.
        if(active || canHide) {
          event.preventDefault();
          if(canHide) window?.hide();
          return;
        }
      }
    }
  });
  nativeTheme.on('updated',appearanceChanged);
  window.on('closed',()=>{nativeTheme.removeListener('updated',appearanceChanged);window=null;});
  // Do not let initial CLI probing delay background automation scheduling or delivery recovery.
  void engine.refreshTools().catch(error=>{
    if(!closing) console.error('工具连接检测失败',error?.message || String(error));
  });
  await window.loadFile(index);
  if(closing) return;
  automations.start();
  void engine.recoverAutomationDeliveryRecords();
  powerMonitor.on('resume',wakeScheduler);
  broadcast();
}

function wakeScheduler() {if(!closing) automations?.tick().catch(error=>console.error('自动化恢复失败',error.message));}

const singleInstanceData=buildSingleInstanceData({version:packageVersion,background:app.commandLine.hasSwitch('background')});
if(singleInstanceData?app.requestSingleInstanceLock(singleInstanceData):app.requestSingleInstanceLock()) {
  app.on('second-instance',(_event,argv,_workingDirectory,additionalData)=>{
    const launch=resolveSecondInstanceLaunch({argv,additionalData,currentVersion:packageVersion});
    if(!launch.show) return;
    if(launch.mismatch) {
      launchNotice={id:randomUUID(),...launch.mismatch,at:Date.now()};
      broadcastSettings(()=>({launchNotice}));
    }
    showWorkbench();
  });
  app.whenReady().then(open).catch(error=>{
    dialog.showErrorBox('AgentDeck 启动失败',error.message);app.quit();
  });
  app.on('window-all-closed',()=>app.quit());
  app.on('before-quit',event=>{
    if(closing || !engine) return;
    event.preventDefault();closing=true;engine.beginClose();
    powerMonitor.removeListener('resume',wakeScheduler);
    tray?.destroy();tray=null;
    for(const child of loginChildren.values()) child.kill();
    Promise.resolve(automations?.stop()).finally(()=>Promise.allSettled([
      // Keep the engine available until interrupted verification receipts are saved.
      Promise.resolve(verification?.close()).finally(()=>engine.stop()),
      preview.close(),parallel?.close(),compatibility?.close(),historySearch?.close(),
    ])).finally(()=>{store?.close();app.quit();}).catch(error=>console.error('工作台关闭失败',error.message));
  });
} else app.quit();

