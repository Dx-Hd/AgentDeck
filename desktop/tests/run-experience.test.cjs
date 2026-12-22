'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {RunExperience}=require('../core/run-experience.cjs');

test('only open the assigned local service and follow the active same-origin page',async()=>{
  const base='http://127.0.0.1:41000/',pages=[],external=[],windows=[];
  const services={inspect:async project=>({entries:[],server:{state:'running',url:project==='one'?base:'http://localhost:40000/'}}),close:async()=>{}};
  const trial=new RunExperience({services,frameURLs:()=>pages,openExternal:url=>external.push(url),browser:{preview:url=>windows.push(url)}});
  for(const url of ['http://localhost:9999/',base+'other']) {
    await assert.rejects(trial.perform('one',{action:'browser',url}),/地址已变化/);
  }
  await assert.rejects(trial.perform('two',{action:'embed',url:base}),/地址已变化/);
  assert.equal(trial.allows(base),false);
  await trial.perform('one',{action:'embed',url:base});
  pages.push('http://localhost:43988/',base+'storyboard?project=2');
  assert.equal(trial.allows(pages[1]),true);
  assert.equal(trial.allows('http://127.0.0.1:41001/'),false);
  await trial.perform('one',{action:'browser',url:base});
  await trial.perform('one',{action:'window',url:base});
  assert.deepEqual(external,[pages[1]]);
  assert.deepEqual(windows,external);
  trial.release('one');
  assert.equal(trial.allows(base),false);
  await trial.close();
  await assert.rejects(trial.perform('one',{action:'inspect'}),/退出/);
});

test('an invalid or revoked project cannot start a process',async()=>{
  let starts=0;
  const services={inspect:async()=>({entries:[{id:'python:app'}],server:{state:'stopped'}}),start:()=>{starts++;}};
  const trial=new RunExperience({services});
  await assert.rejects(trial.perform('one',{action:'start',id:'unknown'}),/入口已变化/);
  let checks=0;
  await assert.rejects(trial.perform('one',{action:'start',id:'python:app'},()=>{if(++checks>1) throw Error('已移除');}),/已移除/);
  assert.equal(starts,0);
});
