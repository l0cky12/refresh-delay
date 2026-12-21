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

function load(file, names, exportName) {
  const src = names.map((n) => extract(file, n)).join('\n');
  return new Function(`${src}\nreturn ${exportName};`)();
}

const pickRule = load('rules.js', ['normalizeHost', 'onDomain', 'ruleDomain', 'rulePath', 'matchesRule', 'rank', 'outranks', 'pickRule'], 'pickRule');
const ruleRegex = load('rules.js', ['ruleDomain', 'rulePath', 'escapeRegex', 'ruleRegex'], 'ruleRegex');
const parseTarget = load('popup.js', ['normalizePath', 'parseTarget'], 'parseTarget');
const rootDomain = load('popup.js', ['SECOND_LEVEL_LABELS', 'rootDomain'], 'rootDomain');

let failures = 0;
function check(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) failures++;
  console.log(`${a === e ? 'ok  ' : 'FAIL'} ${label} -> ${a}${a === e ? '' : ` (expected ${e})`}`);
}

const rule = (id, domain, path, seconds) => ({ id, domain, path, seconds });
const regexChecked = new Set();
const winner = (rules, url) => {
  const u = new URL(url);
  for (const r of rules) {
    const key = `${url} ${r.domain}${r.path ?? ''}`;
    if (regexChecked.has(key)) continue;
    regexChecked.add(key);
    check(`redirect filter agrees for ${r.domain}${r.path ?? ''} on ${url}`, new RegExp(ruleRegex(r)).test(u.href), pickRule([r], u.hostname, u.pathname) !== null);
  }
  return pickRule(rules, u.hostname, u.pathname)?.id ?? null;
};

const twitter = [rule('tw', 'twitter.com', null, 30)];
for (const host of ['twitter.com', 'www.twitter.com', 'm.twitter.com', 'mobile.twitter.com', 'TWITTER.com', 'twitter.com.'])
  check(`twitter.com matches ${host}`, winner(twitter, `https://${host}/home`), 'tw');
check('twitter.com does not match nottwitter.com', winner(twitter, 'https://nottwitter.com/'), null);
check('twitter.com does not match twitter.com.evil.io', winner(twitter, 'https://twitter.com.evil.io/'), null);

const sub = [rule('sub', 'reddit.com', '/r/subreddit', 30)];
check('/r/subreddit matches /r/subreddit', winner(sub, 'https://reddit.com/r/subreddit'), 'sub');
check('/r/subreddit matches /r/subreddit/', winner(sub, 'https://reddit.com/r/subreddit/'), 'sub');
check('/r/subreddit matches /r/subreddit/thread', winner(sub, 'https://www.reddit.com/r/subreddit/thread'), 'sub');
check('/r/subreddit does not match /other', winner(sub, 'https://reddit.com/other'), null);
check('/r/subreddit does not match /', winner(sub, 'https://reddit.com/'), null);
check('/r/subreddit does not match /r/subredditfoo', winner(sub, 'https://reddit.com/r/subredditfoo'), null);
check('path match is case-sensitive', winner(sub, 'https://reddit.com/R/Subreddit'), null);
check('stored "/" path means whole domain', winner([rule('slash', 'reddit.com', '/', 5)], 'https://reddit.com/anything'), 'slash');

check('1. path rule beats domain rule (even with shorter delay)',
  winner([rule('dom', 'reddit.com', null, 900), rule('path', 'reddit.com', '/r/subreddit', 5)], 'https://reddit.com/r/subreddit/x'), 'path');
check('2. longer path beats shorter path',
  winner([rule('short', 'reddit.com', '/r', 900), rule('long', 'reddit.com', '/r/subreddit', 5)], 'https://reddit.com/r/subreddit'), 'long');
check('3. longer domain beats shorter domain',
  winner([rule('root', 'twitter.com', null, 900), rule('m', 'm.twitter.com', null, 5)], 'https://m.twitter.com/'), 'm');
check('4. a specificity tie goes to the earlier rule',
  winner([rule('first', 'twitter.com', null, 60), rule('second', 'twitter.com', null, 60)], 'https://twitter.com/'), 'first');
check('redirect filter covers ports and query strings', new RegExp(ruleRegex(rule('p', 'reddit.com', '/r/sub', 5))).test('https://www.reddit.com:8443/r/sub?x=1'), true);
check('redirect filter escapes regex characters in paths', new RegExp(ruleRegex(rule('p', 'example.com', '/a.b', 5))).test('https://example.com/aXb'), false);
check('redirect filter ignores userinfo before the host', new RegExp(ruleRegex(twitter[0])).test('https://user@twitter.com/'), true);
check('redirect filter rejects listed domain as userinfo', new RegExp(ruleRegex(twitter[0])).test('https://twitter.com@evil.io/'), false);
check('unlisted site has no winner', winner(twitter, 'https://example.org/'), null);

check('input "example.com/" -> whole domain', parseTarget('example.com/'), { domain: 'example.com', path: null });
check('input strips scheme, www., case, trailing dot', parseTarget('HTTPS://WWW.Example.COM./'), { domain: 'example.com', path: null });
check('input keeps typed subdomain', parseTarget('m.twitter.com'), { domain: 'm.twitter.com', path: null });
check('input "reddit.com/r/sub/" -> path /r/sub', parseTarget('reddit.com/r/sub/'), { domain: 'reddit.com', path: '/r/sub' });
check('path field gets leading /, loses trailing /', parseTarget('reddit.com', 'r/sub/'), { domain: 'reddit.com', path: '/r/sub' });
check('path field "/" -> whole domain', parseTarget('reddit.com', '/'), { domain: 'reddit.com', path: null });
check('empty domain rejected', parseTarget('   '), null);
check('bad domain rejected', parseTarget('not a domain'), null);

check('popup prefill m.twitter.com -> twitter.com', rootDomain('m.twitter.com'), 'twitter.com');
check('popup prefill www.reddit.com -> reddit.com', rootDomain('www.reddit.com'), 'reddit.com');
check('popup prefill news.bbc.co.uk -> bbc.co.uk', rootDomain('news.bbc.co.uk'), 'bbc.co.uk');
check('popup prefill 127.0.0.1 kept', rootDomain('127.0.0.1'), '127.0.0.1');

console.log(failures ? `\n${failures} failing` : '\nall matching cases pass');
process.exit(failures ? 1 : 0);
