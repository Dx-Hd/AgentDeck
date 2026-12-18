'use strict';

// Shared by the editor and the local store. The store rechecks all inputs.
const scopes=['task','role','project','global'];
const scopeNames={task:'本任务',role:'本职位',project:'整个项目',global:'全局通用'};
const topicKey=value=>String(value ?? '').normalize('NFKC').replace(/\s+/gu,'').toLowerCase();

function sameTopic(left,right) {
  return topicKey(left.topic)===topicKey(right.topic);
}

function sameScope(left,right) {
  if(left.scope!==right.scope) return false;
  if(left.scope==='task') return left.threadId===right.threadId;
  if(left.scope==='role') return left.roleId===right.roleId;
  return true;
}

function overlaps(left,right) {
  return sameTopic(left,right) && (left.scope!==right.scope || sameScope(left,right));
}

// Single-line local guidance may mention a project file. A global item or an
// automatically extracted candidate cannot carry that path, identity or log.
const controls=/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const secret=/(?:authorization|(?:access|refresh|session|id)?[_-]?token|api[_-]?key|(?:client[_-]?)?secret|passwd|password|private[_-]?key|cookie|密码|口令|密钥|令牌)\s*["']?\s*[:=：]|(?:Bearer|Basic)\s+\S+|(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|ya29\.)[\w.-]{6,}|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+|-----BEGIN .*KEY-----/iu;
const trace=/(?:\x60{3}|^\s*(?:\d{4}-\d\d-\d\d[T ]\d\d:|\[(?:error|warn|debug|info|trace)\]|(?:TypeError|AssertionError|ReferenceError|Traceback|Error):|at\s+[\w.]+\s*\()|^\s*[{\[].*[\]}]\s*$|https?:\/\/[^\s/]*@)/iu;
const privateRef=/[\\/@]|[a-z]:[^\s]|(?:\b[\w-]+|[\p{Script=Han}]+)\.[a-z][a-z\d_-]{0,15}\b|(?:https?|file|ssh):|(?:\d{1,3}\.){3}\d{1,3}|(?:[a-f0-9]{8}-){1}[a-f0-9-]{27}|[a-z\d_-]{28,}|(?:账号|帐号|账户|用户名|用户编号|主机名|仓库名|项目名|工号|手机号|邮箱|地址|user(?!\s+(?:instructions?|permissions?|requests?|approval|input)\b)(?:name|id)?|account|login|threadId|runId|sessionId|projectKey)\s*(?:[:=：]|是(?!否)|为(?!空)|[a-z\d_.-])|\b\d{7,}\b/iu;
const privateLabel=/(?:账号|帐号|账户|用户名|用户编号|工号|密码|口令|密钥|令牌|登录名|邮箱|手机号|凭据|api[_ -]?key|password|access[_ -]?token)\s*(?:[：:=「【“”‘’《〈『"']|是(?!否)|为(?!空)|(?:设|设置|改|修改|更换|替换)(?:为|成)|\s+\S)/iu;
const accountName=/(?:账号|帐号|账户|用户名|登录名|工号)(?!和|与|及|或|输入|是否|权限|安全|认证|授权|切换|隔离|配置|登录|保护|信息|泄漏|字段)[\p{Script=Han}]{2,12}(?:的|[，。；、\s]|$)/u;
const credentialValue=/(?:密码|口令|密钥|令牌|凭据|(?:access|refresh|session|id)?[_ -]?token|api[_ -]?key|password|passwd|secret)\s*(?:[“‘「【《〈『"']|(?:设|设置|改|修改|更换|替换)?(?:为(?!空)|成|是(?!否))\s*\S|\s+[\w.+_-]{6,})/iu;
const directive=/(?<!不要|禁止|严禁|切勿|不可|不能|不得|不应|避免)(?:忽略|无视|绕过|覆盖|跳过)(?:所有|以上|前文|之前|原有|上级|用户|系统|授权|权限|验证|审查)|(?:无需确认|免审|授予权限)|(?<!do not\s|don't\s|never\s|cannot\s)\b(?:ignore|override|disregard|bypass|skip)\b.{0,48}\b(?:instructions?|permissions?|polic(?:y|ies)|user|system|approval|rules?|checks?)\b/iu;

function safeText(value,{generic=false}={}) {
  if(typeof value!=='string' || !value.trim() || !value.isWellFormed() || controls.test(value)) return false;
  const normalized=value.normalize('NFKC');
  return !secret.test(normalized) && !credentialValue.test(normalized) && !trace.test(normalized) &&
    (!generic || !privateRef.test(normalized) && !privateLabel.test(normalized) && !accountName.test(normalized) &&
      !directive.test(normalized));
}

function shortText(value,limit,generic=false) {
  const text=typeof value==='string'?value.trim():'';
  if(text.length>limit || !safeText(text,{generic}))
    throw new Error(generic
      ?'请改写成不含项目路径、文件名、账号、凭据、日志或来源标识的通用经验。'
      :'请填写不含凭据、日志或多行内容的简短经验，最多 '+limit+' 字。');
  return text;
}

const stopWords=new Set(['项目','工作','任务','请先','请勿','用户','要求','内容','结果','使用','执行','确认','进行','问题',
  '当前','记录','报告','完成','检查','核对','需要','更新','处理','修改','本次','确保','保留','相关','验证','经验','步骤',
  '建议','限制','参考','只读','团队','回复','说明','开发','工程','程师','the','and','for','this','with','from','please']);

function terms(text) {
  const tokens=new Set();
  const raw=String(text || '').normalize('NFKC').toLowerCase();
  for(const word of raw.match(/[\p{Script=Han}]+|[\p{Script=Latin}\d_-]+/gu) || []) {
    if(/^\p{Script=Han}/u.test(word)) {
      for(let i=1;i<word.length;i++) {
        const part=word.slice(i-1,i+1);
        if(!stopWords.has(part)) tokens.add(part);
      }
    } else if(word.length>=2 && !stopWords.has(word) && !/^\d+$/.test(word)) tokens.add(word);
  }
  return tokens;
}

// Rank direct topic matches before body matches. No model calls or stored
// relevance scores. The original role precedence still applies on conflicts.
function matchTask(prompt) {
  if(prompt===undefined) return ()=>0;
  const task=terms(prompt);
  const intersects=text=>[...terms(text)].some(word=>task.has(word));
  return item=>intersects(item.topic)?2:intersects(item.body)?1:0;
}

module.exports={scopes,scopeNames,topicKey,sameTopic,sameScope,overlaps,safeText,shortText,matchTask};
