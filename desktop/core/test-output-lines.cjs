'use strict';

const { StringDecoder } = require('node:string_decoder');

const MAX_SUMMARY_LINE_LENGTH = 4096;

function createLineParser(onLine, maxLineLength = MAX_SUMMARY_LINE_LENGTH) {
  const decoder = new StringDecoder('utf8');
  let remainder = '';
  let skipping = false;
  return {
    push(chunk) {
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      let pos = 0;
      while (pos < text.length) {
        const nl = text.indexOf('\n', pos);
        if (skipping) {
          if (nl === -1) return;
          skipping = false;
          pos = nl + 1;
          continue;
        }
        if (nl === -1) {
          const remainingLen = text.length - pos;
          if (remainder.length + remainingLen > maxLineLength) {
            remainder = '';
            skipping = true;
            return;
          }
          remainder += pos === 0 ? text : text.slice(pos);
          return;
        }
        const segmentLen = nl - pos;
        if (remainder.length + segmentLen > maxLineLength) {
          remainder = '';
          pos = nl + 1;
          continue;
        }
        const segment = text.slice(pos, nl);
        let line = remainder ? remainder + segment : segment;
        remainder = '';
        if (line.endsWith('\r')) line = line.slice(0, -1);
        onLine(line);
        pos = nl + 1;
      }
    },
    flush() {
      const endText = decoder.end();
      if (skipping) {
        remainder = '';
        skipping = false;
        return;
      }
      const tail = remainder + endText;
      remainder = '';
      if (tail && tail.length <= maxLineLength) onLine(tail.replace(/\r$/, ''));
    },
  };
}

module.exports = { createLineParser, MAX_SUMMARY_LINE_LENGTH };
