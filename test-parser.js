const fs = require('fs');
const assert = require('assert');

function extract(file, name) {
  const src = fs.readFileSync(`${__dirname}/${file}`, 'utf8');
  const start = src.search(new RegExp(`^(function ${name}\\(|const ${name} =)`, 'm'));
  assert(start !== -1, `${name} found in ${file}`);
  let depth = 0;
  let opened = false;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if ('([{'.includes(c)) (depth++, (opened = true));
    else if (')]}'.includes(c)) depth--;
    else if (c === '\n' && depth === 0 && opened) return src.slice(start, i);
  }
  throw new Error(`unterminated ${name} in ${file}`);
}

const names = ['DURATION_UNITS', 'parseDuration'];
const popupSrc = names.map((n) => extract('popup.js', n)).join('\n');
const optionsSrc = names.map((n) => extract('options.js', n)).join('\n');
assert.strictEqual(optionsSrc, popupSrc, 'parser is identical in popup.js and options.js');
console.log('ok   parser source identical in popup.js and options.js');

const parseDuration = new Function(`${popupSrc}\nreturn parseDuration;`)();

const accepts = { '5s': 5, '5sec': 5, '10m': 600, '10min': 600, '1h': 3600, '1hr': 3600, '30': 30, '  10M  ': 600, '1HR': 3600 };
const rejects = ['abc', '-5s', '0', '5d', '', '1.5m', '0m', '   ', 's', '5 m', '10mins', 'constructor'];

let failures = 0;
function check(label, actual, expected) {
  const pass = actual === expected;
  if (!pass) failures++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label} -> ${actual}${pass ? '' : ` (expected ${expected})`}`);
}
for (const [input, seconds] of Object.entries(accepts)) check(JSON.stringify(input), parseDuration(input), seconds);
for (const input of rejects) check(`${JSON.stringify(input)} rejected`, parseDuration(input), null);

console.log(failures ? `\n${failures} failing` : `\nall ${Object.keys(accepts).length + rejects.length} parser cases pass`);
process.exit(failures ? 1 : 0);
