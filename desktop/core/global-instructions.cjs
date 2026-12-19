'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {atomicWriteFileSync,readBoundedTextSync}=require('./fs-atomic.cjs');

const SETTING_KEY='globalAgentV1';
const MAX_CONTENT=24000;
const MAX_PROMPT=12000;
const MAX_PROJECT_PROMPT=8000;
const DEFAULTS={
  applyToTeam:true,
  applyToFreeChat:true,
  freeChatUseGlobalExperience:true,
  readProjectAgentsMd:true,
};

function normalizePrefs(raw) {
  return {
    applyToTeam:typeof raw?.applyToTeam==='boolean'?raw.applyToTeam:DEFAULTS.applyToTeam,
    applyToFreeChat:typeof raw?.applyToFreeChat==='boolean'?raw.applyToFreeChat:DEFAULTS.applyToFreeChat,
    freeChatUseGlobalExperience:typeof raw?.freeChatUseGlobalExperience==='boolean'?raw.freeChatUseGlobalExperience:DEFAULTS.freeChatUseGlobalExperience,
    readProjectAgentsMd:typeof raw?.readProjectAgentsMd==='boolean'?raw.readProjectAgentsMd:DEFAULTS.readProjectAgentsMd,
  };
}

function createGlobalInstructions(store, dataDir) {
  const filePath=path.join(dataDir,'AGENT.md');
  function prefs() {
    return normalizePrefs(store?.settings?.get(SETTING_KEY));
  }
  function readFile() {
    try {
      const {text}=readBoundedTextSync(filePath,MAX_CONTENT*4+64);
      return {exists:true,content:text.slice(0,MAX_CONTENT)};
    } catch {
      return {exists:false,content:''};
    }
  }
  function read() {
    const file=readFile();
    return {path:filePath,exists:file.exists,content:file.content,...prefs()};
  }
  function save(input={}) {
    if(input===null || typeof input!=='object') throw new Error('无效的全局指令设置。');
    const current=prefs();
    const nextPrefs={
      applyToTeam:typeof input.applyToTeam==='boolean'?input.applyToTeam:current.applyToTeam,
      applyToFreeChat:typeof input.applyToFreeChat==='boolean'?input.applyToFreeChat:current.applyToFreeChat,
      freeChatUseGlobalExperience:typeof input.freeChatUseGlobalExperience==='boolean'?input.freeChatUseGlobalExperience:current.freeChatUseGlobalExperience,
      readProjectAgentsMd:typeof input.readProjectAgentsMd==='boolean'?input.readProjectAgentsMd:current.readProjectAgentsMd,
    };
    if(input.content!==undefined) {
      if(typeof input.content!=='string') throw new Error('全局指令内容必须是文本。');
      if(input.content.length>MAX_CONTENT) throw new Error('全局指令不能超过 '+MAX_CONTENT+' 字。');
      fs.mkdirSync(path.dirname(filePath),{recursive:true});
      try {
        if(fs.lstatSync(filePath).isSymbolicLink()) throw new Error('全局指令文件不能是符号链接。');
      } catch(error) {
        if(error?.code!=='ENOENT') throw error;
      }
      atomicWriteFileSync(filePath,input.content,{encoding:'utf8',mode:0o600});
    }
    store.set(SETTING_KEY,nextPrefs);
    return read();
  }
  function readProjectAgents(projectDir) {
    if(!prefs().readProjectAgentsMd || typeof projectDir!=='string' || !projectDir.trim()) return null;
    for(const name of ['AGENTS.md','AGENT.md']) {
      const candidate=path.join(projectDir,name);
      try {
        const {text,truncated}=readBoundedTextSync(candidate,MAX_PROJECT_PROMPT*4+64);
        const raw=text.trim();
        if(!raw) continue;
        return {name,text:(raw.length>MAX_PROJECT_PROMPT || truncated)?raw.slice(0,MAX_PROJECT_PROMPT)+'…（已截断）':raw};
      } catch {
        // Ignore missing or unreadable project instruction files.
      }
    }
    return null;
  }
  function promptText(target,projectDir='') {
    if(target!=='team' && target!=='free') return '';
    const p=prefs();
    let globalPart='';
    if((target==='team' && p.applyToTeam) || (target==='free' && p.applyToFreeChat)) {
      const trimmed=readFile().content.trim();
      if(trimmed) globalPart=trimmed.length>MAX_PROMPT?trimmed.slice(0,MAX_PROMPT)+'…（已截断）':trimmed;
    }
    const projectPart=projectDir?readProjectAgents(projectDir):null;
    if(globalPart && projectPart)
      return globalPart+'\n\n项目根目录指令（'+projectPart.name+'）：\n'+projectPart.text;
    if(projectPart) return '项目根目录指令（'+projectPart.name+'）：\n'+projectPart.text;
    return globalPart;
  }
  return {filePath,prefs,read,save,readProjectAgents,promptText};
}

module.exports={createGlobalInstructions,SETTING_KEY,MAX_CONTENT,MAX_PROMPT,MAX_PROJECT_PROMPT};
