import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import browser from '../core/device-browser.cjs';

const root=path.resolve(import.meta.dirname,'../..');

function browserCrypto(p256,sha256) {
  const native=globalThis.crypto;
  if(native.subtle) return native;
  return {
    getRandomValues:bytes=>native.getRandomValues(bytes),
    subtle:{
      generateKey() {
        const privateKey=p256.utils.randomSecretKey();
        return {privateKey,publicKey:p256.getPublicKey(privateKey,false)};
      },
      exportKey(format,key) {
        if(format!=='raw') throw new Error();
        return key;
      },
      digest(algorithm,bytes) {
        if(algorithm!=='SHA-256') throw new Error();
        return sha256(bytes);
      },
      sign(params,key,bytes) {
        if(params.name!=='ECDSA' || params.hash!=='SHA-256') throw new Error();
        return p256.sign(sha256(bytes),key).toCompactRawBytes();
      },
    },
  };
}

export async function buildDeviceClient() {
  const contents=[
    "import {p256} from '@noble/curves/nist.js';",
    "import {sha256} from '@noble/hashes/sha2.js';",
    browserCrypto.toString(),
    'const crypto=browserCrypto(p256,sha256);',
    browser.client,
  ].join('\n');
  const bundle=await build({
    stdin:{contents,resolveDir:root},platform:'browser',format:'iife',target:'es2022',
    bundle:true,minify:true,write:false,legalComments:'none',
  });
  return bundle.outputFiles[0].text;
}

export async function stageDeviceClient(core) {
  const client=await buildDeviceClient();
  await mkdir(core,{recursive:true});
  const licenses=await Promise.all(['curves','hashes'].map(async name=>
    '@noble/'+name+'\n'+await readFile(path.join(root,'node_modules','@noble',name,'LICENSE'),'utf8')));
  await writeFile(path.join(core,'device-network-client.js'),client);
  await writeFile(path.join(core,'device-network-licenses.txt'),licenses.join('\n'));
}
