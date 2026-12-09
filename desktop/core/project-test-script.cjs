'use strict';

const testName=/^(?:test|check|lint|typecheck|type-check|verify|validate)(?::[\p{L}\p{N}_][\p{L}\p{N}_.-]*)*$/u;

function isProjectTestScriptId(id) {
  return id==='node:test' || (typeof id==='string' && id.length<=124 &&
    id.startsWith('npm:') && testName.test(id.slice(4)) && !/\s/u.test(id));
}

module.exports={testName,isProjectTestScriptId};
