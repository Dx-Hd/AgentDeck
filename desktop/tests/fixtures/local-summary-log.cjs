'use strict';

// Synthetic CLI output for the isolated parser/dispatch test. Never a real acceptance record.
const suites=require('../../core/windows-ui-suites.cjs');
function passingLog(){
  const hash='a'.repeat(64);
  return [
    '[Review] 阶段 2/2：运行 npm run test:windows-ui',
    '> node desktop/scripts/test-windows-ui.mjs',
    '[Windows UI] 检查汇总（'+suites.length+' 套）',
    ...suites.map(([name])=>name+' · 通过 · 退出码 0 · 15ms'),
    '[Windows UI] 测试前源文件 SHA-256 '+hash,
    '[Windows UI] 测试后源文件 SHA-256 '+hash,
    '[Windows UI] 总退出码 0',
    '[Review] 阶段 2/2（npm run test:windows-ui）通过（退出码 0）。',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 10 · 通过 9 · 失败 0 · 跳过 1',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 '+suites.length+' 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
}
module.exports={passingLog};
