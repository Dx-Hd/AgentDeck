import {encode} from 'uqr';

// Encode only the address displayed by the desktop. Pairing still requires
// an independently entered one-time code on the selected peer.
export function pairingAddress(url) {
  if(typeof url!=='string') return null;
  const match=/^http:\/\/100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{4,5})\/$/.exec(url);
  if(!match) return null;
  const [network,a,b,port]=match.slice(1).map(Number);
  if(network<64 || network>127 || a>255 || b>255 || port<1024 || port>65535 ||
      url!=='http://100.'+network+'.'+a+'.'+b+':'+port+'/') return null;
  const {size,data}=encode(url,{border:4,ecc:'M'});
  let path='';
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
    if(!data[y][x]) continue;
    const start=x;
    while(x+1<size && data[y][x+1]) x++;
    path+='M'+start+' '+y+'h'+(x-start+1)+'v1H'+start+'z';
  }
  return {size,path};
}
