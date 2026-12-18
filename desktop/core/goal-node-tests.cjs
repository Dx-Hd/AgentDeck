'use strict';

const {randomUUID}=require('node:crypto');

// Node's default summary includes a passing file-level placeholder if a file
// never registers a test. Count real test events and bind their names/locations,
// independent of any console output or the local reporter language.
async function* observe(stream) {
  const {createHash}=await import('node:crypto');
  const {relative,basename}=await import('node:path');
  const prefix='__AD_TEST_MARKER__';
  const ids=[];
  let invalid=false,summary,skipped=0;
  const normalize=text=>String(text).replaceAll('\\','/');
  for await(const event of stream) {
    const data=event.data;
    if(event.type==='test:summary') {
      if(summary) invalid=true;
      summary=data;
    }
    if(event.type!=='test:pass' || data.details?.type!=='test') continue;
    if(data.skip || data.todo) {skipped++;continue;}
    const name=normalize(data.name);
    const location=data.file && normalize(relative(process.cwd(),data.file));
    if(!location || location.startsWith('../') || !data.line || !data.column) {invalid=true;continue;}
    if(data.line===1 && data.column===1 && [location,'./'+location,basename(location),normalize(data.file)].includes(name)) continue;
    if(ids.length>=100000) {invalid=true;continue;}
    ids.push(createHash('sha256').update(JSON.stringify([location,data.line,data.column,name])).digest('hex'));
  }
  const manifest=createHash('sha256').update(ids.sort().join(',')).digest('hex');
  // A TODO which executes and fails can emit test:fail with a successful
  // process summary. Include both kinds of incomplete case in the receipt.
  skipped=Math.max(skipped,(summary?.counts.skipped || 0)+(summary?.counts.todo || 0));
  const complete=!!summary?.success && !invalid && ids.length>0 && !summary.counts.failed &&
    !summary.counts.cancelled && !skipped && ids.length<=summary.counts.passed;
  yield '\n'+prefix+JSON.stringify({complete,passed:ids.length,skipped,manifest})+'\n';
}

function nodeTestObserver() {
  const marker='AgentDeck.test.'+randomUUID()+' ';
  const source='export default '+observe.toString().replace('__AD_TEST_MARKER__',marker);
  const reporter='data:text/javascript;base64,'+Buffer.from(source).toString('base64');
  const flags=['--test-reporter=spec','--test-reporter-destination=stdout','--test-reporter='+reporter,'--test-reporter-destination=stderr'];
  let pending='',invalid=false,receipt;
  function line(value) {
    if(!value.startsWith(marker)) return;
    if(receipt) {invalid=true;return;}
    try {
      const result=JSON.parse(value.slice(marker.length));
      if(!result || !['passed','skipped'].every(id=>Number.isSafeInteger(result[id]) && result[id]>=0) ||
        !/^[a-f0-9]{64}$/.test(result.manifest) || typeof result.complete!=='boolean') invalid=true;
      else receipt=result;
    } catch {invalid=true;}
  }
  return {flags,
    push(value) {
      if(invalid) return;
      pending+=value;
      const lines=pending.split(/\r?\n/);
      pending=lines.pop();
      for(const value of lines) line(value);
      if(pending.length>1024*1024) {invalid=true;pending='';}
    },
    finish(result) {
      line(pending);
      result.nodeTest=invalid || !receipt?{complete:false}:receipt;
      result.log=result.log.split('\n').filter(value=>!value.startsWith(marker)).join('\n');
      return result;
    },
  };
}

module.exports={nodeTestObserver};
