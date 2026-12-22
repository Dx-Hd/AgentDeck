'use strict';

const testName=/^(?:test|check|lint|typecheck|type-check|verify|validate)(?::[\p{L}\p{N}_][\p{L}\p{N}_.-]*)*$/u;
const isLocalProjectTestId=id=>id==='python:unittest' || id==='go:test';

function isProjectTestScriptId(id) {
  return id==='node:test' || id==='python:verify' || isLocalProjectTestId(id) || (typeof id==='string' && id.length<=124 &&
    id.startsWith('npm:') && testName.test(id.slice(4)) && !/\s/u.test(id));
}

// A successful process alone cannot establish that the selected test cases
// actually ran. Recheck stored counts as well as the reporter's complete flag.
function completeCases(record) {
  if(record?.scriptId==='python:verify') return false;
  const local=isLocalProjectTestId(record?.scriptId);
  const proof=local?record?.localTest:record?.nodeTest;
  if(record?.caseProof!=null && record.caseProof!==1 || proof?.complete!==true ||
      typeof proof.manifest!=='string' || !/^[a-f0-9]{64}$/.test(proof.manifest) ||
      !Number.isSafeInteger(proof.passed) || proof.passed<1 || proof.skipped!==0) return false;
  return !local || Number.isSafeInteger(proof.files) && proof.files>0 &&
    proof.executed===proof.passed && proof.failures===0;
}

module.exports={testName,isProjectTestScriptId,isLocalProjectTestId,completeCases};
