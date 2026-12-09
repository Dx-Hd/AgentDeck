'use strict';

const path=require('node:path');

function historyProjectKey(value) {
  if(typeof value!=='string' || !value) return '';
  if(process.platform==='win32' || path.win32.isAbsolute(value) && !value.startsWith('/')) {
    const normalized=path.win32.normalize(value);
    return (normalized===path.win32.parse(normalized).root?normalized:normalized.replace(/\\+$/,'')).toLowerCase();
  }
  return path.normalize(value).replace(/(.)\/+$/,'$1');
}

module.exports={historyProjectKey};
