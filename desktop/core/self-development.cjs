'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Machine-local opt-in. Never trust a project to extend its own execution budget.
function isSelfDevelopment(root, local = process.env.LOCALAPPDATA) {
  if (!local || !path.isAbsolute(local)) return false;
  const file = path.join(local, 'AgentDeck', 'self-development.json');
  let config;
  try { config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw new Error('无法读取本机自开发设置，请检查 ' + file);
  }
  if (!Array.isArray(config?.projects)) throw new Error('本机自开发项目列表无效。');
  const key = value => path.resolve(value).toLowerCase();
  return config.projects.some(value => typeof value === 'string' && path.isAbsolute(value) && key(value) === key(root));
}

function rightDisplay(screen) {
  const primary = screen.getPrimaryDisplay();
  const right = primary.bounds.x + primary.bounds.width;
  const matches = screen.getAllDisplays().filter(d => d.id !== primary.id && d.bounds.x >= right);
  if (matches.length !== 1 || !Number.isSafeInteger(matches[0].id)) {
    throw new Error('无法确定唯一的右侧副屏，已停止窗口测试。请检查显示器布局。');
  }
  return String(matches[0].id);
}

function selfDevelopmentTest(root, id, screen) {
  if (!screen || !['npm:test', 'npm:test:review', 'npm:test:windows-ui'].includes(id) || !isSelfDevelopment(root)) return null;
  const env = { NODE_COMPILE_CACHE: path.join(process.env.LOCALAPPDATA, 'AgentDeck', 'test-cache') };
  if (id !== 'npm:test') Object.assign(env, {
    AGENTDECK_UI_TEST_DISPLAY_ID: rightDisplay(screen),
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1', AGENTDECK_UI_TEST_NATIVE_FOCUS: '0',
    AGENTDECK_UI_TEST_PRIMARY: '0', AGENTDECK_REVIEW_SERIAL_PHASES: '1',
  });
  return { env, timeoutMs: 20 * 60 * 1000 };
}

module.exports = { isSelfDevelopment, rightDisplay, selfDevelopmentTest };
