'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const readQR=require('jsqr');

test('扫码只带本机 Tailscale 访问地址，地址以外的内容一律不能生成',async()=>{
  const {pairingAddress}=await import('../ui/device-pairing.mjs');
  for(const value of [undefined,null,{},1,'','http://127.0.0.1:62113/','https://example.com/',
    'http://100.63.0.2:51000/','http://100.128.0.1:51000/','http://100.64.1.111:65536/',
    'http://100.64.0.1:80/','http://100.064.1.01:5000/','http://100.64.300.1:5000/',
    'http://user@100.64.0.1:55111/',...['?code=1234','#1234','pair','a/b','\n'].map(x=>'http://100.64.1.2:51001/'+x)])
    assert.equal(pairingAddress(value),null);
  for(const url of ['http://100.64.0.1:1024/','http://100.89.45.7:51515/','http://100.127.255.255:65535/']) {
    const {size,path}=pairingAddress(url);
    const scale=4,n=size*scale,rgba=new Uint8ClampedArray(n*n*4).fill(255);
    const pieces=[...path.matchAll(/M(\d+) (\d+)h(\d+)v1H\1z/g)];
    assert.equal(pieces.map(p=>p[0]).join(''),path);
    for(const [,left,top,width] of pieces) {
      const x=Number(left),y=Number(top),end=x+Number(width);
      assert.ok(x>=4 && y>=4 && end<=size-4 && y<size-4);
      for(let row=y*scale;row<(y+1)*scale;row++) for(let col=x*scale;col<end*scale;col++) {
        const i=(row*n+col)*4;
        rgba[i]=rgba[i+1]=rgba[i+2]=0;
      }
    }
    assert.equal(readQR(rgba,n,n)?.data,url);
  }
});
