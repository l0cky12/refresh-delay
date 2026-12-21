const fs = require('fs');
const assert = require('assert');

function extract(file, name) {
  const src = fs.readFileSync(`${__dirname}/${file}`, 'utf8');
  const start = src.search(new RegExp(`^((?:async )?function ${name}\\(|const ${name} =)`, 'm'));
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

function load(file, names, exports, chrome) {
  const src = names.map((n) => extract(file, n)).join('\n');
  return new Function('chrome', `${src}\nreturn { ${exports.join(', ')} };`)(chrome);
}

const { pickRule, pausedUntil, pauseExclusions, parsePauses } = load(
  'rules.js',
  ['normalizeHost', 'onDomain', 'ruleDomain', 'rulePath', 'matchesRule', 'rank', 'outranks', 'pickRule', 'parsePauses', 'pausedUntil', 'pauseExclusions'],
  ['pickRule', 'pausedUntil', 'pauseExclusions', 'parsePauses']
);

let stored = {};
const chrome = {
  storage: {
    local: {
      get: async (key) => ({ [key]: stored[key] }),
      set: async (items) => Object.assign(stored, structuredClone(items)),
    },
  },
};
const { pauseSite, unpauseSite } = load(
  'rules.js',
  ['normalizeHost', 'onDomain', 'parsePauses', 'loadPauses', 'updatePauses', 'pauseSite', 'unpauseSite'],
  ['pauseSite', 'unpauseSite'],
  chrome
);

let failures = 0;
function check(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) failures++;
  console.log(`${a === e ? 'ok  ' : 'FAIL'} ${label} -> ${a}${a === e ? '' : ` (expected ${e})`}`);
}

const NOW = 1_000_000;
const MIN = 60_000;
const rule = (domain, path = null, kind = 'timer') => ({ id: domain + (path ?? ''), domain, path, gate: { kind, seconds: 5 } });
const paused = (pauses, host, now = NOW) => pausedUntil(pauses, host, now);
const gated = (rules, pauses, url, now = NOW) => {
  const u = new URL(url);
  return pickRule(rules, u.hostname, u.pathname) !== null && pausedUntil(pauses, u.hostname, now) === null;
};

const yt = { 'youtube.com': NOW + 10 * MIN };
check('active pause returns its end', paused(yt, 'youtube.com'), NOW + 10 * MIN);
check('no pauses means not paused', paused({}, 'youtube.com'), null);
check('expired pause is not paused', paused({ 'youtube.com': NOW - 1 }, 'youtube.com'), null);
check('now === end is not paused', paused({ 'youtube.com': NOW }, 'youtube.com'), null);
check('1ms before the end is paused', paused({ 'youtube.com': NOW + 1 }, 'youtube.com'), NOW + 1);

for (const host of ['youtube.com', 'm.youtube.com', 'music.youtube.com', 'www.youtube.com', 'YOUTUBE.com', 'youtube.com.', 'a.b.youtube.com'])
  check(`youtube.com pause covers ${host}`, paused(yt, host), NOW + 10 * MIN);
for (const host of ['notyoutube.com', 'youtube.com.evil.test', 'youtube.co', 'tube.com', 'evilyoutube.com'])
  check(`youtube.com pause does not cover ${host}`, paused(yt, host), null);
check('a pause on a subdomain does not cover the parent', paused({ 'music.youtube.com': NOW + MIN }, 'youtube.com'), null);

const rules = [rule('youtube.com'), rule('youtube.com', '/shorts'), rule('music.youtube.com'), rule('other.test')];
check('whole-site rule is not gated while paused', gated(rules, yt, 'https://youtube.com/watch'), false);
check('path rule under the paused domain is not gated', gated(rules, yt, 'https://youtube.com/shorts/abc'), false);
check('subdomain rule under the paused domain is not gated', gated(rules, yt, 'https://music.youtube.com/'), false);
check('another listed site stays gated during the pause', gated(rules, yt, 'https://other.test/'), true);
check('the paused site is gated again once the pause expires', gated(rules, yt, 'https://youtube.com/watch', NOW + 10 * MIN), true);
check('an unlisted site is never gated', gated(rules, yt, 'https://unlisted.test/'), false);

const both = { 'youtube.com': NOW + 10 * MIN, 'music.youtube.com': NOW + 60 * MIN };
check('overlapping pauses: the latest covering end wins on the child', paused(both, 'music.youtube.com'), NOW + 60 * MIN);
check('overlapping pauses: the parent keeps its own end', paused(both, 'youtube.com'), NOW + 10 * MIN);
check('overlapping pauses: a sibling subdomain follows the parent', paused(both, 'm.youtube.com'), NOW + 10 * MIN);
const parentLater = { 'youtube.com': NOW + 60 * MIN, 'music.youtube.com': NOW + 10 * MIN };
check('overlapping pauses: a longer parent wins over a shorter child', paused(parentLater, 'music.youtube.com'), NOW + 60 * MIN);
const afterParent = NOW + 10 * MIN;
check('after the parent ends, the child still pauses its subtree', paused(both, 'music.youtube.com', afterParent), NOW + 60 * MIN);
check('after the parent ends, the parent domain is gated', paused(both, 'youtube.com', afterParent), null);
check('after the parent ends, a sibling subdomain is gated', paused(both, 'm.youtube.com', afterParent), null);

check('with the rule deleted mid-pause nothing is gated', gated([rules[3]], yt, 'https://youtube.com/'), false);
check('the leftover pause is inert for the deleted rule', paused(yt, 'youtube.com'), NOW + 10 * MIN);
check('re-adding the rule mid-pause is paused, not gated', gated([rules[3], rule('youtube.com')], yt, 'https://youtube.com/'), false);
check('editing the gate kind mid-pause stays paused', gated([rule('youtube.com', null, 'cards')], yt, 'https://youtube.com/'), false);
check('editing the path mid-pause stays paused', gated([rule('youtube.com', '/watch')], yt, 'https://youtube.com/watch'), false);
check('editing the domain to another site gates it', gated([rule('vimeo.com')], yt, 'https://vimeo.com/'), true);
check('the edited-away domain is no longer gated', gated([rule('vimeo.com')], yt, 'https://youtube.com/'), false);

const exclusions = (r, pauses = yt) => pauseExclusions(r, pauses, NOW);
check('exclusions for the paused whole-site rule', exclusions(rule('youtube.com')), ['youtube.com']);
check('exclusions for a path rule under the paused domain', exclusions(rule('youtube.com', '/shorts')), ['youtube.com']);
check('exclusions for a subdomain rule under the paused domain', exclusions(rule('music.youtube.com')), ['youtube.com']);
check('exclusions for a rule above a paused subdomain', exclusions(rule('youtube.com'), { 'music.youtube.com': NOW + MIN }), ['music.youtube.com']);
check('exclusions for an unrelated rule are empty', exclusions(rule('other.test')), []);
check('exclusions for a lookalike rule are empty', exclusions(rule('notyoutube.com')), []);
check('exclusions ignore expired pauses', exclusions(rule('youtube.com'), { 'youtube.com': NOW }), []);
check('exclusions with parent and child list both', exclusions(rule('youtube.com'), both), ['youtube.com', 'music.youtube.com']);
check('exclusions drop only the expired entry', exclusions(rule('youtube.com'), { 'youtube.com': NOW - 1, 'music.youtube.com': NOW + MIN }), ['music.youtube.com']);
check('rule domain is normalized before comparing', exclusions({ domain: 'WWW.YouTube.com.', path: null }), ['youtube.com']);

check('parsePauses keeps valid entries', parsePauses({ 'a.test': 5, 'b.test': 6.5 }), { 'a.test': 5, 'b.test': 6.5 });
check('parsePauses drops non-number values', parsePauses({ 'a.test': '5', 'b.test': null, 'c.test': {}, 'd.test': 7 }), { 'd.test': 7 });
check('parsePauses drops non-finite numbers', parsePauses({ 'a.test': NaN, 'b.test': Infinity, 'c.test': -Infinity, 'd.test': 1 }), { 'd.test': 1 });
for (const junk of [undefined, null, 5, 'text', true, [1, 2], [['a.test', 5]]])
  check(`parsePauses(${JSON.stringify(junk)}) is empty`, parsePauses(junk), {});

const endsNear = (end, minutes) => Math.abs(end - (Date.now() + minutes * MIN)) < 5000;
(async () => {
  await pauseSite('youtube.com', 180);
  await pauseSite('youtube.com', 10);
  check('re-pausing replaces the end instead of adding', Object.keys(stored.pauses).length === 1 && endsNear(stored.pauses['youtube.com'], 10), true);
  await pauseSite('music.youtube.com', 30);
  await pauseSite('other.test', 60);
  await unpauseSite('Music.YouTube.com.');
  check('unpausing a host deletes every pause covering it and keeps the rest', Object.keys(stored.pauses), ['other.test']);
  stored = { pauses: 'junk' };
  await pauseSite('a.test', 10);
  check('a junk stored value is replaced on the next pause', Object.keys(stored.pauses), ['a.test']);
  await Promise.all([pauseSite('b.test', 10), pauseSite('c.test', 10)]);
  check('pauses written at the same time are all kept', Object.keys(stored.pauses).sort(), ['a.test', 'b.test', 'c.test']);
  await Promise.all([unpauseSite('a.test'), pauseSite('d.test', 10)]);
  check('an unpause and a pause at the same time both apply', Object.keys(stored.pauses).sort(), ['b.test', 'c.test', 'd.test']);
  report();
})();

function report() {
  console.log(failures ? `\n${failures} failing` : '\nall pause cases pass');
  process.exit(failures ? 1 : 0);
}
