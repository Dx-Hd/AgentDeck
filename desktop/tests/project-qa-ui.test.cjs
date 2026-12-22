'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');

test('team capabilities follow the selected tool and never assume an available browser',async()=>{
  const {roleCapability}=await import('../ui/project-qa.mjs');
  const codex={id:'codex',available:true,access:['read','write']};
  assert.match(roleCapability('write',codex),/可修改文件.*受限终端.*浏览器需实测/);
  assert.match(roleCapability('read',codex),/只读/);
  assert.match(roleCapability('write',{...codex,access:['read']}),/不支持/);
  assert.match(roleCapability('write',{...codex,available:false}),/未连接/);
  assert.match(roleCapability('write',{id:'codex'}),/待确认/);
  for(const id of ['antigravity','claude-code']) {
    assert.match(roleCapability('write',{id,available:true}),/可修改文件.*无终端和浏览器/);
  }
  assert.match(roleCapability('read',{id:'third-party',available:true}),/待确认/);
});

test('only a current project command can be selected from a recommendation',async()=>{
  const {reviewRecommendation}=await import('../ui/project-qa.mjs');
  const script={id:'python:verify',command:'python -E -s -B -X utf8 verify.py'};
  const recommendation={stack:['Python','Web'],scriptId:script.id,browser:true,reason:'仅验证后端',script:{command:'other'}};
  const catalog={tests:[script],recommendation};
  assert.equal(reviewRecommendation(catalog).script,script);
  assert.equal(reviewRecommendation({...catalog,tests:[]}).script,undefined);
  assert.equal(reviewRecommendation({...catalog,recommendation:{...recommendation,projectHint:'child'}}).script,undefined);
  assert.equal(reviewRecommendation({...catalog,error:'目录发生变化'}),null);
  assert.equal(reviewRecommendation(null),null);
});
