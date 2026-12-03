'use strict';

const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const path = require('node:path');
const execute = promisify(execFile);

async function gitEnvironment(folder) {
  if (!folder) return {kind:'unavailable'};
  const env = {...process.env, LC_ALL:'C', GIT_TERMINAL_PROMPT:'0'};
  // Opening AgentDeck from a Git hook must not redirect queries away from the selected project.
  for (const name of ['GIT_DIR','GIT_COMMON_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_CEILING_DIRECTORIES']) delete env[name];
  const git = async args => {
    const {stdout} = await execute('git', ['--no-optional-locks','-C',folder,...args], {
      cwd:__dirname, env, windowsHide:true, timeout:4000, maxBuffer:64 * 1024, encoding:'utf8',
    });
    return stdout.trimEnd();
  };
  try {
    const info = await git(['rev-parse','--is-bare-repository','--absolute-git-dir','--path-format=absolute','--git-common-dir']);
    const [bare,gitDir,commonDir] = info.split(/\r?\n/);
    if (!gitDir || !commonDir) return {kind:'unavailable'};
    if (bare === 'true') return {kind:'bare',root:path.normalize(gitDir)};
    const [root,branch,head] = await Promise.all([
      git(['rev-parse','--show-toplevel']),
      git(['symbolic-ref','--quiet','--short','HEAD']).catch(error => {if (error.code === 1) return ''; throw error;}),
      git(['rev-parse','--verify','--quiet','--short=12','HEAD']).catch(error => {if (error.code === 1) return ''; throw error;}),
    ]);
    return {kind:path.relative(gitDir,commonDir) ? 'linked' : 'main',root:path.normalize(root),branch,head,detached:!branch && Boolean(head)};
  } catch (error) {
    return {kind:/not a git repository/i.test(error.stderr || '') ? 'none' : 'unavailable'};
  }
}

module.exports = {gitEnvironment};
