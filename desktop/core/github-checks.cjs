'use strict';

const { stripVTControlCharacters } = require('node:util');

const repositoryPattern = /^github\.com\/[\w-]+\/[\w.-]+$/i;
const jobUrlPattern = /^https:\/\/(github\.com\/[\w-]+\/(?!\.{1,2}\/)[\w.-]+)\/actions\/runs\/(\d+)\/job\/(\d+)$/;

function firstText(...values) {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const text = value.trim();
    if (text) return text;
  }
  return '';
}

function normalizeCheck(item, repository) {
  const check = {
    name: firstText(item?.name, item?.context),
    state: firstText(item?.conclusion, item?.state, item?.status),
  };
  const url = item?.detailsUrl;
  if (typeof url !== 'string' || typeof repository !== 'string' || !repositoryPattern.test(repository)) return check;

  const match = jobUrlPattern.exec(url);
  if (!match || match[1].toLowerCase() !== repository.toLowerCase()) return check;
  const [, , runId, jobId] = match;
  return { ...check, url, runId, jobId };
}

const maxExcerptLength = 6000;
const maxLineLength = 1200;
const hidden = '[已隐藏]';
const logPrefix = /^(?:[^\t]+\t[^\t]+\t)?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z[ \t]?/;
const credentialField = /(?:[\w-]+[_-])?(?:(?:(?:access|refresh|id|session)[_-]?)?token|(?:client[_-]?)?secret|password|passwd|(?:api|access|private|secret)[_-]?key(?:[_-]?id)?|_?auth(?:token)?|authorization)/.source;
const credentialValue = /(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^\s"'&,;<>{}]+)/.source;
const credentialLine = new RegExp(
  String.raw`(^[ \t]*(?:[<>][ \t]+)?(?:${credentialField}|cookie|set-cookie)[ \t]*:[ \t]*)[^\n]+`, 'gim',
);
const credentialAssignment = new RegExp(
  String.raw`((?:^|[^\w-])${credentialField}[ \t]*=[ \t]*|(?:["']${credentialField}["']|[{,][ \t]*${credentialField})[ \t]*:[ \t]*)${credentialValue}`,
  'gim',
);
const knownCredential = /\b(?:(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{6,}|(?:sk[-_]|xox[baprs]-|ya29\.)[A-Za-z0-9._-]{8,}|npm_[A-Za-z0-9]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}\b|eyJ[\w-]+\.[\w-]+\.[\w-]+)/g;

function redactCredentials(text) {
  return text
    .replace(/-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g, hidden)
    .replace(/^([ \t]*::add-mask::).*/gim, '$1' + hidden)
    .replace(credentialLine, '$1' + hidden)
    .replace(/\b(?:Bearer|Basic)[ \t]+[\w.~/+=-]{8,}/gi, hidden)
    .replace(/(\b[a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/?#"'<>]+@/gi, '$1' + hidden + '@')
    .replace(/([?&](?:code|token|key|sig(?:nature)?|x-amz-(?:credential|security-token|signature))=)[^&#\s"'<>]+/gi, '$1' + hidden)
    .replace(credentialAssignment, '$1' + hidden)
    .replace(knownCredential, hidden);
}

const assertionLine = /\b(?:AssertionError|ERR_ASSERTION)\b|\bexpect\([^)]{1,120}\)\s*\.|^\s*E\s+assert\b|^\s*(?:[-+]\s+)?(?:expected|actual|received)(?:\s+\([^)]{1,80}\))?\s*[:=]|\bexpected\b.{0,120}\b(?:but got|received)\b/i;
const failureLine = /^\s*(?:(?:error|fatal|exception|panic)\b[: ]|fail(?:ed)?(?:\s|:)|not ok\b|npm\s+(?:ERR!|error\b)|ERR_[A-Z_]+\b|gh:|[✗✖×]\s)|\b[A-Za-z]*(?:Error|Exception)(?:\s+\[[\w-]+\])?:|:\s*(?:fatal\s+)?error(?:\s+[A-Z]{1,6}\d+)?:/i;
const exitSummary = /^\s*(?:error:\s*)?(?:process completed with exit code|command failed with exit code)\s+\d+\.?\s*$/i;

function shortenLog(lines) {
  const assertions = [];
  const failures = [];
  const summaries = [];
  for (const [index, line] of lines.entries()) {
    if (exitSummary.test(line)) summaries.push(index);
    else if (assertionLine.test(line)) assertions.push(index);
    else if (failureLine.test(line)) failures.push(index);
  }

  const selected = new Map();
  let remaining = maxExcerptLength - 1;
  function keep(index) {
    if (index < 0 || index >= lines.length || selected.has(index) || remaining <= 3) return;
    const line = lines[index];
    const excerpt = line.length <= maxLineLength ? line : line.slice(0, maxLineLength - 1).toWellFormed() + '…';
    // Each entry can need a separator and an omission marker.
    if (excerpt.length + 3 > remaining) return;
    selected.set(index, excerpt);
    remaining -= excerpt.length + 3;
  }

  if (assertions.length || failures.length) {
    for (const indexes of [assertions, failures]) {
      for (const index of indexes) keep(index);
      for (const index of indexes) {
        if (!selected.has(index)) continue;
        for (let nearby = index - 2; nearby <= index + 4; nearby++) keep(nearby);
      }
    }
    for (const index of summaries) keep(index);
  } else {
    for (let index = summaries.at(-1) ?? lines.length - 1; index >= 0 && remaining > 3; index--) keep(index);
  }

  const result = [];
  let previous = -1;
  for (const index of [...selected.keys()].sort((left, right) => left - right)) {
    if (index > previous + 1) result.push('…');
    result.push(selected.get(index));
    previous = index;
  }
  if (previous < lines.length - 1) result.push('…');
  return result.join('\n');
}

function failedLogExcerpt(raw) {
  const input = Buffer.isBuffer(raw) ? raw.toString('utf8') : raw;
  if (typeof input !== 'string') return '';

  // Remove OSC payloads such as terminal titles before stripping other escapes.
  const withoutOsc = input.replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c\x9d\r\n]*(?:\x07|\x1b\\|\x9c|(?=[\r\n]|$))/g, '');
  const messages = stripVTControlCharacters(withoutOsc)
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .split('\n')
    .map(line => line.replace(logPrefix, ''))
    .join('\n');

  const lines = redactCredentials(messages)
    .split('\n')
    .filter(line => !/^\s*(?:##\[(?:group|endgroup|debug)\]|::(?:group|endgroup|debug)::)/i.test(line))
    .map(line => line
      .replace(/^(\s*)##\[(error|warning|notice)\][ \t]*/i, '$1$2: ')
      .replace(/^(\s*)::(error|warning|notice)(?: (.*?))?::[ \t]*/i, (_, indent, level, location) =>
        indent + level + ': ' + (location ? location + ': ' : ''))
      .replace(/\t/g, '  ')
      .trimEnd())
    .filter(Boolean);

  const text = lines.join('\n').trimStart();
  return text.length <= maxExcerptLength ? text : shortenLog(lines);
}

module.exports = { normalizeCheck, failedLogExcerpt };
