'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { directory, within } = require('./workspace.cjs');
const { pickerSource } = require('./preview-picker.cjs');

const formats = {
  '.html':'text/html; charset=utf-8', '.htm':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8',
  '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.json':'application/json',
  '.webmanifest':'application/manifest+json', '.wasm':'application/wasm', '.txt':'text/plain; charset=utf-8',
  '.csv':'text/csv; charset=utf-8', '.xml':'application/xml', '.svg':'image/svg+xml', '.png':'image/png',
  '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif', '.webp':'image/webp', '.avif':'image/avif',
  '.ico':'image/x-icon', '.bmp':'image/bmp', '.woff':'font/woff', '.woff2':'font/woff2', '.ttf':'font/ttf',
  '.otf':'font/otf', '.eot':'application/vnd.ms-fontobject', '.mp4':'video/mp4', '.webm':'video/webm',
  '.ogv':'video/ogg', '.mp3':'audio/mpeg', '.ogg':'audio/ogg', '.m4a':'audio/mp4', '.wav':'audio/wav',
  '.vtt':'text/vtt',
};
const html = /\.html?$/i;
const skipped = new Set(['node_modules','vendor','.git','venv','__pycache__','coverage']);

function safeSegment(value) {
  return Boolean(value) && !value.startsWith('.') && !/[\\/:\u0000-\u001f\u007f]/.test(value)
    && !/[. ]$/.test(value) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
}

function parts(value) {
  if (typeof value !== 'string' || value.length>8192) throw new Error('预览文件路径无效。');
  const result=value.split('/');
  if (!result.every(safeSegment)) throw new Error('请选择项目内的网页。');
  return result;
}

async function existing(root, segments) {
  const target=await fs.realpath(path.join(root,...segments));
  const relative=path.relative(root,target);
  if (!relative || !within(root,target) || !relative.split(path.sep).every(safeSegment)) throw new Error('文件不在可预览的项目范围内。');
  return target;
}

async function list(root) {
  const pending=[''], files=[];
  let count=0, truncated=false;
  for (let i=0;i<pending.length && !truncated;i++) {
    const relative=pending[i];
    let entries;
    try {
      const folder=relative ? await existing(root,relative.split('/')) : root;
      entries=await fs.readdir(folder,{withFileTypes:true});
    } catch (error) {
      if (!relative) throw error;
      continue;
    }
    entries.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
    for (const entry of entries) {
      if (!safeSegment(entry.name) || entry.isSymbolicLink()) continue;
      const name=relative ? relative+'/'+entry.name : entry.name;
      if (entry.isFile() && html.test(name)) files.push(name);
      else if (entry.isDirectory() && !skipped.has(entry.name.toLowerCase())) pending.push(name);
      if (++count>=16000 || files.length>=400) {truncated=true;break;}
    }
  }
  const defaultFile=files.find(f=>/^index\.html$/i.test(f)) || files.find(f=>/^index\.htm$/i.test(f))
    || files.find(f=>/\/index\.html?$/i.test(f)) || files[0] || '';
  return {files,defaultFile,truncated};
}

// Match the raw request path before URL normalization. Decode individual segments once.
function route(raw) {
  const [pathname]=raw.split(/[?#]/,1);
  if (!pathname.startsWith('/')) throw new Error('invalid route');
  const [,token,...segments]=pathname.split('/');
  if (!token || !segments.length) throw new Error('invalid route');
  if(segments.length===2 && segments[0]==='.agentdeck' && segments[1]==='picker.js') return {token,segments,picker:true};
  if (segments.at(-1)==='') segments[segments.length-1]='index.html';
  const decoded=segments.map(segment=>decodeURIComponent(segment));
  if (decoded.length>128 || !decoded.every(safeSegment)) throw new Error('invalid route');
  return {token,segments:decoded};
}

async function pickerMarkup(handle,size,base,file) {
  // Insert ahead of project scripts while keeping the original bytes, BOM and document mode.
  const probe=Buffer.alloc(Number(size<65536n?size:65536n));
  const {bytesRead}=await handle.read(probe,0,probe.length,0);
  const bytes=probe.subarray(0,bytesRead);
  const source=bytes.toString('latin1');
  let start=source.startsWith('\xef\xbb\xbf')?3:0;
  const trivia=/^(?:[\t\n\r\f ]+|<!--[\s\S]*?-->|<\?xml[\s\S]*?\?>)*/i;
  const leading=()=>{start+=source.slice(start).match(trivia)[0].length;};
  leading();
  for(const open of [/^<!doctype(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>/i,/^<html(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>/i,/^<head(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>/i]) {
    const match=source.slice(start).match(open);
    if(match) {start+=match[0].length;leading();}
  }
  const tag=Buffer.from('<script src="'+base+'.agentdeck/picker.js" data-agentdeck-page="'+encodeURIComponent(file)+'"></script>');
  // A long leading comment or declaration might hide a later doctype. Leave that preamble in place.
  const tail=size>BigInt(bytesRead) && (start===bytesRead || /^(?:<!--|<\?xml\b|<!doctype\b|<html\b|<head\b)/i.test(source.slice(start)));
  return {head:bytes.subarray(0,start),offset:start,tag,tail};
}

function end(response,status) {
  response.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff'});
  response.end(status===405?'仅支持读取静态文件。':'预览文件不可用。');
}

class ProjectPreview {
  constructor() {
    this.server=null;
    this.starting=null;
    this.origin='';
    this.closed=false;
    this.byProject=new Map();
    this.byToken=new Map();
  }

  async info(project) {
    if (!project) return {files:[],defaultFile:'',truncated:false};
    return list(await directory(project));
  }

  async listen() {
    if (this.closed) throw new Error('预览已关闭。');
    if (!this.starting) {
      const server=http.createServer((req,res)=>{this.serve(req,res).catch(()=>{
        if (!res.headersSent && !res.destroyed) end(res,404);
        else if (!res.destroyed) res.destroy();
      });});
      this.server=server;
      server.requestTimeout=20000;
      server.headersTimeout=10000;
      this.starting=new Promise((resolve,reject)=>{
        const fail=error=>{this.starting=null;reject(error);};
        server.once('error',fail);
        server.listen(0,'127.0.0.1',()=>{
          server.off('error',fail);
          this.origin='http://127.0.0.1:'+server.address().port;
          server.unref();
          resolve();
        });
      });
    }
    await this.starting;
    if (this.closed) throw new Error('预览已关闭。');
  }

  async open(project,file='') {
    const root=await directory(project);
    if (!file) file=(await list(root)).defaultFile;
    if (!file) throw new Error('项目中没有可预览的 HTML 文件。');
    if (!html.test(file)) throw new Error('请选择 HTML 网页。');
    const segments=parts(file);
    const real=await existing(root,segments);
    if (!html.test(real) || !(await fs.stat(real)).isFile()) throw new Error('所选网页不可用。');
    await this.listen();
    let token=this.byProject.get(root);
    if (!token) {
      token=crypto.randomBytes(32).toString('base64url');
      this.byProject.set(root,token);
      this.byToken.set(token,root);
    }
    return {file,url:this.origin+'/'+token+'/'+segments.map(encodeURIComponent).join('/')};
  }

  allowsFrameUrl(value) {
    if (!this.origin || this.closed) return false;
    try {
      const url=new URL(value);
      if (url.origin!==this.origin || url.username || url.password) return false;
      const {token,segments}=route(url.pathname);
      return this.byToken.has(token) && html.test(segments.at(-1));
    } catch {return false;}
  }

  async serve(req,res) {
    if (this.closed || req.headers.host!==this.origin.slice(7)) return end(res,404);
    if (req.method!=='GET' && req.method!=='HEAD') return end(res,405);
    const {token,segments,picker}=route(req.url);
    const root=this.byToken.get(token);
    if(picker && root) {
      res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Content-Length':Buffer.byteLength(pickerSource),
        'X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Access-Control-Allow-Origin':'*'});
      return res.end(req.method==='HEAD'?undefined:pickerSource);
    }
    const type=formats[path.extname(segments.at(-1)).toLowerCase()];
    if (!root || !type) return end(res,404);
    const real=await existing(root,segments);
    if (formats[path.extname(real).toLowerCase()]!==type) return end(res,404);
    const handle=await fs.open(real,'r');
    try {
      // Check the open file's identity again in case a directory or junction changed while opening it.
      const verified=await existing(root,segments);
      const [actual,expected]=await Promise.all([handle.stat({bigint:true}),fs.stat(verified,{bigint:true})]);
      if (path.relative(verified,real) || !actual.isFile() || actual.dev!==expected.dev || actual.ino!==expected.ino) return end(res,404);
      const base=this.origin+'/'+token+'/';
      const policy=[
        "default-src 'none'","sandbox allow-scripts allow-forms","script-src 'unsafe-inline' "+base,
        "style-src 'unsafe-inline' "+base,'img-src '+base+' data: blob:','font-src '+base+' data:',
        'media-src '+base+' blob:','connect-src '+base,'base-uri '+base,"form-action 'none'",
        "object-src 'none'","frame-src 'none'","worker-src 'none'",
      ].join('; ');
      const insert=html.test(segments.at(-1))?await pickerMarkup(handle,actual.size,base,segments.join('/')):null;
      res.writeHead(200,{'Content-Type':type,'Content-Length':(actual.size+BigInt(insert?.tag.length || 0)).toString(),
        'Content-Security-Policy':policy,'Referrer-Policy':'no-referrer','Cache-Control':'no-store',
        'Access-Control-Allow-Origin':'*','X-Content-Type-Options':'nosniff',
        'Permissions-Policy':'camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), clipboard-write=()'});
      if (req.method==='HEAD') return res.end();
      if(insert?.tail) {
        await pipeline(handle.createReadStream({autoClose:false,start:0}),res,{end:false});
        return res.end(insert.tag);
      }
      if(insert) {res.write(insert.head);res.write(insert.tag);}
      await pipeline(handle.createReadStream({autoClose:false,start:insert?.offset || 0}),res);
    } finally {await handle.close();}
  }

  async revoke(project) {
    if (typeof project !== 'string' || !project.trim()) return false;
    const candidates=new Set([path.resolve(project)]);
    try {candidates.add(await fs.realpath(project));} catch {}
    const key=value=>process.platform==='win32'?value.toLowerCase():value;
    const keys=new Set([...candidates].map(key));
    let revoked=false;
    for (const [root,token] of [...this.byProject.entries()]) {
      if (keys.has(key(root))) {
        this.byProject.delete(root);
        this.byToken.delete(token);
        revoked=true;
      }
    }
    return revoked;
  }

  async close() {
    this.closed=true;
    this.byProject.clear();
    this.byToken.clear();
    if (this.starting) await this.starting.catch(()=>{});
    if (this.server?.listening) {
      const done=new Promise(resolve=>this.server.close(resolve));
      this.server.closeAllConnections();
      await done;
    }
  }
}

module.exports={ProjectPreview};
