'use strict';

const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const {lstatSync,unlinkSync}=require('node:fs');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const limit=256*1024;

async function writeManifest(file,value,{maxBytes,relayLock}={}) {
  let body=JSON.stringify(value,null,2)+'\n';
  if(maxBytes && Buffer.byteLength(body)>maxBytes) {
    body=JSON.stringify(value);
    if(Buffer.byteLength(body)>maxBytes) throw new Error('清单超过可导出的文件大小。');
  }
  await writeUtf8File(file,body,{relayLock});
}

function ownsStagingFile(file,created) {
  if(!created) return false;
  const current=lstatSync(file,{bigint:true,throwIfNoEntry:false});
  return current?.isFile() && current.dev===created.dev && current.ino===created.ino &&
    current.birthtimeNs===created.birthtimeNs;
}

async function writeUtf8File(file,body,{exclusive=false,relayLock,assertDestination}={}) {
  if(relayLock) return relayLock.output(file,target=>writeUtf8File(target,body,{exclusive,assertDestination}));
  const staging=path.join(path.dirname(file),'.agentdeck-'+randomUUID()+'.tmp');
  let created;
  const verifyStaging=()=>{
    if(!assertDestination) return;
    assertDestination();
    if(!ownsStagingFile(staging,created)) throw new Error('保存目录中的临时记录已变化，请重新核对。');
  };
  const handle=await fs.open(staging,'wx');
  try {
    try {
      // The parent may have been replaced while the exclusive open was
      // pending. Do not send any bytes until this handle belongs to it.
      if(assertDestination) {
        created=await handle.stat({bigint:true});
        verifyStaging();
      }
      await handle.writeFile(body,'utf8');
      await handle.sync();
    } finally {await handle.close();}
    if(exclusive) {
      // Publish the complete file without replacing an existing directory entry.
      verifyStaging();
      try {await fs.link(staging,file);}
      catch(error) {
        // Windows exFAT can report an unsupported hard link as EISDIR (nodejs/node#65817).
        const windowsUnsupportedLink=process.platform==='win32' && error.code==='EISDIR';
        if(!windowsUnsupportedLink && !['ENOTSUP','EOPNOTSUPP','ENOSYS'].includes(error.code)) throw error;
        verifyStaging();
        await fs.copyFile(staging,file,fs.constants.COPYFILE_EXCL);
      }
      return;
    }
    // Windows can briefly hold the destination open while another reader closes its handle.
    for (let attempt=0;;attempt++) {
      try {await fs.rename(staging,file);break;}
      catch (error) {
        if (process.platform!=='win32' || !['EPERM','EACCES','EBUSY'].includes(error.code) || attempt>=5) throw error;
        await delay(15 * 2**attempt);
      }
    }
  } finally {
    if(!assertDestination) await fs.rm(staging,{force:true});
    // A different directory may now contain an unrelated file with the
    // same name. Only unlink the exact temporary entry we just created.
    else if(ownsStagingFile(staging,created)) unlinkSync(staging);
  }
}

async function readManifest(file) {
  const handle=await fs.open(file,'r');
  try {
    const stat=await handle.stat();
    if(!stat.isFile() || stat.size>limit) throw new Error('请选择 256 KB 以内的 JSON 清单。');
    const buffer=Buffer.alloc(limit+1);
    let length=0;
    while(length<buffer.length) {
      const {bytesRead}=await handle.read(buffer,length,buffer.length-length,null);
      if(!bytesRead) break;
      length+=bytesRead;
    }
    if(length>limit) throw new Error('清单超过 256 KB。');
    try {return JSON.parse(buffer.toString('utf8',0,length).replace(/^\uFEFF/,''));}
    catch {throw new Error('清单需要是有效的 UTF-8 JSON 文件。');}
  } finally {await handle.close();}
}

class ManifestIntake {
  constructor(){this.pending=new Map();}
  async preview(kind,file,inspect) {
    return this.previewValue(kind,await readManifest(file),inspect);
  }
  async previewValue(kind,manifest,inspect) {
    const preview=await inspect(manifest);
    const token=randomUUID();
    for(const [id,item] of this.pending) if(item.expires<=Date.now()) this.pending.delete(id);
    while(this.pending.size>=12) this.pending.delete(this.pending.keys().next().value);
    this.pending.set(token,{kind,manifest,expires:Date.now()+15*60000});
    return {token,preview};
  }
  take(kind,token) {
    const item=this.pending.get(token);
    if(!item || item.kind!==kind || item.expires<=Date.now()) throw new Error('预览已失效，请重新选择清单。');
    this.pending.delete(token);
    return item.manifest;
  }
}

module.exports={ManifestIntake,writeManifest,writeUtf8File};
