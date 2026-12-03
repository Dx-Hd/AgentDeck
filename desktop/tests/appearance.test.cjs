'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {updateAppearance,resolveAppearance}=require('../core/appearance.cjs');

test('old or partially unknown preferences follow Windows while preserving recognized options',()=>{
  assert.deepEqual(resolveAppearance(undefined,true),{
    mode:'system',accent:'graphite',fontSize:'standard',resolvedTheme:'dark',systemTheme:'dark',
  });
  const saved={mode:'sunset',accent:'teal',fontSize:22};
  const light=resolveAppearance(saved,false),dark=resolveAppearance(saved,true);
  assert.equal(light.resolvedTheme,'light');
  assert.equal(dark.resolvedTheme,'dark');
  assert.equal(dark.accent,'teal');
  assert.equal(dark.fontSize,'standard');
  assert.equal(resolveAppearance({...saved,mode:'light'},true).resolvedTheme,'light');
});

test('partial edits compose and an invalid batch cannot drop a valid persisted preference',()=>{
  let prefs=updateAppearance(undefined,{accent:'blue'});
  prefs=updateAppearance(prefs,{mode:'dark'});
  prefs=updateAppearance(prefs,{fontSize:'large'});
  assert.deepEqual(prefs,{mode:'dark',accent:'blue',fontSize:'large'});
  for(const invalid of [{mode:'light',accent:'missing'},{resolvedTheme:'dark'},[],null,{}]) {
    assert.throws(()=>updateAppearance(prefs,invalid),/外观/);
    assert.deepEqual(prefs,{mode:'dark',accent:'blue',fontSize:'large'});
  }
});
