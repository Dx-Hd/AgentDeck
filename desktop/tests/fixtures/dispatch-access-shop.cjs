'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');

const empty='未找到符合条件的商品，请试试其他关键词。';
const request='@开发工程师 @审查员 请修复商品搜索的空结果提示。不要修改网络错误提示。空结果的目标文字是『'+empty+'』。改完由审查员核对。';

function shopCase(project) {
  const search=path.join(project,'search.js');
  const before=new Map(fs.readdirSync(project).sort().map(name=>[name,fs.readFileSync(path.join(project,name))]));
  const source=before.get('search.js').toString('utf8');
  const oldLine="if (items.length === 0) return { kind: 'empty', message: '暂无记录' };";
  assert.equal(source.split(oldLine).length,2,'示例商城应只有一条默认空结果提示');
  const expected=source.replace(oldLine,oldLine.replace('暂无记录',empty));
  return {
    edit(prompt) {
      assert.ok(prompt.includes('原始需求：\n'+request+'\n\n你负责的部分：\n'),'开发职位必须收到完整原话');
      fs.writeFileSync(search,expected);
      const env={...process.env,ELECTRON_RUN_AS_NODE:'1'};
      delete env.NODE_TEST_CONTEXT;
      const output=execFileSync(process.execPath,['--test','--test-reporter=tap','search.test.cjs'],{
        cwd:project,encoding:'utf8',windowsHide:true,env,
      });
      assert.match(output,/tests 3\b/);
      assert.match(output,/pass 3\b/);
      return output;
    },
    verify() {
      assert.deepEqual(fs.readdirSync(project).sort(),[...before.keys()]);
      for(const [name,bytes] of before) {
        assert.deepEqual(fs.readFileSync(path.join(project,name)),name==='search.js'?Buffer.from(expected):bytes,name);
      }
      const {getSearchView}=require(search);
      assert.deepEqual(getSearchView([]),{kind:'empty',message:empty});
      assert.deepEqual(getSearchView([],true),{kind:'error',message:'网络连接失败，请重试。'});
      assert.deepEqual(getSearchView(['马克杯']),{kind:'results',message:'找到 1 件商品'});
    },
  };
}

module.exports={request,shopCase};
