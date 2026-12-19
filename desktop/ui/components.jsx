import React,{useEffect,useRef,useState} from 'react';
import {Badge} from './affectui/index.jsx';

const shapes = {
  refresh: <path d="M20 10a8 8 0 1 0-1 7M20 4v6h-6"/>,
  board: <><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M8 8v7m4-7v4m4-4v9"/></>,
  wave: <path d="M2 7q5-4 10 0t10 0M2 12q5-4 10 0t10 0M2 17q5-4 10 0t10 0"/>,
  attach: <path d="M20 11 11 20a6 6 0 0 1-8.5-8.5l8.8-8.8a4 4 0 1 1 5.7 5.7l-8.9 8.9a2 2 0 0 1-2.8-2.8L14 6"/>,
  tune: <><path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="17" r="2"/></>,
  stack: <><path d="m3 8 9-5 9 5-9 5-9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  messages: <><path d="M5 4.5h14A1.5 1.5 0 0 1 20.5 6v9a1.5 1.5 0 0 1-1.5 1.5H9L4 20v-4.5A2 2 0 0 1 3.5 14V6A1.5 1.5 0 0 1 5 4.5Z"/><path d="M7.5 9h9M7.5 12h5.5"/></>,
  roles: <><circle cx="9" cy="8" r="3"/><path d="M3 19v-1a6 6 0 0 1 12 0v1M16 5.5a3 3 0 0 1 0 5.2M18 14a5 5 0 0 1 3 4.6"/></>,
  plug: <><path d="M7 10h10v2a5 5 0 0 1-10 0v-2ZM9 6v4m6-4v4m-3 7v4"/></>,
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2.4 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>,
  open: <><path d="M13 5h6v6M19 5l-8.5 8.5"/><path d="M10 7H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-4"/></>,
  route: <><rect x="3" y="3" width="5" height="5" rx="1.3"/><rect x="16" y="9.5" width="5" height="5" rx="1.3"/><rect x="3" y="16" width="5" height="5" rx="1.3"/><path d="M8 5.5h2a3 3 0 0 1 3 3V12h3m-3 0v3.5a3 3 0 0 1-3 3H8"/></>,
  sidebar: <><rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M15 4.5v15"/></>,
  settings: <><path d="m9.5 4 .6-2h3.8l.6 2 1.8 1.1 2.1-.5 1.9 3.3-1.5 1.5v2.2l1.5 1.5-1.9 3.3-2.1-.5-1.8 1.1-.6 2h-3.8l-.6-2L7.7 16l-2.1.5-1.9-3.3 1.5-1.5V9.5L3.7 8l1.9-3.3 2.1.5L9.5 4Z" transform="translate(0 1)"/><circle cx="12" cy="11.6" r="3.1"/></>,
  back: <path d="m10 5-7 7 7 7M4 12h17"/>,
  compose: <><path d="M11 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-5"/><path d="m17 3 4 4-9.5 9.5-4.1.7.7-4.2L17 3Z"/></>,
  menu: <path d="M4 6h16M4 12h16M4 18h16"/>,
  check: <path d="m5 12 4.5 4.5L19 7"/>,
  verify: <><rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="m7.5 12 3 3 6-6"/></>,
  arrow: <path d="m12 19 0-14m-6 6 6-6 6 6"/>,
  chevron: <path d="m9 6 6 6-6 6"/>,
  down: <path d="m6 9 6 6 6-6"/>,
  stop: <rect x="6" y="6" width="12" height="12" rx="2"/>,
  retry: <><path d="M3 6v5h5"/><path d="M4.2 10a8 8 0 1 1 .9 7"/></>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  edit: <><path d="m14 6 4 4M4 20l4.8-1.1L20 7.7 16.3 4 5.1 15.2 4 20Z"/></>,
  file: <><path d="M6 3h7l5 5v13H6V3Z"/><path d="M13 3v5h5M9 13h6M9 16h4"/></>,
  sample: <><path d="M8 4h8M10 4v5l-5.8 9.3A1.8 1.8 0 0 0 5.8 21h12.4a1.8 1.8 0 0 0 1.6-2.7L14 9V4M8 14h8"/></>,
  screen: <><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v3m-4 0h8"/></>,
  branch: <><circle cx="7" cy="5" r="2"/><circle cx="7" cy="19" r="2"/><circle cx="17" cy="7" r="2"/><path d="M7 7v10m0-3c6 0 10-1 10-5"/></>,
  terminal: <><rect x="3" y="4.5" width="18" height="15" rx="2.2"/><path d="m7 9 2.5 3L7 15m5.5 0h4"/></>,
  clock: <><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.5 2"/></>,
  search: <><circle cx="10" cy="10" r="6"/><path d="m14.5 14.5 5 5"/></>,
  more: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
  pin: <><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></>,
  archive: <><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8M10 12h4"/></>,
  restore: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></>,
  trash: <><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></>,
};

export function Icon({name,size=18,className=''}) {
  return <svg className={'icon '+className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[name]}</svg>;
}

export function Mark({large=false}) {
  return <span className={'deck-mark'+(large?' large':'')} aria-hidden="true"><img src="./studio/snowflake.png" alt="" draggable={false}/></span>;
}

export function SnowflakeSpinner({size=15,className=''}) {
  return <img className={'snowflake-spinner'+(className?' '+className:'')} src="./studio/snowflake.png"
    width={size} height={size} alt="" aria-hidden="true" draggable={false}/>;
}

const defaultTools=[{id:'codex',name:'Codex'},{id:'antigravity',name:'Antigravity'}];
export const ProviderDirectoryContext=React.createContext(defaultTools);
export const providerOptions=tools=>tools?.length?tools:defaultTools;
export const providerName=(id,tools)=>providerOptions(tools).find(tool=>tool.id===id)?.name ||
  defaultTools.find(tool=>tool.id===id)?.name || id || '未指定';
export function useProviderName() {
  const tools=React.useContext(ProviderDirectoryContext);
  return id=>providerName(id,tools);
}
export const projectName = path => String(path || '').replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path || '选择项目';
export const stateName = state => ({queued:'等待中',running:'执行中',completed:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断',skipped:'已跳过',waiting:'等待中',blocked:'等待上游'}[state] || state || '待执行');
export const isActive = state => state === 'queued' || state === 'running';
export const canRetry = state => ['failed','interrupted','cancelled'].includes(state);
export const roleTone = role => {
  const text = (role?.id || role?.roleId || '') + (role?.name || role?.roleName || '');
  if (/designer|design|设计/.test(text)) return 'blue';
  if (/review|audit|审查|核查/.test(text)) return 'purple';
  if (/develop|engineer|dev|开发|工程师/.test(text)) return 'amber';
  return 'green';
};

export function Avatar({role,small=false}) {
  const text = role?.name || role?.roleName || '职';
  return <span aria-hidden="true" className={'role-avatar '+roleTone(role)+(small?' small':'')}>{Array.from(text)[0]}</span>;
}

const stateTones={running:'info',completed:'success',failed:'danger',interrupted:'danger',
  queued:'warning',waiting:'warning',blocked:'warning'};

export function StateLabel({state}) {
  return <Badge className={'state state-'+state} tone={stateTones[state] || 'neutral'} dot>{stateName(state)}</Badge>;
}

const timeFmtToday=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
const timeFmtDate=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});

export function timeText(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.getFullYear()===now.getFullYear() && date.getMonth()===now.getMonth() && date.getDate()===now.getDate();
  return (sameDay ? timeFmtToday : timeFmtDate).format(date);
}

export function EmptyNote({icon,title,children}) {
  return <div className="empty-note"><span className="note-icon"><Icon name={icon}/></span><div><strong>{title}</strong>{children && <p>{children}</p>}</div></div>;
}

const windowsTarget = character => {
  const segment = String.raw`${character}+(?<! )`;
  const prefix = String.raw`(?:[a-z]:[\\/]|\\\\${segment}[\\/]${segment}[\\/])`;
  return String.raw`${prefix}(?:${segment}[\\/])*${segment}(?::[0-9]+)?`;
};
const windowsAngleTarget = windowsTarget(String.raw`[^\\/:<>"|?*\x00-\x1f]`);
const windowsBareTarget = windowsTarget(String.raw`[^\\/:<>"|?*\s()]`);
const fileTarget = String.raw`<file:\/\/[^>\n]+>|file:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+?|<${windowsAngleTarget}>|${windowsBareTarget}`;
const inlinePieces = new RegExp(String.raw`(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\((?:${fileTarget})\)|(?<!\*)\*(?!\s)[^*\n]+?(?<!\s)\*(?!\*))`, 'gi');

function CopyCodeButton({text}) {
  const [copied,setCopied]=useState(false);
  const timer=useRef(null);
  useEffect(()=>()=>{if(timer.current) clearTimeout(timer.current);},[]);
  async function handleCopy() {
    try {
      if(navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else if(window.agentDeck?.copyDelivery) await window.agentDeck.copyDelivery(text);
      else return;
      setCopied(true);
      if(timer.current) clearTimeout(timer.current);
      timer.current=setTimeout(()=>setCopied(false),1600);
    } catch {
      try {
        if(window.agentDeck?.copyDelivery) {
          await window.agentDeck.copyDelivery(text);
          setCopied(true);
          if(timer.current) clearTimeout(timer.current);
          timer.current=setTimeout(()=>setCopied(false),1600);
        }
      } catch {}
    }
  }
  return <button type="button" className="code-copy-btn" onClick={handleCopy} aria-label={copied?'已复制代码':'复制代码'}>
    <Icon name={copied?'check':'file'} size={12}/><span>{copied?'已复制':'复制'}</span>
  </button>;
}

function Inline({text}) {
  // Small display-only subset. File paths and text returned by CLIs stay inert.
  const pieces = String(text).split(inlinePieces);
  return pieces.map((s,i)=>{
    if (s.charCodeAt(0)===96 && s.charCodeAt(s.length-1)===96) return <code key={i}>{s.slice(1,-1)}</code>;
    if (s.startsWith('**') && s.endsWith('**') && s.length>4) return <strong key={i}><Inline text={s.slice(2,-2)}/></strong>;
    if (i%2===1 && s.startsWith('*') && s.endsWith('*') && s.length>2) return <em key={i}><Inline text={s.slice(1,-1)}/></em>;
    if (i%2===1 && s.startsWith('[')) {
      const labelEnd = s.indexOf('](');
      const target = s.slice(labelEnd + 2, -1);
      const title = target.startsWith('<') ? target.slice(1, -1) : target;
      return <span key={i} className="inline-file" title={title}><Icon name="file" size={13}/>{s.slice(1,labelEnd)}</span>;
    }
    return s;
  });
}

const tableSeparator = /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/;
const parseTableRow = line => line.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(cell=>cell.trim());

export const RichText=React.memo(function RichText({text}) {
  const lines = String(text || '').split(/\r?\n/);
  const blocks=[];
  let prose=[], code=null, lang='', quote=[], list=null;
  const flushProse=()=>{
    if (prose.length) {
      blocks.push(<p key={blocks.length}><Inline text={prose.join('\n')}/></p>);
      prose=[];
    }
  };
  const flushQuote=()=>{
    if (quote.length) {
      blocks.push(<blockquote key={blocks.length}><p><Inline text={quote.join('\n')}/></p></blockquote>);
      quote=[];
    }
  };
  const flushList=()=>{
    if (list) {
      const Tag=list.ordered?'ol':'ul';
      blocks.push(<Tag key={blocks.length}>{list.items.map((item,idx)=><li key={idx}><Inline text={item}/></li>)}</Tag>);
      list=null;
    }
  };
  const flushText=()=>{flushProse();flushQuote();flushList();};
  const flushCode=()=>{
    const body=code.join('\n');
    const label=lang || '代码';
    blocks.push(<div key={blocks.length} className="code-block-wrap">
      <div className="code-block-head"><span className="code-block-lang">{label}</span><CopyCodeButton text={body}/></div>
      <pre className="code-block" aria-label={label}>{body}</pre>
    </div>);
    code=null;
  };
  for (let i=0;i<lines.length;i++) {
    const line=lines[i];
    if (/^\s*\x60\x60\x60/.test(line)) {
      if (code) flushCode();
      else { flushText(); code=[]; lang=line.trim().slice(3).trim(); }
      continue;
    }
    if (code) { code.push(line); continue; }
    if (!line.trim()) { flushText(); continue; }
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) { flushText(); blocks.push(<hr key={blocks.length}/>); continue; }
    if (/^#{1,5}\s/.test(line)) { flushText(); blocks.push(<h4 key={blocks.length}><Inline text={line.replace(/^#+\s*/, '')}/></h4>); continue; }
    if (line.includes('|') && i+1<lines.length && tableSeparator.test(lines[i+1])) {
      flushText();
      const headers=parseTableRow(line);
      const rows=[];
      i+=2;
      while(i<lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(parseTableRow(lines[i]));
        i++;
      }
      i--;
      blocks.push(<div key={blocks.length} className="rich-table-wrap"><table>
        <thead><tr>{headers.map((cell,idx)=><th key={idx}><Inline text={cell}/></th>)}</tr></thead>
        {rows.length>0 && <tbody>{rows.map((row,rIdx)=><tr key={rIdx}>{headers.map((_,cIdx)=><td key={cIdx}><Inline text={row[cIdx] ?? ''}/></td>)}</tr>)}</tbody>}
      </table></div>);
      continue;
    }
    const qMatch=/^>\s?(.*)$/.exec(line);
    if (qMatch) { flushProse(); flushList(); quote.push(qMatch[1]); continue; }
    const ulMatch=/^\s*[-*+]\s+(.*)$/.exec(line);
    if (ulMatch) {
      flushProse(); flushQuote();
      if (!list || list.ordered) { flushList(); list={ordered:false,items:[]}; }
      list.items.push(ulMatch[1]);
      continue;
    }
    const olMatch=/^\s*\d+\.\s+(.*)$/.exec(line);
    if (olMatch) {
      flushProse(); flushQuote();
      if (!list || !list.ordered) { flushList(); list={ordered:true,items:[]}; }
      list.items.push(olMatch[1]);
      continue;
    }
    flushQuote(); flushList();
    prose.push(line);
  }
  flushText();
  if (code) flushCode();
  return <div className="rich-text">{blocks}</div>;
});
