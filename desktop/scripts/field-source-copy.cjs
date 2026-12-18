'use strict';

// File-by-file transfer for an operator-assisted test. No compiled code,
// dependencies, databases, project content, archives or setup commands.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const names=['package.json','desktop/scripts/verify-relay-field.cjs',
  'desktop/scripts/verify-relay-field-lab.cjs','desktop/scripts/verify-relay-field-proof.cjs',
  'desktop/scripts/verify-relay-field-target.cjs'];

function sources() {
  const root=fs.realpathSync.native(path.resolve(__dirname,'../..'));
  const folders=['desktop','desktop/core','desktop/scripts'];
  for(const dir of folders) {
    const current=path.join(root,dir);
    assert.ok(fs.lstatSync(current).isDirectory() && fs.realpathSync.native(current)===current);
  }
  const entries=fs.readdirSync(path.join(root,'desktop/core')).filter(name=>name.endsWith('.cjs')).sort();
  assert.ok(entries.length>0 && entries.length<300 && entries.every(name=>/^[a-z][a-z0-9-]*\.cjs$/.test(name)));
  const files=[...names,...entries.map(name=>'desktop/core/'+name)].map(name=>{
    const file=path.join(root,name),stat=fs.lstatSync(file);
    assert.ok(stat.isFile() && stat.nlink===1 && stat.size<512*1024 && fs.realpathSync.native(file)===file);
    const bytes=fs.readFileSync(file);
    assert.ok(Buffer.from(bytes.toString('utf8')).equals(bytes) && !bytes.includes(0));
    return {name,bytes,sha:digest(bytes)};
  });
  const manifest=Buffer.from(JSON.stringify(files.map(({name,sha})=>[name,sha])));
  return {files,manifest,sha:digest(manifest),total:files.reduce((n,f)=>n+f.bytes.length,0)};
}

// The receiving operator can read this exact command before using it. The
// download step writes only new plain files, never imports or executes them.
function instructions(url,sha,folder) {
  assert.match(url,/^http:\/\/(?:100\.\d+\.\d+\.\d+|127\.0\.0\.1):\d+\/[a-f0-9]+$/);
  assert.match(folder,/^ad-check-[0-9a-f]{12}$/);
  assert.match(sha,/^[0-9a-f]{64}$/);
  const copy=[
    "const fs=require('node:fs'),p=require('node:path'),a=require('node:assert/strict');",
    "const hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');",
    "const get=async i=>{const r=await fetch('"+url+"/'+i,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(20000)});a.equal(r.status,200);return Buffer.from(await r.arrayBuffer())};",
    "(async()=>{const b=await get('files');a.equal(hash(b),'"+sha+"');",
    "const d=p.join(fs.realpathSync.native(require('node:os').tmpdir()),'"+folder+"');",
    "a.ok(/^[a-z]:/i.test(d));for(const s of ['','desktop','desktop/core','desktop/scripts'])fs.mkdirSync(p.join(d,s));",
    "const rows=JSON.parse(b);let i=0;for(const [n,h] of rows){a.ok(/^(?:package[.]json|desktop[\\/]core[\\/][a-z0-9-]+[.]cjs|desktop[\\/]scripts[\\/]verify-relay-field(?:-lab|-proof|-target)?[.]cjs)$/.test(n));",
    "const f=p.join(d,n);a.equal(fs.realpathSync.native(p.dirname(f)),p.dirname(f));const data=await get(i++);a.equal(hash(data),h);",
    "fs.writeFileSync(f,data,{flag:'wx'});a.equal(hash(fs.readFileSync(f)),h);if(i%20===0)console.log(i,rows.length)}console.log('OK',rows.length,d)})().catch(e=>{console.error(e.message);process.exitCode=1})",
  ].join('');
  return {copy:'node -e "'+copy+'"',start:"node (Join-Path $env:TEMP '"+folder+"\\desktop\\scripts\\verify-relay-field.cjs') target"};
}

module.exports={sources,instructions};
