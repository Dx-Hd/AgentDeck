'use strict';
const {contextBridge,ipcRenderer} = require('electron');
const api={};
if (process.isMainFrame) {
  let current=null;
  const argPrefix='--agentdeck-initial-appearance=';
  const arg=process.argv.find(item=>typeof item==='string' && item.startsWith(argPrefix));
  if (arg) {
    try { current=JSON.parse(decodeURIComponent(arg.slice(argPrefix.length))); }
    catch { current=null; }
  }
  if (!current) current=ipcRenderer.sendSync('deck:initialAppearance');
  api.initialAppearance=current;
  const apply=()=>{
    const root=document.documentElement;
    if (!root || !current) return;
    root.toggleAttribute('data-window-overlay',process.platform==='win32');
    root.dataset.theme=current.resolvedTheme;
    root.dataset.systemTheme=current.systemTheme;
    root.dataset.accent=current.accent;
    root.dataset.fontSize=current.fontSize;
  };
  if (document.documentElement) apply();
  else {
    const firstElement=new MutationObserver(()=>{
      if (!document.documentElement) return;
      firstElement.disconnect();
      apply();
    });
    firstElement.observe(document,{childList:true});
  }
  function updateAppearance(next) {
    if (!next) return;
    if (current && next.resolvedTheme===current.resolvedTheme && next.systemTheme===current.systemTheme &&
        next.accent===current.accent && next.fontSize===current.fontSize) return;
    current=next;
    apply();
  }
  ipcRenderer.on('deck:workspace',(_event,frame)=>updateAppearance(frame?.globals?.appearance));
  ipcRenderer.on('deck:snapshot',(_event,state)=>updateAppearance(state?.appearance));
}
for(const method of ['snapshot','workspaceState','threadDetail','selectedDetail','threadArchive','threadDelete','searchHistory','setAppearance','environment','readContext','compactContext','selectProject','useSample','listModels','connectionModels','refreshTools','checkConnection','cancelConnection','setBinary','login','openProject','openArtifact','previewInfo','previewOpen','saveRole','createRole','setRoleEnabled','send','addRunSupplement','visualSubmit','visualAccept','acceptNamedDraft','visualDiff','visualDiscard','cancel','retry',
  'chooseDirectory','selectProjectFiles','switchProject','pinProject','removeProject','taskBoard','saveProjectTeam','projectTeamVerification','projectModelStatus','projectTeamDraft','adoptionUndoPreview','adoptionUndoApply','saveAutomation','toggleAutomation','runAutomation','removeAutomation','setStartupPreference','recheckDelivery','remediateDelivery',
  'reviseRunSupplement','sendQueuedSupplement','steerRunSupplement','askAside','transferRunStep','recheckRequiredTest',
  'experienceInfo','changeExperience','previewModelStrategy',
  'reviewDiff','gitDeliveryPreview','gitDeliveryCommit','gitDeliveryPush','gitDeliveryPullRequest','gitDeliveryStatus','gitDeliveryFailure','gitDeliveryRepair','gitDeliveryOpenArtifact',
  'copyDelivery','saveDeliveryRecord','openAutomationDeliveryRecord','retryAutomationDeliveryRecord',
  'previewWorkflow','saveWorkflow','resolveWorkflow','runWorkflow','removeWorkflow','goalOverview','changeGoal','saveGoalReport',
  'teamActivity','activityLog','efficiency','eventInbox','eventPolicy','refreshInbox','decideInbox',
  'deviceStatus','deviceControl',
  'devicePeers','relayStatus','relayControl','chatHistory','chatRead','chatOptions','chatStart','chatStop','chatConvertPreview','chatConvertCancel','chatConvert','chatRename','chatArchive','chatDelete','chatSetProject','chatOpenFile','chatFileDiff','setCloseBehavior','setSendShortcut',
  'globalAgentRead','globalAgentSave','skillsList','skillsConfigSave','skillsCreate','skillsRemove','skillsOpenDir','setLabsPreferences','globalExperienceList','globalExperienceSave','globalExperienceRemove','openDataDir',
  'automationOverview','changeNightPower','reviewAutomationProject','saveAutomationOverviewSummary','readCodexRateLimits','cancelCodexRateLimits','antigravityQuotaStatus','readAccountQuota','agyAccount',
  'runExperience','verificationInfo','verificationStartServer','verificationStopServer','verificationPreview','verifyProject','verifyCriteria','suggestCriteria','verificationCancel','verificationImage','verificationRecord','verificationContinueReview','verificationReReview',
  'startParallel','parallelInfo','parallelPreview','parallelVerify','parallelCancelCheck','parallelAccept','parallelDiscard','parallelRecheckBranch','parallelOpenBranch','parallelConflictText','parallelSaveConflictText',
  'previewPack','installPack','pinPack','rollbackPack','removePack','exportPack','exportInstalledPack','compatibilityCheck','compatibilityCancel',
  'previewPlugin','installPlugin','togglePlugin','removePlugin','resolvePluginCommand','exportPluginExample',
  'previewProvider','previewBundledProvider','installProvider','autoConnectClaudeCode','removeProvider','exportProviderExample']){
  api[method]=(...args)=>ipcRenderer.invoke('deck:'+method,...args);
}
api.taskBoardDelivery=(threadId,runId,includeOutcome=false)=>includeOutcome===true
  ? ipcRenderer.invoke('deck:taskBoardDelivery',threadId,runId,true)
  : ipcRenderer.invoke('deck:taskBoardDelivery',threadId,runId);
api.subscribeWorkspace=callback=>{
  if(typeof callback!=='function') return ()=>{};
  const listener=(_event,frame)=>callback(frame);
  ipcRenderer.on('deck:workspace',listener);
  return ()=>ipcRenderer.removeListener('deck:workspace',listener);
};
api.subscribe=callback=>{
  if(typeof callback!=='function') return ()=>{};
  let watching=true,loading=false,dirty=false;
  async function read() {
    dirty=true;
    if(loading) return;
    loading=true;
    try {
      while(watching && dirty) {
        dirty=false;
        const state=await api.snapshot();
        if(watching && !dirty) callback(state);
      }
    } catch { /* The window can be closed while the compatibility snapshot is in flight. */ }
    finally {loading=false;}
  }
  const unsubscribe=api.subscribeWorkspace(read);
  const listener=(_event,state)=>callback(state);
  ipcRenderer.on('deck:snapshot',listener);
  return ()=>{watching=false;unsubscribe();ipcRenderer.removeListener('deck:snapshot',listener);};
};
api.subscribeFreeChat=callback=>{
  if(typeof callback!=='function') return ()=>{};
  const listener=(_event,payload)=>callback(payload);
  ipcRenderer.on('deck:freeChat',listener);
  return ()=>ipcRenderer.removeListener('deck:freeChat',listener);
};
api.subscribeStreamDelta=callback=>{
  if(typeof callback!=='function') return ()=>{};
  const listener=(_event,payload)=>callback(payload);
  ipcRenderer.on('deck:streamDelta',listener);
  return ()=>ipcRenderer.removeListener('deck:streamDelta',listener);
};
api.subscribeNavigation=callback=>{
  if(typeof callback!=='function') return ()=>{};
  const listener=(_event,page)=>{if(page==='automations' || page==='automation-overview') callback(page);};
  ipcRenderer.on('deck:navigate',listener);
  return ()=>ipcRenderer.removeListener('deck:navigate',listener);
};
contextBridge.exposeInMainWorld('agentDeck',api);

