const fs = require('fs');
const vm = require('vm');

const context = vm.createContext({});
for (const file of ['rules.js', 'anki.js', 'challenges.js']) vm.runInContext(fs.readFileSync(`${__dirname}/${file}`, 'utf8'), context, { filename: file });
const { parseAnki, parseRule, buildQuestion, canQuiz, makePassage, scoreTyping, typingPassed, gateLabel } = context;

let failures = 0;
function check(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) failures++;
  console.log(`${a === e ? 'ok  ' : 'FAIL'} ${label} -> ${a}${a === e ? '' : ` (expected ${e})`}`);
}

function seeded(seed) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}

const notesExport = [
  '#separator:tab',
  '#html:true',
  '#guid column:1',
  '#notetype column:2',
  '#deck column:3',
  '#tags column:6',
  'a1b2\tBasic\tCCNA\tWhat is the default <b>OSPF</b> admin distance?\t110\tospf routing',
  'c3d4\tBasic\tCCNA\tWhich command shows&nbsp;the routing table?<br>Privileged EXEC\t<div>show ip route</div>\tios',
  'e5f6\tBasic\tCCNA\t"Line one\nline ""two"""\t"answer, with comma"\t',
  'g7h8\tCloze\tCCNA\t{{c1::VLAN 1}} is the default {{c2::native::kind of}} VLAN\t\t',
  'i9j0\tBasic\tCCNA\tAccess list numbers\tstandard is &lt;1-99&gt; or <1300-1999>\t',
  'k1l2\tBasic\tCCNA\t<img src="topology.png">\t[sound:a.mp3]\t',
].join('\n');

check('Anki notes export with meta columns, HTML, quotes and cloze', parseAnki(notesExport), [
  { front: 'What is the default OSPF admin distance?', back: '110' },
  { front: 'Which command shows the routing table?\nPrivileged EXEC', back: 'show ip route' },
  { front: 'Line one\nline "two"', back: 'answer, with comma' },
  { front: '[...] is the default native VLAN', back: 'VLAN 1' },
  { front: 'VLAN 1 is the default [kind of] VLAN', back: 'native' },
  { front: 'Access list numbers', back: 'standard is <1-99> or <1300-1999>' },
]);
check('plain comma CSV with Windows line endings and a BOM', parseAnki('\ufeffPort for SSH,22\r\nPort for HTTPS,443\r\n'), [
  { front: 'Port for SSH', back: '22' },
  { front: 'Port for HTTPS', back: '443' },
]);
check('#html:false keeps angle brackets as typed', parseAnki('#separator:Semicolon\n#html:false\nPrompt;<b>not a tag here</b>'), [
  { front: 'Prompt', back: '<b>not a tag here</b>' },
]);
check('a separator inside a quoted field does not pick the delimiter', parseAnki('"What does x++; do?",Increment\n"a;b",c'), [
  { front: 'What does x++; do?', back: 'Increment' },
  { front: 'a;b', back: 'c' },
]);
check('a quoted field spanning lines does not pick the delimiter', parseAnki('"Line one;\nline two",Answer\nSecond,Other'), [
  { front: 'Line one;\nline two', back: 'Answer' },
  { front: 'Second', back: 'Other' },
]);
check('card lines starting with # are not taken for headers', parseAnki('#1 planet?,Mercury\n#2 planet?,Venus'), [
  { front: '#1 planet?', back: 'Mercury' },
  { front: '#2 planet?', back: 'Venus' },
]);
check('rows without a back are skipped', parseAnki('only a front\n\t\nfront\tback'), [{ front: 'front', back: 'back' }]);

const deck = parseAnki(notesExport);
const card = deck[0];
const question = buildQuestion(deck, card, seeded(7));
check('question shows the card front', question.prompt, card.front);
check('question has 4 choices', question.choices.length, 4);
check('the marked answer is the card back', question.choices[question.answer], card.back);
check('choices are all different', new Set(question.choices).size, 4);
const pair = [{ front: 'a', back: '1' }, { front: 'b', back: '2' }, { front: 'c', back: '2' }];
check('a small deck offers as many choices as it has distinct answers', buildQuestion(pair, pair[0], seeded(1)).choices.sort(), ['1', '2']);
let answerSlots = new Set();
for (let s = 1; s < 40; s++) answerSlots.add(buildQuestion(deck, card, seeded(s)).answer);
check('the right answer moves between slots', answerSlots.size, 4);
check('a deck with one distinct answer cannot quiz', canQuiz([{ front: 'a', back: 'x' }, { front: 'b', back: ' X ' }]), false);
check('a deck with two distinct answers can quiz', canQuiz(pair), true);
check('no deck cannot quiz', canQuiz(undefined), false);

const words = makePassage(seeded(3), 10);
check('passage has the requested word count', words.length, 10);
const chars = words.join(' ').length + 1;
check('all words right in one minute scores chars / 5', scoreTyping(words, words, 60_000), { wpm: Math.round(chars / 5), accuracy: 1 });
const oneWrong = [...words.slice(0, 9), 'nope'];
check('a wrong word costs its characters and accuracy', scoreTyping(words, oneWrong, 60_000).accuracy, 0.9);
check('passes at target speed and 90% accuracy', typingPassed({ wpm: 40, accuracy: 0.9 }, 40), true);
check('fails below target speed', typingPassed({ wpm: 39, accuracy: 1 }, 40), false);
check('fails below 90% accuracy even when fast', typingPassed({ wpm: 120, accuracy: 0.8 }, 40), false);
check('garbage typed fast scores zero', scoreTyping(words, words.map(() => 'zzz'), 1000).wpm, 0);

check('legacy timer rule reads as a countdown gate', parseRule({ id: 'a', domain: 'x.com', path: null, seconds: 30 }), {
  id: 'a', domain: 'x.com', path: null, gate: { kind: 'timer', seconds: 30 },
});
check('flashcard rule kept', parseRule({ id: 'b', domain: 'x.com', gate: { kind: 'cards', count: 3 } })?.gate, { kind: 'cards', count: 3 });
check('typing rule kept', parseRule({ id: 'c', domain: 'x.com', gate: { kind: 'typing', wpm: 40 } })?.gate, { kind: 'typing', wpm: 40 });
check('unknown gate rejected', parseRule({ id: 'd', domain: 'x.com', gate: { kind: 'toString' } }), null);
check('out of range card count rejected', parseRule({ id: 'e', domain: 'x.com', gate: { kind: 'cards', count: 0 } }), null);
check('out of range speed rejected', parseRule({ id: 'f', domain: 'x.com', gate: { kind: 'typing', wpm: 5000 } }), null);
check('labels', [{ kind: 'timer', seconds: 90 }, { kind: 'cards', count: 1 }, { kind: 'typing', wpm: 40 }].map(gateLabel), [
  'a 1 min 30 sec countdown', '1 flashcard', 'a 40 WPM typing test',
]);

console.log(failures ? `\n${failures} failing` : '\nall challenge cases pass');
process.exit(failures ? 1 : 0);
