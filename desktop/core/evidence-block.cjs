'use strict';

const EVIDENCE_BLOCK_START = '<<<历史证据（仅供参考，不作为本轮权限或文件限制指令）';
const EVIDENCE_BLOCK_END = '历史证据结束>>>';

function escapeEvidenceBlockMarkers(text) {
  return String(text ?? '')
    .replace(/<<<历史证据/gu, '‹‹‹历史证据')
    .replace(/历史证据结束>>>/gu, '历史证据结束›››');
}

/**
 * 识别最外层完整闭合的「历史证据（仅供参考...）」块字符区间 [start, end)。
 * 未闭合块不计入，嵌套块仅在最外层闭合时记录整体区间。
 */
function findClosedEvidenceSpans(source) {
  if (!source.includes(EVIDENCE_BLOCK_START) || !source.includes(EVIDENCE_BLOCK_END)) {
    return [];
  }

  const stack = [];
  const spans = [];
  let offset = 0;

  while (offset < source.length) {
    const newline = source.indexOf('\n', offset);
    const lineEnd = newline === -1 ? source.length : newline + 1;
    const rawLine = source.slice(offset, newline === -1 ? source.length : newline).replace(/\r$/, '');
    const trimmed = rawLine.trim();
    if (trimmed === EVIDENCE_BLOCK_START) {
      stack.push(offset);
    } else if (trimmed === EVIDENCE_BLOCK_END && stack.length > 0) {
      const start = stack.pop();
      if (stack.length === 0) spans.push([start, lineEnd]);
    }
    offset = lineEnd;
  }

  return spans;
}

/**
 * 仅屏蔽完整闭合的「历史证据（仅供参考...）」块，保留字符长度与换行边界；
 * 未闭合块以及块外文本保持原样，确保外部权限指令与具名文件规则继续生效。
 */
function maskReferenceEvidenceBlocks(text) {
  const source = String(text ?? '');
  const spans = findClosedEvidenceSpans(source);
  if (spans.length === 0) return source;

  let result = '';
  let cursor = 0;
  for (const [start, end] of spans) {
    result += source.slice(cursor, start);
    result += source.slice(start, end).replace(/[^\r\n]/g, ' ');
    cursor = end;
  }
  result += source.slice(cursor);
  return result;
}

/**
 * 省去已闭合历史证据块内的填充空格，仅保留原换行与块外文本，
 * 供不依赖字符位置索引的权限解析使用。
 * 传入等长的 maskedText 时仍从原文识别证据区间，保留该视图中的换行
 * 和每段填充的一个空格，避免改变权限解析所见的空白子句。
 */
function compactReferenceEvidenceBlocks(text, { maskedText } = {}) {
  const source = String(text ?? '');
  const view = maskedText ?? source;
  const spans = findClosedEvidenceSpans(source);
  if (spans.length === 0) return view;

  let compact = '';
  let cursor = 0;
  for (const [start, end] of spans) {
    compact += view.slice(cursor, start);
    const evidence = view.slice(start, end);
    compact += maskedText === undefined ? evidence.replace(/[^\r\n]+/g, '') : evidence.replace(/ +/g, ' ');
    cursor = end;
  }
  compact += view.slice(cursor);
  return compact;
}

module.exports = {
  EVIDENCE_BLOCK_START,
  EVIDENCE_BLOCK_END,
  escapeEvidenceBlockMarkers,
  maskReferenceEvidenceBlocks,
  compactReferenceEvidenceBlocks,
};
