'use strict';

import type { BrowserWindow as ElectronWindow } from 'electron';
import type { ChildProcess } from 'node:child_process';

type Provider = string;
type RunRef = {threadId: string; runId: string};
type ModelChoice = {provider?: Provider; model: string; effort?: string};
type RoleInput = {id: string; name: string; prompt: string; provider: Provider; model: string; effort?: string; access: 'read' | 'write'};
type CommandRef = {pluginId:string; pluginVersion?:string; packId?:string; packVersion?:string; commandId:string; values?:Record<string,string>; roleId?:string};
type Acceptance = {path?: string; contains?: string; replyContains?: string; freshness?: 'any'|'changed'} |
  {version:1; items:Array<{id:string;text:string;required:boolean;kind:'file'|'reply'|'browser'|'test'|'manual'}>};
type SendInput = {threadId?: string; text: string; modelOverrides?: Record<string, ModelChoice>; pluginCommands?:CommandRef[]; acceptance?:Acceptance; developThenReview?:boolean; quickDevelopReview?:boolean; localSummary?:boolean; skillIds?:string[]; explicitAccess?:'auto'|'read'|'write'};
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
const {EventInbox}=require('./core/event-inbox.cjs');
const {powerLifecycle}=require('./core/power-lifecycle.cjs');
const {NightPower}=require('./core/night-power.cjs');
const {DeviceHub}=require('./core/device-hub.cjs');
const {listDevicePeers}=require('./core/device-network.cjs');
const {TaskRelay}=require('./core/task-relay.cjs');
const {RelayTransfer}=require('./core/relay-transfer.cjs');
const {RelayWorkbench}=require('./core/relay-workbench.cjs');
const {overlaps}=require('./core/relay-lock.cjs');
const {limit:relayLimit}=require('./core/relay-envelope.cjs');
const {finalDeliveryCopy}=require('./core/automation-delivery-preview.cjs');
const {GitDelivery}=require('./core/git-delivery.cjs');
const {saveDeliveryRecord,openAutomationDeliveryRecord}=require('./core/delivery-record.cjs');
const {saveAutomationOverviewSummary}=require('./core/automation-overview-summary.cjs');
const providers = require('./core/providers.cjs');
const {Plugins} = require('./core/plugins.cjs');
const {Automations} = require('./core/automations.cjs');
const {Workflows} = require('./core/workflows.cjs');
const {prepareGoal} = require('./core/goal-execution.cjs');
const {goalMarkdown} = require('./core/workflow-goal.cjs');
const {ExtensionPacks} = require('./core/extension-packs.cjs');
const {CliCompatibility} = require('./core/cli-compatibility.cjs');
const {ManifestIntake,writeManifest} = require('./core/manifest-intake.cjs');
const {directory,ensureSample,within,projectFileReferences} = require('./core/workspace.cjs');
const {ProjectPreview} = require('./core/preview.cjs');
const {RunExperience}=require('./core/run-experience.cjs');
let runExperience: InstanceType<typeof RunExperience> | null=null;
const {terminateProcessTree} = require('./core/process-tree.cjs');
const {LocalBrowser} = require('./core/local-browser.cjs');
const {ProjectCommands} = require('./core/project-commands.cjs');
const {ProjectVerification} = require('./core/project-verification.cjs');
const {projectTeamKey} = require('./core/project-team.cjs');
const {ParallelJobs} = require('./core/parallel-jobs.cjs');
const {ParallelWorkspaces} = require('./core/parallel-workspaces.cjs');
const {ProposalWorkspaces} = require('./core/proposal-workspace.cjs');
const {observeVisualTarget,observeFrame} = require('./core/visual-observation.cjs');
const {version:packageVersion} = require('../package.json');
declare const __AGENTDECK_BUILD__: string;
const buildId=typeof __AGENTDECK_BUILD__==='string'?__AGENTDECK_BUILD__:'';
const {buildSingleInstanceData,resolveSecondInstanceLaunch} = require('./core/single-instance-version.cjs');

app.setName('AgentDeck');
app.setAppUserModelId('AgentDeck.Windows');
const ordinaryProfile=path.join(app.getPath('appData'),'AgentDeck');
const configuredDir=process.env.AGENTDECK_DATA_DIR || app.commandLine.getSwitchValue('user-data-dir') || ordinaryProfile;
if (!path.isAbsolute(configuredDir)) throw new Error('AgentDeck 数据目录需要使用绝对路径。');
fs.mkdirSync(configuredDir,{recursive:true});
// Electron identifies the running window by its userData path. Windows can
// open the same profile through a junction. Use one physical identity before
// requesting the instance lock, including for background launches.
const dataDir=fs.realpathSync.native(configuredDir);
const features=require('./core/workbench-features.cjs').workbenchFeatures(dataDir,ordinaryProfile,process.env,app.isPackaged);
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
let agyAccounts: ReturnType<typeof import("./core/agy-accounts.cjs").createAccounts>;
let adapters: ReturnType<typeof providers.createProviders> | null = null;
let tray: InstanceType<typeof Tray> | null = null;
let startupPreference={supported:false,enabled:false};
let feed:InstanceType<typeof WorkspaceFeed> | null=null;
let devices:InstanceType<typeof DeviceHub> | null=null;
let relay:InstanceType<typeof TaskRelay> | null=null;
let handoff:InstanceType<typeof RelayWorkbench> | null=null;
let lifecycle:ReturnType<typeof powerLifecycle> | null=null;
let nightPower:InstanceType<typeof NightPower> | null=null;
let labsPrefs:ReturnType<typeof import('./core/labs-preferences.cjs').createLabsPreferences> | null=null;
const relayOperations=new Set<Promise<unknown>>();
const guardedCalls=new Map<symbol,string>();
type LaunchNotice={id:string;runningVersion:string;launchedVersion:string;at:number};
let launchNotice:LaunchNotice | null=null;
const intake=new ManifestIntake();
let closing = false;
let shutdownComplete = false;
const loginChildren = new Map<Provider, ChildProcess>();
const preview = new ProjectPreview();
const index=path.join(__dirname,'compiled','index.html');

function appearance() {
  return resolveAppearance(store?.settings.get('appearance'),nativeTheme.shouldUseDarkColors);
}
function visibleWorkbench() {
  return !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
}
function relayDisplay() {
  const relayOwners:Record<string,string>={};
  return {relayStates:engine?.relayStates(relayOwners) || {},relayOwners};
}
function closeBehavior() {
  return store.settings.get('closeBehavior')==='quit'?'quit':'tray';
}
function sendShortcut() {
  return store.settings.get('sendShortcut')==='ctrl+enter'?'ctrl+enter':'enter';
}
function workspaceSettings() {
  return {buildId,appearance:appearance(),plugins:plugins?.snapshot() || [],workflows:workflows?.snapshot() || [],packs:packs?.snapshot() || [],
    ...relayDisplay(),
    compatibility:compatibility?.snapshot() || {},automations:automations?.snapshot() || {rules:[]},startupPreference,
    nightPower:nightPower?.snapshot() ?? null,labs:labsPrefs?.read() ?? {deviceCollaboration:false,longGoals:false},closeBehavior:closeBehavior(),sendShortcut:sendShortcut(),
    userDataDir:app.getPath('userData'),databasePath:path.join(dataDir,'workspace.sqlite'),executablePath:app.getPath('exe'),launchNotice,features,windowVisible:visibleWorkbench()};
}
function snapshot() {return {...engine.snapshot(),...workspaceSettings()};}
function windowColor() {
  return appearance().resolvedTheme==='dark'?'#0c0d0f':'#fafafb';
}
function windowOverlay(height=68) {
  const {accent,resolvedTheme}=appearance();
  const colors={graphite:['#292929','#eeeef0'],blue:['#245db5','#9dc2ff'],
    teal:['#146958','#8dd9bd'],violet:['#714ba4','#cbaef4']};
  return {color:windowColor(),symbolColor:colors[accent][resolvedTheme==='dark'?1:0],height};
}
let overlayHeight=68;
function syncCaptionSize() {
  if(!window||window.isDestroyed()||process.platform!=='win32')return;
  const [width,height]=window.getContentSize();
  const next=width<=950?40:height<=720?54:68;
  if(next!==overlayHeight){
    overlayHeight=next;
    window.setTitleBarOverlay(windowOverlay(next));
  }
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
  if(window && !window.isDestroyed()) {
    window.setBackgroundColor(windowColor());
    if(process.platform==='win32')window.setTitleBarOverlay(windowOverlay(overlayHeight));
  }
  broadcastSettings(()=>({appearance:appearance()}));
}

function showWorkbench(page?:'automations'|'automation-overview') {
  if(!window || window.isDestroyed()) return;
  if(window.isMinimized()) window.restore();
  window.show(); window.focus();
  if(page) window.webContents.send('deck:navigate',page);
}

function refreshTray() {
  if(!tray || tray.isDestroyed()) return;
  const hold=nightPower?.snapshot();
  const label=hold?.active?'AgentDeck · '+(hold.reason==='release'?'等待解除保持运行':
    '保持运行至 '+new Date(hold.until).toLocaleString('zh-CN',{hour12:false,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})):
    'AgentDeck · 协作工作台';
  tray.setToolTip(label);
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:'打开工作台',click:()=>showWorkbench()},
    {label:'查看自动化',click:()=>showWorkbench('automations')},
    {label:'运行总览',click:()=>showWorkbench('automation-overview')},
    ...(hold?.active?[{label:'结束保持运行',click:()=>{
      if(!closing && nightPower?.snapshot().version===hold.version)
        nightPower.change({action:'stop',version:hold.version});
    }}]:[]),
    {type:'separator'},
    {label:'退出 AgentDeck',click:()=>app.quit()},
  ]));
}
function ensureTray() {
  if(tray && !tray.isDestroyed()) return true;
  try {
    tray=new Tray(path.join(__dirname,'scripts','agentdeck.ico'));
    refreshTray();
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
  await writeManifest(result.filePath,manifest,{maxBytes:256*1024,relayLock:store.relayLock});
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
  store?.relayLock.assert(parent);
  return ensureSample(parent,path.join(__dirname,'sample'));
}

function currentProject(threadId?: string) {
  if(!threadId) return engine.project;
  const th=store.threads.get(threadId);
  if(!th) throw new Error('任务不存在。');
  return th.project;
}

async function relayControl(request:{project:string;operation:string;id?:string}) {
  const current=lifecycle.guard();
  handoff.check(request);
  const filters=[{name:'AgentDeck 加密交接包',extensions:['adrelay']}];
  if(request.operation==='export') {
    const {packet,phase}=relay.exportInfo(request);
    const purpose=phase==='declined'?'拒收回执':['returned','archived'].includes(phase)?'交还包':'移交包';
    const result=await dialog.showSaveDialog(window,{title:'保存加密'+purpose,
      defaultPath:'AgentDeck-'+purpose+'-'+request.id+'.adrelay',filters});
    if(!result.canceled && result.filePath) {
      const parent=await fs.promises.realpath(path.dirname(result.filePath));
      current();
      if(within(request.project,parent))
        throw new Error('请将交接包保存到项目外。');
      if(!/\.adrelay$/i.test(result.filePath)) throw new Error('请选择 .adrelay 文件。');
      await store.relayLock.output(result.filePath,async(file:string)=>{
        current();
        if(within(request.project,file) || relay.export(request)!==packet) throw new Error('保存路径或交接状态已变化。');
        try {await fs.promises.writeFile(file,packet,{flag:'wx',mode:0o600});}
        catch(error) {
          if((error as NodeJS.ErrnoException).code==='EEXIST')
            throw new Error('该文件已存在，未覆盖。请刷新后为本次'+purpose+'选择其他文件名或保存位置。');
          throw error;
        }
      });
    }
    return {...handoff.status(request),exported:!result.canceled && !!result.filePath};
  }
  if(request.operation==='inspect') {
    const result=await dialog.showOpenDialog(window,{title:'核对加密交接包',properties:['openFile'],filters});
    if(result.canceled || !result.filePaths.length) return handoff.status(request);
    const file=result.filePaths[0];
    const stat=await fs.promises.lstat(file);
    if(!/\.adrelay$/i.test(file) || !stat.isFile() || stat.size>relayLimit) throw new Error('请选择有效的交接包。');
    const packet=await fs.promises.readFile(file,'utf8');
    current();
    return handoff.control(request,packet);
  }
  return handoff.control(request);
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

const accountQuota=require('./core/account-quota.cjs').createQuotaReader();
let freeChat:InstanceType<typeof import('./core/free-chat.cjs').FreeChat>;
let globalInstructions:ReturnType<typeof import('./core/global-instructions.cjs').createGlobalInstructions>;
let skills:ReturnType<typeof import('./core/skills.cjs').createSkillRegistry>;
function registerHandlers() {
  // One in-memory read before the document is painted also covers renderer reloads.
  ipcMain.on('deck:initialAppearance',event=>{
    event.returnValue = window && event.sender===window.webContents && event.senderFrame===window.webContents.mainFrame ? appearance() : null;
  });
  const assertRegisteredFreeProject=(project?:string,chatId?:string)=>{
    if(typeof project!=='string' || !project.trim()) return;
    const key=projectTeamKey(project);
    const known=[...(store?.selectedProjects || []),engine?.project || ''].filter(Boolean).map((item:string)=>projectTeamKey(item));
    if(known.includes(key)) return;
    if(chatId) {
      let existing='';
      try { existing=freeChat.read(chatId)?.project || ''; } catch {}
      if(existing && projectTeamKey(existing)===key) return;
    }
    throw new Error('请先在工作台添加该项目文件夹后再关联自由对话。');
  };
  const handlers={
    snapshot:()=>snapshot(),
    workspaceState:()=>feed.state(),
    setCloseBehavior:(value:string)=>{
      if(value!=='tray'&&value!=='quit')throw new Error('请选择有效的关闭方式。');
      store.set('closeBehavior',value);
      broadcastSettings(()=>({closeBehavior:value}));
    },
    setSendShortcut:(value:string)=>{
      if(value!=='enter'&&value!=='ctrl+enter')throw new Error('请选择有效的发送快捷键。');
      store.set('sendShortcut',value);
      broadcastSettings(()=>({sendShortcut:value}));
    },
    setLabsPreferences:(patch:Record<string,unknown>)=>{
      const next=labsPrefs!.save(patch);
      broadcastSettings(()=>({labs:next}));
      return next;
    },
    chatHistory:(options?:{includeArchived?:boolean})=>freeChat.list(options),
    chatArchive:(ref:{id:string;archived?:boolean})=>freeChat.archive(ref?.id,ref?.archived!==false),
    chatRead:(id:string,lastId?:string)=>freeChat.readUpdate(id,lastId),
    chatOptions:value=>freeChat.options(value),
    chatStart:value=>{
      if(typeof value?.project==='string' && value.project.trim()) assertRegisteredFreeProject(value.project,value.id);
      return freeChat.start(value);
    },
    chatStop:(id:string)=>{freeChat.jobs.get(id)?.ctrl.abort();},
    chatConvertPreview:async value=>{
      if(value?.pick!==true) return freeChat.previewConversion(value);
      const selected=await chooseDirectory();
      return selected?freeChat.previewConversion(value,await directory(selected)):null;
    },
    chatConvertCancel:(ticket:string)=>freeChat.cancelConversion(ticket),
    chatConvert:value=>freeChat.convert(value,selectLocalProject),
    chatRename:(ref:{id:string;title:string})=>freeChat.rename(ref?.id,ref?.title),
    chatDelete:(id:string)=>freeChat.remove(id),
    chatSetProject:(ref:{id:string;project:string})=>{
      if(typeof ref?.project==='string' && ref.project.trim()) assertRegisteredFreeProject(ref.project,ref.id);
      return freeChat.setProject(ref?.id,ref?.project);
    },
    chatOpenFile:async(ref:{id:string;file?:string})=>{
      const file=typeof ref?.file==='string'?ref.file.trim():'';
      const target=freeChat.resolveProjectFile(ref?.id,file);
      const root=freeChat.resolveProjectFile(ref?.id,'');
      const realRoot=await fs.promises.realpath(root);
      const realTarget=await fs.promises.realpath(target);
      if(!within(realRoot,realTarget)) throw new Error('只能访问当前关联项目内的文件。');
      if(file) { shell.showItemInFolder(realTarget); return; }
      const error=await shell.openPath(realTarget);
      if(error) throw new Error(error);
    },
    chatFileDiff:(ref:{id:string;file:string})=>freeChat.fileDiff(ref?.id,ref?.file),
    globalAgentRead:()=>globalInstructions.read(),
    globalAgentSave:(payload:Record<string,unknown>)=>globalInstructions.save(payload),
    skillsList:(project?:string)=>skills.list(typeof project==='string' && project.trim()?project:(engine?.project || '')),
    skillsConfigSave:(patch:Record<string,unknown>,project?:string)=>skills.saveConfig(patch,typeof project==='string' && project.trim()?project:(engine?.project || '')),
    skillsCreate:(input:Record<string,unknown>,project?:string)=>skills.createWorkbenchSkill(input,typeof project==='string' && project.trim()?project:(engine?.project || '')),
    skillsRemove:(id:string,project?:string)=>skills.removeWorkbenchSkill(id,typeof project==='string' && project.trim()?project:(engine?.project || '')),
    skillsOpenDir:async()=>{
      fs.mkdirSync(skills.workbenchDir,{recursive:true});
      const error=await shell.openPath(skills.workbenchDir);
      if(error) throw new Error(error);
    },
    globalExperienceList:()=>store.projectExperience.listGlobal(),
    globalExperienceSave:(payload:Record<string,unknown>)=>store.projectExperience.saveManualGlobal(payload),
    globalExperienceRemove:(id:string)=>store.projectExperience.removeGlobal(id),
    openDataDir:async()=>{
      const error=await shell.openPath(dataDir);
      if(error) throw new Error(error);
    },
    teamActivity:query=>{
      if(query?.view==='projects' && !features.projectOverview) throw new Error('项目总览仍在隔离验收。');
      return feed.teamActivity(query);
    },
    deviceStatus:request=>devices.status(request),
    deviceControl:request=>{
      lifecycle.guard();
      if(request?.operation==='enable' && (handoff.transport.current() || relay.busy))
        throw new Error('请先结束电脑直传，再开启浏览器共享。');
      return devices.control(request);
    },
    devicePeers:()=>listDevicePeers(),
    relayStatus:request=>handoff.status(request),
    relayControl:request=>{
      const job=relayControl(request);
      relayOperations.add(job);
      return job.finally(()=>relayOperations.delete(job));
    },
    activityLog:request=>feed.activityLog(request),
    efficiency:query=>feed.efficiencyReport(query),
    eventInbox:query=>engine.inbox.list(query,{fromUI:true}),
    eventPolicy:request=>engine.inbox.control(request),
    refreshInbox:query=>engine.inbox.refresh(query,{fromUI:true}),
    decideInbox:request=>engine.inbox.decide(request,{fromUI:true}),
    taskBoard:options=>getTaskBoard(store.threads.detachedValues(),options,store.removedProjects,{
      projectTeam:(project:string)=>store.projectTeam(project),
      roles:store.roles,
      tools:engine.tools,
    }),
    taskBoardDelivery:(threadId:string,runId:string,includeOutcome=false)=>{
      if(typeof threadId!=='string' || !threadId || typeof runId!=='string' || !runId) return null;
      return finalDeliveryCopy(store.threads.get(threadId),runId,includeOutcome===true);
    },
    projectModelStatus:(project:string)=>{
      store.assertDispatchSettingsCurrent();
      if(!store.projectTeamSnapshot(project)?.modelGroups || store.isProjectRemoved(project)) return {needsReview:true};
      return {needsReview:store.projectModelScope(project).needsReview};
    },
    projectTeamVerification:async(project:string)=>{
      const root=await directory(project);
      const modelScope=store.projectModelScope(root);
      const info=await verification.info(root);
      if(modelScope.version!==store.projectModelScope(root).version) throw new Error('目录或模型组已变化，请重新打开项目团队核对。');
      return {...info,modelScope};
    },
    projectTeamDraft:(project:string,source:string)=>store.projectTeamDraft(project,source),
    previewModelStrategy:input=>require('./core/model-routing.cjs').preview(engine,input),
    experienceInfo:ref=>store.projectExperience.info(ref),
    changeExperience:ref=>store.projectExperience.change(ref),
    saveProjectTeam:async(ref:{project:string;modelReview?:{version:string;confirmed:boolean};team:{modelGroups?:unknown;smartQA?:boolean;requiredTest?:string;autoReviewTest?:string;autoReviewTiming?:string;continueOriginalReview?:boolean;antigravityQuotaFallback?:{provider:string;model?:string;effort?:string;codexReservePercent?:number|null}|null}|null})=>{
      const project=await directory(ref.project);
      const saved=store.projectTeam(project);
      if(ref.team?.modelGroups && !ref.modelReview?.version) throw new Error('请在项目团队重新核对当前目录及模型授权。');
      // An existing selection may outlive its script. Validate newly selected scripts against this project.
      if(ref.team?.requiredTest!==saved?.requiredTest) await verification.validateRequiredTest(project,ref.team?.requiredTest);
      if(ref.team?.autoReviewTest!==saved?.autoReviewTest ||
          ref.team?.autoReviewTiming==='before-review' && saved?.autoReviewTiming!=='before-review') {
        await verification.validateRequiredTest(project,ref.team?.autoReviewTest,'自动审查测试脚本');
      }
      return engine.saveProjectTeam(project,ref.team,ref.modelReview);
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
    threadArchive:(ref:{threadId:string;archived?:boolean})=>engine.archiveThread(ref?.threadId,ref?.archived!==false),
    threadDelete:(ref:{threadId:string})=>{
      let imageIds:string[]=[];
      try {
        const target=ref?.threadId?engine.store.threads.get(ref.threadId):null;
        imageIds=(target?.runs || []).flatMap((run:{verifications?:Array<{id?:string;hasImage?:boolean}>})=>
          (run.verifications || []).filter(item=>item?.hasImage && item?.id).map(item=>String(item.id)));
      } catch {}
      const deleted=engine.deleteThread(ref?.threadId);
      if(deleted && imageIds.length) void verification?.deleteImages(imageIds).catch(()=>{});
      return deleted;
    },
    searchHistory:(ref:{query:string;kind?:string;project?:string;offset?:number;limit?:number})=>historySearch.query(ref,{latest:true}),
    chooseDirectory,
    runExperience:async(ref:{project:string;threadId?:string;action:string;id?:string;url?:string})=>{
      if(!ref || !ref.project || !runExperience) throw new Error('请先选择项目。');
      if(ref.action==='release') return runExperience.release(ref.project);
      const check=()=>{
        if(currentProject(ref.threadId)!==ref.project || !path.isAbsolute(ref.project)) throw new Error('当前项目已切换，请重新打开运行体验。');
        store.assertProjectAvailable(ref.project);
      };
      check();
      const root=await directory(ref.project);
      if(projectTeamKey(root)!==projectTeamKey(ref.project)) throw new Error('项目目录位置已变化，请重新选择。');
      return runExperience.perform(root,ref,check);
    },
    verificationInfo:(ref:Partial<RunRef>={})=>verification.info(currentProject(ref.threadId),ref),
    verificationStartServer:async(ref:{threadId?:string;scriptId:string})=>verification.commands.startServer(await directory(currentProject(ref.threadId)),ref.scriptId),
    verificationStopServer:(ref:{threadId?:string})=>verification.commands.stopServer(currentProject(ref.threadId)),
    verificationPreview:async(ref:{threadId?:string;url:string})=>{
      await directory(currentProject(ref.threadId));
      return verification.browser.preview(ref.url);
    },
    verifyProject:(ref:RunRef & Record<string,unknown>)=>verification.run(ref),
    verifyCriteria:(ref:RunRef & {expectedCheckAt:number;itemId:string})=>verification.verifyCriteria(ref),
    suggestCriteria:(input:{text:string;project:string})=>engine.suggestCriteria(input),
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
    resolveWorkflow:async(value:{id:string;values?:Record<string,string>;project:string;goal?:unknown})=>{
      const project=await directory(value.project);
      const workflow=await workflows.resolve({id:value.id,values:value.values},{project,at:Date.now()});
      return value.goal==null?workflow:{...workflow,goal:engine.previewGoal(workflow,value.goal)};
    },
    runWorkflow:async(value:{id:string;values?:Record<string,string>;project:string;goal?:unknown;costApproval?:string;costTicket?:string})=>{
      const project=await directory(value.project);
      const workflow=await workflows.resolve({id:value.id,values:value.values},{project,at:Date.now()});
      return engine.dispatchWorkflow({project,workflow,goal:value.goal,costApproval:value.costApproval,costTicket:value.costTicket,
        source:{kind:'workflow',id:workflow.id,name:workflow.name}});
    },
    goalOverview:(ref:{project:string;offset?:number;limit?:number;state?:string;period?:string;date?:string})=>engine.goalOverview(ref),
    changeGoal:(ref:RunRef & {action:string;version:number})=>engine.changeGoal(ref),
    saveGoalReport:async(ref:RunRef & {version:number})=>{
      const {thread,run}=engine.resolve(ref);
      if(!run.goal || ref.version!==run.goal.version) throw new Error('请刷新持续目标报告。');
      return require('./core/delivery-record.cjs').saveMarkdownFile({title:'保存持续目标报告',defaultPath:'持续目标报告.md',
        body:goalMarkdown(thread,run,engine),relayLock:store.relayLock},(options:Electron.SaveDialogOptions)=>dialog.showSaveDialog(window,options));
    },
    removeWorkflow:(id:string)=>{
      const result=workflows.remove(id);
      automations.pauseWorkflow(id);
      return result;
    },
    reviewAutomationProject:(ref:{id:string;editVersion:string;purpose?:'project'|'delivery'})=>automations.reviewProject(ref),
    saveAutomation:(rule:Record<string,unknown>)=>{
      if(!features.longGoals && (rule.goal as {version?:number})?.version===2) throw new Error('长期目标仍在隔离验收。');
      if(rule.id && typeof rule.editVersion!=='string') throw new Error('未取得规则的编辑版本。请重新打开规则后核对。');
      return automations.save(rule);
    },
    toggleAutomation:({id,enabled}:{id:string;enabled:boolean})=>automations.toggle(id,enabled),
    runAutomation:(id:string)=>automations.run(id),
    automationOverview:(query:Record<string,unknown>)=>automations.readOverview(query),
    saveAutomationOverviewSummary:(filters:{range:string;project:string;category:string})=>
      saveAutomationOverviewSummary(store,automations,filters,options=>dialog.showSaveDialog(window,options)),
    recheckDelivery:(ids:RunRef & {expectedCheckAt?:number;manual?:{itemId:string;state:'passed'|'failed';note:string}})=>engine.recheckDelivery(ids),
    remediateDelivery:(ids:RunRef & {stepId?:string; expectedCheckAt?:number;itemId?:string})=>engine.remediateDelivery(ids),
    removeAutomation:(id:string)=>automations.remove(id),
    changeNightPower:input=>{
      if(!nightPower || closing) throw new Error('当前工作台未开放保持运行。');
      if(input?.action==='start') {
        lifecycle.guard();
        if(!visibleWorkbench()) throw new Error('请在本机工作台窗口中开启保持运行。');
      }
      return nightPower.change(input);
    },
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
      await writeManifest(result.filePath,plugins.example(),{relayLock:store.relayLock});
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
    autoConnectClaudeCode:async()=>{
      const res=await adapters.autoDiscoverBundled({force:true});
      if(res.status==='not-found') {
        throw new Error('未在本机找到 Claude Code（已检查 PATH、.local\\bin 与 npm 全局目录）。请先安装或点击下方手动选择文件。');
      }
      await engine.connections.invalidate('claude-code');
      await engine.refreshTools();
      return res;
    },
    removeProvider:async(id:string)=>{
      const result=await adapters.removeProvider(id);
      await engine.connections.invalidate(id);
      await engine.refreshTools();
      return result;
    },
    exportProviderExample:async()=>{
      const result=await dialog.showOpenDialog(window,{title:'选择 CLI 示例保存目录',properties:['openDirectory','createDirectory']});
      if(result.canceled) return null;
      const root=await directory(result.filePaths[0]);
      return store.relayLock.output(path.join(root,'agentdeck-cli-example'),()=>providers.exportProviderExample(root,path.join(__dirname,'cli-examples')));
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
      return result.canceled?null:selectLocalProject(result.filePaths[0]);
    },
    selectProjectFiles:async({threadId,project}:{threadId?:string;project:string})=>{
      if(!project || currentProject(threadId)!==project) throw new Error('当前项目已变更，请重新选择文件。');
      const root=await directory(project);
      const result=await dialog.showOpenDialog(window,{title:'引用项目文件（仅插入相对路径）',
        defaultPath:root,properties:['openFile','multiSelections']});
      if(result.canceled) return [];
      if(currentProject(threadId)!==project) throw new Error('当前项目已变更，请重新选择文件。');
      return projectFileReferences(root,result.filePaths);
    },
    switchProject:(project:string)=>selectLocalProject(project,true),
    pinProject:(ref:{project:string;pinned:boolean})=>engine.pinProject(ref?.project,ref?.pinned),
    removeProject:(project:string)=>{
      const removed=engine.removeProject(project,automations.projectRemovalSettings(project));
      if (removed) {
        engine.inbox.removeProject(project);
        devices.removeProject(project);
        void preview.revoke(project).catch(()=>{});
        void runExperience?.remove(project).catch(()=>{});
        if(handoff.transport.session?.root===project || handoff.opened?.key===projectTeamKey(project)) void handoff.close();
        automations.arm();
      }
      return removed;
    },
    useSample:()=>selectLocalProject(sampleProject()),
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
    readAccountQuota:(id:string)=>accountQuota.read(engine,id,agyAccounts),
    agyAccount:async(request:{op:string;id?:string})=>{
      const tool=engine.tools.find(t=>t.id==='antigravity');
      if(!tool?.available||!tool.path||closing)throw new Error('反重力 CLI 尚未就绪。');
      if(request.op==='copyVerification'){
        const link=await agyAccounts.verification(tool.path,request.id);
        clipboard.writeText(link);
        return {copied:true};
      }
      const result=await agyAccounts.action(engine,tool.path,request);
      if(request.op!=='add')accountQuota.cancel();
      return result;
    },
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
      const {binary,args,env}=adapters.loginCommand(provider,engine.overrides[provider]);
      // The CLI opens its own OAuth page and owns its credentials.
      const child=spawn(binary,args,{windowsHide:true,stdio:'ignore',cwd:dataDir,shell:false,...(env?{env}:{})});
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
    askAside:(value:RunRef & {text:string;afterStop?:boolean})=>engine.askAside(value),
    addRunSupplement:(value:RunRef & {text:string})=>engine.addRunSupplement(value),
    reviseRunSupplement:(value:RunRef & {supplementId:string;expectedAt:number;text:string|null})=>engine.reviseRunSupplement(value),
    sendQueuedSupplement:(value:RunRef & {supplementId:string})=>engine.sendQueuedSupplement(value),
    steerRunSupplement:(value:RunRef & {stepId:string;expectedAttempt?:number;text:string})=>engine.steerRunSupplement(value),
    transferRunStep:(value:RunRef & {stepId:string;expectedAttempt:number;modelOverride:ModelChoice})=>engine.transferRunStep(value),
    visualSubmit:(value: Record<string,unknown>)=>engine.visualSubmit(value),
    visualAccept:(value: {threadId:string;proposalId:string})=>engine.visualAccept(value),
    acceptNamedDraft:(value: RunRef & {version:string})=>engine.acceptNamedDraft(value),
    visualDiff:(value: {threadId:string;proposalId:string})=>engine.visualDiff(value),
    visualDiscard:async(value: {threadId:string;proposalId:string})=>{
      const draftDir=value?.threadId && value?.proposalId
        ? await engine.visualProject(value.threadId,value.proposalId).catch(()=>'')
        : '';
      const result=engine.visualDiscard(value);
      if(draftDir) await preview.revoke(draftDir).catch(()=>{});
      return result;
    },
    cancel:(value: RunRef)=>engine.cancel(value),
    retry:(value: RunRef & {stepId: string; expectedAttempt?: number; modelOverride?: ModelChoice; previewNote?: string;
      reviewEvidence?: string; verificationId?: string; useProjectConflictFallback?: boolean})=>engine.retry(value)
  };
  const guarded=new Set(['chatConvert','threadDelete','verificationStartServer','verifyProject','verifyCriteria','verificationContinueReview','verificationReReview',
    'recheckRequiredTest','parallelSaveConflictText','parallelRecheckBranch','parallelVerify','parallelAccept','parallelDiscard',
    'adoptionUndoApply','visualSubmit','visualAccept','visualDiscard','acceptNamedDraft','gitDeliveryCommit','gitDeliveryPush',
    'gitDeliveryPullRequest','gitDeliveryRepair','changeGoal','retry','transferRunStep','recheckDelivery','remediateDelivery',
    'addRunSupplement','reviseRunSupplement','sendQueuedSupplement','steerRunSupplement','compactContext','retryAutomationDeliveryRecord']);
  for(const [method,handle] of Object.entries(handlers)) {
    ipcMain.handle('deck:'+method,(event,...args)=>{
      if(!window || event.sender!==window.webContents || event.senderFrame!==window.webContents.mainFrame) throw new Error('无法从此窗口调用。');
      if(!guarded.has(method) && !(method==='runExperience' && args[0]?.action!=='release')) return handle(...args);
      const project=method==='chatConvert'?freeChat.conversionTarget(args[0]).project:currentProject(args[0]?.threadId);
      store.relayLock.assert(project,method==='gitDeliveryCommit');
      const token=Symbol();
      guardedCalls.set(token,project);
      return Promise.resolve().then(()=>handle(...args)).finally(()=>guardedCalls.delete(token));
    });
  }
}

function stopSharing() {
  devices?.end().catch(()=>console.error('关闭设备授权失败。'));
  handoff?.close().catch(()=>console.error('关闭电脑直传失败。'));
}

async function selectLocalProject(project:string,listedOnly=false) {
  return engine.setProject(project,{listedOnly,beforeSwitch:async()=>{
    if(relay.busy || handoff.job) throw new Error('请等待当前交接操作结束后再切换项目。');
    await handoff.close();
  }});
}

async function open() {
  Menu.setApplicationMenu(null);
  store=new Store(path.join(dataDir,'workspace.sqlite'));
  store.projectExperience.extended=features.experience;
  historySearch=new HistorySearch({database:path.join(dataDir,'workspace.sqlite')});
  agyAccounts=require('./core/agy-accounts.cjs').createAccounts(store,dataDir);
  adapters=providers.createProviders(store,{agyAccounts});
  engine=new Engine(store,adapters,broadcast,new ProposalWorkspaces(dataDir,store.relayLock),observeDraft);
  engine.onStreamDelta=(payload:Record<string,unknown>)=>{
    if(window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send('deck:streamDelta',payload);
    }
  };
  engine.autoAdaptInitialRoles=true;
  engine.autoDiscoverBundled=true;
  globalInstructions=require('./core/global-instructions.cjs').createGlobalInstructions(store,dataDir);
  engine.globalInstructions=globalInstructions;
  skills=require('./core/skills.cjs').createSkillRegistry(store,dataDir);
  engine.skills=skills;
  freeChat=new (require('./core/free-chat.cjs').FreeChat)(engine,agyAccounts,globalInstructions,dataDir,id=>{
    if(window && !window.isDestroyed()) window.webContents.send('deck:freeChat',{id});
  },skills);
  engine.goalTrial=features.longGoals;
  engine.gitDelivery=new GitDelivery();
  engine.inbox=new EventInbox(engine,{trial:features.eventSync,publicOnly:features.publicEventSync && !features.eventSync,
    onChange:(notice?:Record<string,unknown>,policyVersion?:number)=>
      broadcastSettings(()=>({eventNotice:notice?{...notice,policyVersion}:null}))});
  devices=new DeviceHub(engine,{mobileTrial:features.mobile,iphoneSharing:features.iphoneSharing});
  verification=new ProjectVerification({engine,commands:new ProjectCommands({screen:require('electron').screen}),browser:new LocalBrowser(BrowserWindow),dataDir});
  runExperience=new RunExperience({commands:verification.commands,browser:verification.browser,
    frameURLs:()=>window?.webContents.mainFrame.frames.map(frame=>frame.url) || [],
    openExternal:(url:string)=>shell.openExternal(url)});
  engine.goalCommands=verification.commands;
  relay=new TaskRelay(engine,(project:string)=>overlaps(devices.session?.project,project) ||
    [...guardedCalls.values()].some(root=>overlaps(root,project)) ||
    [...verification.commands.active].some(job=>!job.done && overlaps(job.root,project)) ||
    [...(freeChat?.jobs?.values() || [])].some(job=>job.chat.project && job.chat.messages.at(-1)?.access==='write' && overlaps(job.chat.project,project)));
  handoff=new RelayWorkbench(relay,new RelayTransfer(relay),{trial:features.handoff,projectMode:features.projectHandoff});
  engine.relayRecoveryOnly=!handoff.enabled && !handoff.projectMode;
  engine.assertRelayAccess=(project:string)=>handoff.assertAccess(project);
  lifecycle=powerLifecycle({monitor:powerMonitor,inbox:engine.inbox,stopSharing,wakeScheduler});
  if(features.longGoals && process.platform==='win32') nightPower=new NightPower({
    monitor:powerMonitor,blocker:require('electron').powerSaveBlocker,
    onChange:state=>{
      broadcastSettings(()=>({nightPower:state}));
      try {refreshTray();} catch {console.error('保持运行状态未能更新到托盘，请在自动化页核对。');}
    },
  });
  engine.hasActiveProjectVerification=project=>verification.projectJobs(projectTeamKey(project)).length>0;
  engine.requiredValidation=(...args)=>verification.runRequired(...args);
  engine.autoReviewValidation=(...args)=>verification.runAutomaticReviewTest(...args);
  engine.preReviewValidation=(...args)=>verification.runPreReviewTest(...args);
  engine.qaChecks=(project:string,signal:AbortSignal,receipt:unknown)=>require('./core/smart-qa.cjs')
    .collectEvidence({project,signal,receipt,dataDir,commands:verification.commands,BrowserWindow});
  parallel=new ParallelJobs({engine,workspaces:new ParallelWorkspaces(dataDir,store.relayLock),commands:verification.commands});
  verification.recover();
  plugins=new Plugins({store,builtinDir:path.join(__dirname,'extensions'),onChange:broadcast});
  workflows=new Workflows({store,onChange:broadcast});
  packs=new ExtensionPacks({store,plugins,workflows,onChange:broadcast});
  compatibility=new CliCompatibility({store,adapters,overrides:()=>engine.overrides,
    onChange:()=>broadcastSettings(()=>({compatibility:compatibility.snapshot()}))});
  engine.readAutomationQuota=(signal:AbortSignal,reservePercent:number,expectedBinary?:string,project?:string)=>
    engine.readAutomationCodexQuota(project ?? dataDir,signal,reservePercent,expectedBinary);
  automations=new Automations({store,
    approveCost:(workflow,goal)=>prepareGoal(engine,workflow,goal)?.billing?.version,
    consumeCost:(version:string,ticket:string)=>engine.consumeCost(version,ticket),
    dispatch:job=>job.workflow?engine.dispatchWorkflow(job):engine.dispatchAutomation(job),
    readCodexQuota:engine.readAutomationQuota,
    resolveCommand:ref=>plugins.resolve(ref),resolveWorkflow:(ref,context)=>workflows.resolve(ref,context),
    onChange:()=>broadcastSettings(()=>({automations:automations.snapshot()}))});
  feed=new WorkspaceFeed({engine,globals:()=>({...engine.globals(),...workspaceSettings()}),automations:()=>automations.snapshot()});
  engine.isAutomationPaused=(id:string)=>!automations.rules.some(rule=>rule.id===id && rule.enabled);
  engine.automationCostGrant=(source,version:string)=>automations.rules.some(rule=>rule.id===source.id &&
    rule.costApproval===version && rule.costClaim===source.occurrence && rule.goal?.allowMetered===true);
  engine.pauseGoalRule=(id:string)=>{if(automations.rules.some(rule=>rule.id===id && rule.enabled)) automations.toggle(id,false);};
  engine.automationCodexReserve=(id:string)=>automations.rules.find(rule=>rule.id===id)?.codexReservePercent;
  startupPreference={supported:false,enabled:false};
  labsPrefs=require('./core/labs-preferences.cjs').createLabsPreferences(store,{
    features,
    relayStates:relayDisplay().relayStates,
    nightPower:nightPower?.snapshot?.() ?? null,
  });
  labsPrefs.initialize();
  const background=app.commandLine.hasSwitch('background');
  if(background && !automations.hasScheduled()){app.quit();return;}
  if(!store.settings.has('project')) await engine.setProject(sampleProject(),{remember:false});
  registerHandlers();
  const initialAppearance=appearance();
  window=new BrowserWindow({
    title:'AgentDeck · 协作工作台',width:1340,height:870,minWidth:775,minHeight:555,
    icon:path.join(__dirname,'scripts','agentdeck.ico'),
    ...(process.platform==='win32'?{titleBarStyle:'hidden',titleBarOverlay:windowOverlay()}:{}),
    backgroundColor:windowColor(),show:false,
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),additionalArguments:['--agentdeck-initial-appearance='+encodeURIComponent(JSON.stringify(initialAppearance))],nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true},
  });
  window.on('resize',syncCaptionSize);
  window.on('maximize',syncCaptionSize);
  window.on('unmaximize',syncCaptionSize);
  syncCaptionSize();
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  window.webContents.on('did-start-navigation',event=>{
    if(event.isMainFrame && !event.isSameDocument) handoff.resetPreview();
  });
  window.webContents.on('render-process-gone',()=>handoff.resetPreview());
  // Chromium may paint and report a visible document before a tray window
  // has ever been shown. Publish the native state for passive catalog reads.
  const visibilityChanged=()=>broadcastSettings(()=>({windowVisible:visibleWorkbench()}));
  window.on('show',visibilityChanged);
  window.on('hide',visibilityChanged);
  window.on('minimize',visibilityChanged);
  window.on('restore',visibilityChanged);
  const guardFrame=(event:any)=>{
    if(!event.isMainFrame && event.url!=='about:blank' && !preview.allowsFrameUrl(event.url) && !runExperience?.allows(event.url)) event.preventDefault();
  };
  window.webContents.on('will-frame-navigate',guardFrame);
  window.webContents.on('will-redirect',guardFrame);
  window.webContents.on('will-attach-webview',event=>event.preventDefault());
  window.webContents.session.setPermissionCheckHandler(()=>false);
  window.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  window.webContents.session.on('will-download',event=>event.preventDefault());
  window.once('ready-to-show',()=>{if(!background || !ensureTray()) window?.show();});
  window.on('focus',()=>{
    nightPower?.refresh();
    broadcastSettings(relayDisplay);
    if(!startupPreference.supported) return;
    const current=readStartup();
    if(current.enabled!==startupPreference.enabled){startupPreference=current;broadcastSettings(()=>({startupPreference}));}
  });
  window.on('close',event=>{
    accountQuota.cancel();
    void engine.cancelCodexRateLimits();
    if(!closing) {
      const active=freeChat.jobs.size>0 || engine.hasActiveWork() || verification.active.size>0 ||
        parallel.jobs.size>0 || automations.inFlight.size>0;
      if(active || closeBehavior()==='tray') {
        event.preventDefault();
        if(ensureTray()) window?.hide();
        else if(window) void dialog.showMessageBox(window,{
          type:'warning',message:'无法创建系统托盘图标，已保留工作台窗口。',
          detail:active?'请等待当前任务结束后再试。':'可在设置中将「关闭窗口时」改为「退出程序」。'
        });
      }
    }
  });
  nativeTheme.on('updated',appearanceChanged);
  window.on('closed',()=>{nativeTheme.removeListener('updated',appearanceChanged);window=null;});
  // Do not let initial CLI probing delay background automation scheduling or delivery recovery.
  void engine.refreshTools().catch(error=>{
    if(!closing) console.error('工具连接检测失败',error?.message || String(error));
  });
  const loadPromise=window.loadFile(index);
  const recoveryPromise=(async()=>{
    await engine.recoverVisual();
    await engine.recoverDeliveries();
    await parallel.recover();
    await engine.recoverAutomationRuns();
  })();
  setImmediate(()=>{
    if(closing) return;
    startupPreference=readStartup();
    broadcastSettings(()=>({startupPreference}));
  });
  await Promise.all([loadPromise,recoveryPromise]);
  if(closing) return;
  if(app.isPackaged && dataDir.toLowerCase()===ordinaryProfile.toLowerCase()) {
    try { await require('./core/receipt-resume.cjs').resumeOnce(engine,dataDir); }
    catch(error) { console.error('原任务未自动恢复，保留原记录。',error?.message); }
  }
  automations.start();
  void engine.recoverAutomationDeliveryRecords();
  lifecycle.start();
  broadcast();
}

function wakeScheduler() {if(!closing) automations?.tick().catch(error=>console.error('自动化恢复失败',error.message));}

// Run synchronous shutdown hooks immediately. One failing component must
// not strand a hidden instance or skip draining unrelated work.
async function closePart(stop:()=>unknown) {
  try {await stop();}
  catch(error) {console.error('工作台关闭失败',error instanceof Error?error.message:String(error));}
}
async function closeWorkbench() {
  const start=[
    closePart(()=>freeChat?.close()),
    closePart(()=>engine.beginClose()),
    closePart(()=>nightPower?.close()),
    closePart(()=>lifecycle?.close()),
    closePart(()=>tray?.destroy()),
    ...Array.from(loginChildren.values(),child=>closePart(()=>terminateProcessTree(child))),
    closePart(()=>automations?.stop()),
  ];
  tray=null;
  await Promise.all(start);
  await Promise.all([
    // Keep the engine available until interrupted verification receipts are saved.
    closePart(()=>runExperience?.close()).then(()=>closePart(()=>verification?.close())).then(()=>closePart(()=>engine.stop())),
    ...[engine.inbox,devices,handoff,preview,parallel,compatibility,historySearch]
      .map(resource=>closePart(()=>resource?.close())),
    ...Array.from(relayOperations,job=>closePart(()=>job)),
  ]);
}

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
    if(shutdownComplete || !engine) return;
    event.preventDefault();
    if(closing) return;
    closing=true;
    agyAccounts.close();accountQuota.cancel();
    void closePart(closeWorkbench)
      .finally(()=>closePart(()=>store?.close()))
      .finally(()=>{shutdownComplete=true;app.quit();});
  });
} else app.quit();

