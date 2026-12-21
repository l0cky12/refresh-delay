const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

const timer = (seconds) => ({ kind: 'timer', seconds });
const block = { kind: 'block' };
const rule = (term, gate = timer(5)) => ({ id: term, term, gate });
const site = (gate = timer(7)) => ({ id: 'site', domain: 'example.test', gate });
const url = (suffix) => new URL('https://example.test/' + suffix);
const plain = (value) => JSON.parse(JSON.stringify(value));
const flush = () => new Promise((resolve) => setImmediate(resolve));
const script = (file) => readFileSync(__dirname + '/' + file, 'utf8');

function event() {
  const listeners = [];
  return {
    addListener: (callback) => listeners.push(callback),
    emit: (...args) => listeners.forEach((callback) => callback(...args)),
  };
}

function browser(stored) {
  const byKey = new Map();
  const locks = { request: (key, callback) => {
    const next = (byKey.get(key) ?? Promise.resolve()).then(callback);
    byKey.set(key, next.catch(() => {}));
    return next;
  } };
  const session = {};
  const local = {
    get: async (keys) => Object.fromEntries([keys].flat().map((key) => [key, stored[key]])),
  };
  const chrome = {
    runtime: { getURL: (path) => 'chrome-extension://test/' + path, onInstalled: event(), onStartup: event(), onMessage: event() },
    webNavigation: { onCommitted: event(), onErrorOccurred: event() },
    alarms: { create() {}, clear() {}, onAlarm: event() },
    tabs: { getCurrent: async () => ({ id: 1 }), onRemoved: event() },
    declarativeNetRequest: {
      isRegexSupported: async () => ({ isSupported: true }),
      getSessionRules: async () => [],
      updateSessionRules: async () => {},
    },
    storage: {
      local,
      session: {
        get: async (key) => ({ [key]: session[key] }),
        set: async (items) => Object.assign(session, items),
        remove: async (key) => delete session[key],
      },
      onChanged: event(),
    },
  };
  const context = vm.createContext({ URL, URLSearchParams, console, chrome, navigator: { locks } });
  function run(source) { return vm.runInContext(source, context); }
  function load(...files) { files.forEach((file) => run(script(file))); }
  context.importScripts = load;
  return { run, load, context, chrome, session };
}

test('normalizes rules and rejects malformed gate data', async () => {
  const stored = { searchRules: [
    rule('  MiXed\t case\n ', timer(4)), rule('games', block),
    rule(' ', block), rule('zero', timer(0)), rule('float', timer(1.5)), rule('text', timer('3')),
    rule('too large', timer(Number.MAX_SAFE_INTEGER + 1)), rule('challenge', { kind: 'cards', count: 3 }),
    { id: 123, term: 'no', gate: block }, null,
  ] };
  const { load, run } = browser(stored);
  load('rules.js', 'search.js');
  assert.deepEqual(plain(await run('loadSearchRules()')), [
    { id: '  MiXed\t case\n ', term: 'mixed case', gate: timer(4) },
    rule('games', block),
  ]);
  assert.deepEqual(plain(run('parseSearchRules({})')), []);
});

test('matches decoded individual query and fragment values on any host', () => {
  const { load, run } = browser({});
  load('rules.js', 'search.js');
  const pick = run('(rules, url) => pickSearchRule(parseSearchRules(rules), url)');
  for (const key of run('[...SEARCH_PARAMS]')) {
    assert.equal(pick([rule('Foo BAR')], new URL('https://another.test/?' + key.toUpperCase() + '=someFOO+%20BARmore'))?.id, 'Foo BAR');
  }
  for (const suffix of [
    '?q=empty&q=Foo%09bar',
    '?%71=%46oo%20bAr',
    '#q=FoO+Bar',
    '#?q=Foo+bar',
    '#/results?q=foo+bar',
    '#q=foo+bar?still-the-same-value',
  ]) assert.equal(pick([rule('foo bar')], url(suffix))?.id, 'foo bar', suffix);
  for (const suffix of [
    '?q=foo&q=bar', '?q=foo&query=bar', '?ref=foo+bar', 'foo+bar', '?tag=foo+barista',
    '#foo+bar', '#x=https://example.test/?q=foo+bar', '?q=foo%2Bbar',
  ]) assert.equal(pick([rule('foo bar')], url(suffix)), null, suffix);
  assert.equal(pick([rule('café')], url('?q=CAF%C3%89'))?.id, 'café');
  assert.equal(pick([rule('foo&bar')], url('?q=foo%26bar'))?.id, 'foo&bar');
  assert.equal(pick([rule('foo bar')], new URL('ftp://example.test/?q=foo+bar')), null);
});

test('prefers any block, then the longest timer, then storage order', () => {
  const { load, run } = browser({});
  load('rules.js', 'search.js');
  const pick = run('(rules, target) => pickSearchRule(parseSearchRules(rules), target)');
  const rules = [rule('foo'), rule('bar', timer(30)), rule('foobar', timer(30))];
  assert.equal(pick(rules, url('?q=foobar')).id, 'bar');
  assert.equal(pick([...rules, rule('block me', block)], url('?q=foobar#query=block+me')).id, 'block me');
});

test('matches search URL formats across services without matching a tracking field', () => {
  const { load, run } = browser({});
  load('rules.js', 'search.js');
  const pick = run('pickSearchRule');
  for (const [name, key] of [
    ['www.google.com/search', 'q'], ['www.bing.com/search', 'q'], ['duckduckgo.com/', 'q'],
    ['www.ecosia.org/search', 'q'], ['www.qwant.com/', 'q'], ['www.startpage.com/sp/search', 'q'],
    ['www.baidu.com/s', 'wd'], ['search.naver.com/search.naver', 'query'], ['search.yahoo.co.jp/search', 'p'],
    ['www.youtube.com/results', 'search_query'], ['en.wikipedia.org/wiki/Special:Search', 'search'],
    ['www.ebay.com/sch/', 'kw'],
  ]) {
    const target = new URL('https://' + name + '?ref=hello');
    for (const [term, expected] of [['Hello there', true], ['helloworld', true], ['weather', false]]) {
      target.searchParams.set(key, term);
      assert.equal(Boolean(pick([rule('hello')], target)), expected, target.href);
    }
  }
});

test('raw redirect regex keeps the full URL and avoids partial or unrelated values', () => {
  const { load, run } = browser({});
  load('background.js');
  const regex = run('searchRegex');
  for (const [term, suffix] of [
    ['foo bar', '?ref=other&q=Foo+%20Bar&tail=keep#q=another'],
    ['foo bar', '?q=first&SEARCH_QUERY=%46oo%20Bar'],
    ['a+b&c', '?q=a%2Bb%26c'],
    ['http://', '?q=http://example.test'],
  ]) {
    const input = url(suffix).href;
    assert.equal(new RegExp(regex(term), 'i').exec(input)?.[0], input);
  }
  for (const [term, suffix] of [
    ['20', '?q=%20'], ['foo', '?other=foo'], ['foobar', '?q=foo&q=bar'],
    ['foo', '?q=x#q=foo'], ['foo', 'path-foo'], ['foo bar', '?q=foo%0Ebar'],
  ]) assert.equal(new RegExp(regex(term), 'i').test(url(suffix).href), false, suffix);
  assert.equal(regex('café'), null);
});

test('keeps site redirects when search rules exceed quota or DNR rejects them', async () => {
  const { chrome, load, run } = browser({
    rules: [site()],
    pauses: { 'example.test': Date.now() + 10000 },
    searchRules: [rule('discard'), rule('keep'), rule('above quota')],
  });
  const dnr = chrome.declarativeNetRequest;
  dnr.MAX_NUMBER_OF_REGEX_RULES = 2;
  dnr.getDynamicRules = async () => [{ id: 99 }];
  dnr.isRegexSupported = async ({ regex }) => ({ isSupported: !new RegExp(regex, 'i').test(url('?q=discard').href) });
  let updates = [];
  dnr.updateDynamicRules = async (update) => updates.push(update);
  load('background.js');
  await run('applyRedirects()');
  const [existingSite, search] = updates[0].addRules;
  assert.equal(updates[0].addRules.length, 2);
  assert.deepEqual(plain(existingSite.condition.excludedRequestDomains), ['example.test']);
  assert.deepEqual(plain(search.condition.requestMethods), ['get']);
  assert.equal(search.condition.excludedRequestDomains, undefined);
  assert.ok(new RegExp(search.condition.regexFilter, 'i').test(url('?q=keep').href));
  updates = [];
  dnr.updateDynamicRules = async (update) => {
    updates.push(update);
    if (update.addRules.length > 1) throw new Error('Browser rejected search rules');
  };
  await run('applyRedirects()');
  assert.equal(updates.length, 2);
  assert.deepEqual(plain(updates[1]), { removeRuleIds: [99], addRules: [plain(existingSite)] });
});

test('consumes a tab pass once, even with concurrent requests', async () => {
  const { load, run, session } = browser({});
  load('background.js');
  const takePass = run('takePass');
  const target = url('?q=foo#tab').href;
  const pass = { url: target, until: Date.now() + 1000, gates: { search: timer(5) } };
  session['pass:1'] = pass;
  assert.equal(await takePass(2, target), null);
  assert.equal(await takePass(1, url('?q=foo').href), null);
  assert.equal(await takePass(1, target), null);
  session['pass:1'] = pass;
  assert.deepEqual(await Promise.all([takePass(1, target), takePass(1, target)]), [pass, null]);
  session['pass:1'] = { ...pass, until: 0 };
  assert.equal(await takePass(1, target), null);
});

test('when a compiled rule is too large, smaller redirects still cover early and late query keys', async () => {
  const { chrome, load, run } = browser({});
  load('background.js');
  const dnr = chrome.declarativeNetRequest;
  dnr.isRegexSupported = async ({ regex }) => {
    if (regex.length > 240) {
      return { isSupported: false, reason: 'memoryLimitExceeded' };
    }
    return { isSupported: true };
  };
  const rules = await run('searchRedirects')(dnr, [rule('hello world')], 0);
  for (const key of ['q', 'search_query', 'wd', 'kw']) {
    const matches = (value) => rules.some(({ condition }) =>
      new RegExp(condition.regexFilter, 'i').test(url('?' + key + '=' + value).href));
    assert.ok(matches('HELLO+WORLD'), key);
    assert.ok(!matches('weather'), key);
  }
});

function contentAt(target, stored, pass = null) {
  const fixture = browser(stored);
  const { context, chrome, load } = fixture;
  const contentEvents = new Map();
  const navigationEvents = new Map();
  function add(events) {
    return (type, callback) => {
      if (!events.has(type)) events.set(type, event());
      events.get(type).addListener(callback);
    };
  }
  let display = '';
  let priority = '';
  const redirects = [];
  const location = { replace: (href) => redirects.push(href) };
  function navigate(next, type, details = {}) {
    for (const name of ['href', 'hostname', 'pathname', 'search']) location[name] = next[name];
    if (type === 'currententrychange') navigationEvents.get(type)?.emit(details);
    else contentEvents.get(type)?.emit(details);
  }
  navigate(target);
  Object.assign(context, {
    document: { documentElement: { style: {
      getPropertyValue: () => display,
      getPropertyPriority: () => priority,
      setProperty: (_, value, importance) => { display = value; priority = importance; },
    } } },
    MutationObserver: class { observe() {} disconnect() {} },
    location,
    window: { stop() {}, navigation: { addEventListener: add(navigationEvents) }, addEventListener: add(contentEvents) },
  });
  chrome.runtime.sendMessage = async () => pass;
  return { ...fixture, redirects, navigate, display: () => display, start: () => load('rules.js', 'search.js', 'content.js') };
}

test('conceals candidates while storage is pending and reveals unaffected pages', async () => {
  const fixture = contentAt(url('?q=ordinary'), {});
  let finishRead;
  fixture.chrome.storage.local.get = () => new Promise((resolve) => { finishRead = resolve; });
  fixture.start();
  assert.equal(fixture.display(), 'none');
  finishRead({});
  await flush();
  assert.equal(fixture.display(), '');
  assert.deepEqual(fixture.redirects, []);
});

test('content checks startup, push, replace, hash, traversal and bfcache restores', async () => {
  const searchRules = [rule('foo', block)];
  const stored = { searchRules, pauses: { 'example.test': Date.now() + 10000 } };
  const blocked = url('?%71=f%6fo');
  const fixture = contentAt(blocked, stored);
  fixture.start();
  await flush();
  assert.equal(fixture.redirects[0], 'chrome-extension://test/wait.html#' + blocked.href);

  for (const [type, next, details] of [
    ['currententrychange', url('?q=foo'), { navigationType: 'push' }],
    ['currententrychange', url('?q=foo'), { navigationType: 'replace' }],
    ['hashchange', url('#/find?q=foo')],
    ['popstate', url('?q=foo')],
    ['pageshow', url('?q=foo'), { persisted: true }],
  ]) {
    const initial = contentAt(url('?q=other'), stored);
    initial.start();
    await flush();
    initial.navigate(next, type, details);
    assert.equal(initial.redirects[0], 'chrome-extension://test/wait.html#' + next.href, type);
  }
});

test('a startup rewrite cannot uncover results while the initial search is being checked', async () => {
  const initial = url('?%71=f%6fo');
  const fixture = contentAt(initial, {});
  let finishRead;
  fixture.chrome.storage.local.get = () => new Promise((resolve) => { finishRead = resolve; });
  fixture.start();
  fixture.navigate(url('results'), 'currententrychange', { navigationType: 'replace' });
  assert.equal(fixture.display(), 'none');
  finishRead({ searchRules: [rule('foo', block)] });
  await flush();
  assert.equal(fixture.redirects[0], 'chrome-extension://test/wait.html#' + initial.href);
});

test('a failed settings read during a rewrite sends the concealed search to the wait page', async () => {
  const target = url('?q=hello');
  const page = contentAt(target, {});
  page.context.console = { error() {} };
  page.chrome.storage.local.get = async () => { throw new Error('Storage unavailable'); };
  page.start();
  page.navigate(url('home'), 'currententrychange', { navigationType: 'replace' });
  await flush();
  assert.deepEqual(page.redirects, ['chrome-extension://test/wait.html#' + target.href]);
  assert.equal(page.display(), 'none');

  const wait = waitAt(target, {});
  wait.context.console = { error() {} };
  wait.chrome.storage.local.get = page.chrome.storage.local.get;
  wait.chrome.storage.onChanged.emit({ searchRules: {} }, 'local');
  await flush();
  assert.match(wait.getElementById('note').textContent, /Reload to try again/);
  assert.deepEqual(wait.redirects, []);
});

test('updating tracking parameters after a timer does not restart it, but a new query does', async () => {
  const target = url('?q=foo');
  const pass = { url: target.href, gates: { search: timer(5) } };
  const page = contentAt(target, { searchRules: [rule('foo')] }, pass);
  page.start();
  await flush();
  page.navigate(url('?q=foo&source=results'), 'currententrychange', { navigationType: 'replace' });
  assert.deepEqual(page.redirects, []);
  page.navigate(url('?q=foobar'), 'currententrychange', { navigationType: 'replace' });
  assert.deepEqual(page.redirects, ['chrome-extension://test/wait.html#' + url('?q=foobar').href]);
});

test('an early tracking rewrite preserves a completed search while a new search restarts it', async () => {
  const target = url('?q=foo');
  const pass = { url: target.href, gates: { search: timer(5) } };
  for (const [query, allowed] of [['foo&tracking=123', true], ['foobar', false]]) {
    const arrival = contentAt(target, { searchRules: [rule('foo')] }, pass);
    const next = url('?q=' + query);
    arrival.start();
    arrival.navigate(next, 'currententrychange', { navigationType: 'replace' });
    await flush();
    assert.deepEqual(arrival.redirects, allowed ? [] : ['chrome-extension://test/wait.html#' + next.href]);
  }
});

test('content refuses non-exact search passes and never honors a pass for a block', async () => {
  const target = url('?q=foo');
  const state = { rules: [site()], searchRules: [rule('foo')] };
  const gates = { site: timer(7), search: timer(5) };
  for (const [stored, pass, redirected] of [
    [state, { url: target.href, gates }, false],
    [state, { url: url('?q=foo#previous').href, gates }, true],
    [state, { url: target.href, gates: { site: timer(7) } }, true],
    [state, { regex: '.*', gates }, true],
    [{ ...state, searchRules: [rule('foo', block)] }, { url: target.href, gates }, true],
  ]) {
    const fixture = contentAt(target, stored, pass);
    fixture.start();
    await flush();
    assert.equal(fixture.redirects.length > 0, redirected);
  }
});

function waitAt(target, stored, { challenge, regexSupported = true } = {}) {
  const fixture = browser(stored);
  const { chrome, context, load, run } = fixture;
  const elements = new Map();
  const activeTimers = new Set();
  const redirects = [];
  const allows = [];
  let clock = Date.now();
  function getElementById(id) {
    if (!elements.has(id)) elements.set(id, { hidden: true, textContent: '' });
    return elements.get(id);
  }
  Object.assign(context, {
    Date: { now: () => clock },
    AbortController,
    document: { hidden: false, getElementById },
    location: { hash: '#' + target.href, replace: (href) => redirects.push(href) },
    setInterval: (callback) => { activeTimers.add(callback); return callback; },
    clearInterval: (callback) => activeTimers.delete(callback),
    mockChallenge: challenge,
  });
  chrome.declarativeNetRequest.isRegexSupported = async () => ({ isSupported: regexSupported });
  chrome.declarativeNetRequest.updateSessionRules = async (update) => allows.push(update);
  const files = Array.from(script('wait.html').matchAll(/<script src="([^"]+)"/g), (match) => match[1]);
  load(...files);
  if (challenge) run('CHALLENGES.cards = mockChallenge; CHALLENGES.typing = mockChallenge;');
  return {
    ...fixture, redirects, allows, getElementById,
    tick: async (seconds) => {
      clock += seconds * 1000;
      for (const callback of [...activeTimers]) callback();
      await flush();
    },
  };
}

test('hello waits 30 seconds before the original results can open once', async () => {
  const target = url('search?lang=en&q=Hello+world');
  for (const paused of [false, true]) {
    const stored = { searchRules: [rule('hello', timer(30))] };
    if (paused) {
      stored.rules = [site(timer(60))];
      stored.pauses = { 'example.test': Date.now() + 120000 };
    }
    const page = waitAt(target, stored);
    await flush();
    assert.equal(page.getElementById('count').textContent, '0:30');
    await page.tick(29.999);
    assert.deepEqual(page.redirects, []);
    assert.deepEqual(page.allows, []);
    await page.tick(0.001);
    await page.tick(1);
    assert.deepEqual(page.redirects, [target.href]);
    const arrival = contentAt(target, stored, page.session['pass:1']);
    arrival.start();
    await flush();
    assert.deepEqual(arrival.redirects, []);
    assert.equal(arrival.display(), '');
  }
});

test('wait uses the longer timer and grants an exact allow with both completed gates', async () => {
  const target = url('?q=foo&extra=1');
  for (const [siteSeconds, searchSeconds] of [[7, 5], [5, 7]]) {
    const fixture = waitAt(target, { rules: [site(timer(siteSeconds))], searchRules: [rule('foo', timer(searchSeconds))] });
    await flush();
    assert.equal(fixture.getElementById('count').textContent, '0:07');
    await fixture.tick(5);
    assert.deepEqual(fixture.redirects, []);
    await fixture.tick(2);
    assert.deepEqual(fixture.redirects, [target.href]);
    assert.deepEqual(plain(fixture.session['pass:1'].gates), { site: timer(siteSeconds), search: timer(searchSeconds) });
    assert.equal(fixture.session['pass:1'].url, target.href);
    const condition = fixture.allows[0].addRules[0].condition;
    assert.equal(condition.urlFilter, '|' + target.href + '|');
    assert.deepEqual(plain(condition.tabIds), [1]);
  }
});

test('wait runs a site flashcard or typing challenge before the search countdown', async () => {
  const target = url('?q=foo');
  for (const gate of [{ kind: 'cards', count: 3 }, { kind: 'typing', wpm: 60 }]) {
    let completeChallenge;
    const fixture = waitAt(target, { rules: [site(gate)], searchRules: [rule('foo')] }, {
      challenge: (shownGate, complete) => {
        assert.deepEqual(plain(shownGate), gate);
        completeChallenge = complete;
      },
    });
    await flush();
    assert.ok(completeChallenge);
    await fixture.tick(10);
    assert.equal(fixture.getElementById('count').hidden, true);
    assert.deepEqual(fixture.redirects, []);
    completeChallenge();
    await flush();
    assert.equal(fixture.getElementById('count').textContent, '0:05');
    await fixture.tick(5);
    assert.deepEqual(fixture.redirects, [target.href]);
  }
});

test('pausing a site mid-countdown keeps the search countdown on its original deadline', async () => {
  const target = url('?q=foo');
  const stored = { rules: [site(timer(50))], searchRules: [rule('foo')] };
  const fixture = waitAt(target, stored);
  await flush();
  await fixture.tick(3);
  stored.pauses = { 'example.test': Date.now() + 10000 };
  fixture.chrome.storage.onChanged.emit({ pauses: { newValue: stored.pauses } }, 'local');
  await flush();
  assert.equal(fixture.getElementById('count').textContent, '0:02');
  await fixture.tick(2);
  assert.deepEqual(fixture.redirects, [target.href]);
  assert.deepEqual(plain(fixture.session['pass:1'].gates), { search: timer(5) });
});

test('editing a site rule keeps a countdown that was already in progress', async () => {
  const target = url('?q=foo');
  const stored = { rules: [site(timer(10))], searchRules: [rule('foo')] };
  const fixture = waitAt(target, stored);
  await flush();
  stored.rules = [site(timer(2))];
  fixture.chrome.storage.onChanged.emit({ rules: { newValue: stored.rules } }, 'local');
  await fixture.tick(5);
  assert.deepEqual(fixture.redirects, []);
  await fixture.tick(5);
  assert.deepEqual(fixture.redirects, [target.href]);
});

test('a paused site cannot release a permanent search block', async () => {
  const target = url('#q=foo');
  const stored = {
    rules: [site()], searchRules: [rule('foo', block)], pauses: { 'example.test': Date.now() + 10000 },
  };
  const fixture = waitAt(target, stored);
  await flush();
  stored.searchRules = [];
  fixture.chrome.storage.onChanged.emit({ searchRules: { newValue: [] } }, 'local');
  await fixture.tick(60);
  assert.equal(fixture.getElementById('count').textContent, 'Search blocked');
  assert.deepEqual(fixture.redirects, []);
  assert.deepEqual(fixture.allows, []);
});

test('a new block wins before an in-progress timer can release', async () => {
  const target = url('?q=foo');
  const stored = { searchRules: [rule('foo')] };
  const fixture = waitAt(target, stored);
  await flush();
  stored.searchRules = [rule('foo', block)];
  fixture.chrome.storage.onChanged.emit({ searchRules: { newValue: stored.searchRules } }, 'local');
  await fixture.tick(5);
  assert.equal(fixture.getElementById('count').textContent, 'Search blocked');
  assert.deepEqual(fixture.allows, []);
  assert.deepEqual(fixture.redirects, []);
});

test('a site wait covers a server redirect to www even with unrelated search rules', async () => {
  const target = url('path');
  const destination = new URL('https://www.example.test/another-path');
  for (const searchRules of [[], [rule('foo')]]) {
    const stored = { rules: [site()], searchRules };
    const fixture = waitAt(target, stored);
    await flush();
    await fixture.tick(7);
    const condition = fixture.allows[0].addRules[0].condition;
    assert.ok(condition.regexFilter);
    assert.ok(new RegExp(condition.regexFilter).test(destination.href));
    const worker = browser(stored);
    worker.load('background.js');
    worker.session['pass:1'] = fixture.session['pass:1'];
    const pass = await worker.run('takePass')(1, destination.href);
    const arrival = contentAt(destination, stored, pass);
    arrival.start();
    await flush();
    assert.deepEqual(arrival.redirects, []);
  }
});

test('a search redirect outranks a site pass, and only a completed search can open its results', async () => {
  const stored = { rules: [site()], searchRules: [rule('foo'), rule('bar', block)] };
  const worker = browser(stored);
  const dnr = worker.chrome.declarativeNetRequest;
  let dynamic;
  dnr.getDynamicRules = async () => [];
  dnr.updateDynamicRules = async ({ addRules }) => { dynamic = addRules; };
  worker.load('background.js');
  await worker.run('applyRedirects()');
  const page = waitAt(url(''), stored);
  await flush();
  await page.tick(7);
  const siteAllow = page.allows[0].addRules[0];
  const timed = url('?q=foo');
  const blocked = url('?q=bar');
  const matching = (target) => dynamic.filter(({ condition }) =>
    new RegExp(condition.regexFilter, 'i').test(target.href));
  for (const target of [timed, blocked]) {
    assert.ok(matching(target).some((rule) => rule.priority > siteAllow.priority));
    const arrival = contentAt(target, stored, page.session['pass:1']);
    arrival.start();
    await flush();
    assert.deepEqual(arrival.redirects, ['chrome-extension://test/wait.html#' + target.href]);
  }
  const search = redirectWait(page, timed, stored);
  await flush();
  assert.equal(search.getElementById('count').textContent, '0:05');
  await search.tick(5);
  const exact = search.allows.at(-1).addRules[0];
  assert.ok(matching(timed).every((rule) => rule.priority < exact.priority));
  assert.equal(exact.condition.urlFilter, '|' + timed.href + '|');
});

function redirectWait(previous, target, stored) {
  const next = waitAt(target, stored);
  next.session['pass:1'] = previous.session['pass:1'];
  next.chrome.declarativeNetRequest.getSessionRules = async () => previous.allows.at(-1).addRules;
  return next;
}

test('redirecting the same search keeps the completed wait but a new query or block wins', async () => {
  const stored = { rules: [site()], searchRules: [rule('foo'), rule('bar', block)] };
  const page = waitAt(url('?q=foo+test'), stored);
  await flush();
  await page.tick(7);
  const canonical = new URL('https://www.example.test/search?q=FOO%20test&src=web');
  const same = redirectWait(page, canonical, stored);
  const other = redirectWait(page, url('?q=foo+else'), stored);
  const blocked = redirectWait(page, url('?q=foo+bar'), stored);
  const outside = redirectWait(page, new URL('https://other.test/?q=foo+test'), stored);
  await flush();
  assert.deepEqual(same.redirects, [canonical.href]);
  assert.deepEqual(other.redirects, []);
  assert.equal(other.getElementById('count').textContent, '0:05');
  assert.equal(blocked.getElementById('count').textContent, 'Search blocked');
  assert.deepEqual(blocked.redirects, []);
  assert.equal(outside.getElementById('count').textContent, '0:05');
});

test('an early replace keeps a completed site wait only inside the same rule', async () => {
  const stored = { rules: [site(), { ...site(timer(50)), path: '/long' }], searchRules: [rule('foo', block)] };
  const page = waitAt(url(''), stored);
  await flush();
  await page.tick(7);
  for (const [path, allowed] of [['home', true], ['long', false], ['home?q=foo', false]]) {
    const arrival = contentAt(url(''), stored, page.session['pass:1']);
    let finishRead;
    arrival.chrome.runtime.sendMessage = () => new Promise((resolve) => { finishRead = resolve; });
    arrival.start();
    await flush();
    arrival.navigate(url(path), 'currententrychange', { navigationType: 'replace' });
    finishRead(page.session['pass:1']);
    await flush();
    assert.deepEqual(arrival.redirects, allowed ? [] : ['chrome-extension://test/wait.html#' + url(path).href]);
  }
});

test('a redirect cannot reuse a different site rule or an edited search timer', async () => {
  const stored = { rules: [site()], searchRules: [rule('foo')] };
  const page = waitAt(url('?q=foo'), stored);
  await flush();
  await page.tick(7);
  const changed = redirectWait(page, url('results?q=foo'), { ...stored, searchRules: [rule('foo', timer(15))] });
  const scoped = redirectWait(page, url('other?q=foo'), {
    ...stored, rules: [site(), { ...site(), id: 'another', path: '/other' }],
  });
  await flush();
  assert.equal(changed.getElementById('count').textContent, '0:15');
  assert.equal(scoped.getElementById('count').textContent, '0:07');
  assert.deepEqual(changed.redirects, []);
  assert.deepEqual(scoped.redirects, []);
});

test('a committed page with no content script leaves no credit or error on reload', async () => {
  const target = url('?q=foo');
  const stored = { searchRules: [rule('foo')] };
  const page = waitAt(target, stored);
  await flush();
  await page.tick(5);
  const reload = waitAt(target, stored);
  reload.session['pass:1'] = page.session['pass:1'];
  await flush();
  assert.equal(reload.getElementById('count').textContent, '0:05');
  assert.deepEqual(reload.redirects, []);
  await reload.tick(5);
  assert.deepEqual(reload.redirects, [target.href]);
});

test('wait leaves the user on the wait page when the exact pass cannot be installed', async () => {
  const fixture = waitAt(url('#q=foo'), { searchRules: [rule('foo')] }, { regexSupported: false });
  fixture.context.console = { error() {} };
  await flush();
  await fixture.tick(5);
  assert.match(fixture.getElementById('note').textContent, /could not open/);
  assert.deepEqual(fixture.redirects, []);
  assert.deepEqual(fixture.allows, []);
});

test('a redirect back to the wait page clears the unused exact pass and stops the loop', async () => {
  const target = url('?q=foo');
  const fixture = waitAt(target, { searchRules: [rule('foo')] });
  fixture.context.console = { error() {} };
  fixture.session['pass:1'] = { url: target.href, until: Date.now() + 10000 };
  fixture.chrome.declarativeNetRequest.getSessionRules = async () => [{ id: 1 }];
  await flush();
  assert.match(fixture.getElementById('note').textContent, /could not open/);
  assert.deepEqual(fixture.redirects, []);
  assert.deepEqual(plain(fixture.allows), [{ removeRuleIds: [1] }]);
  assert.equal(fixture.session['pass:1'], undefined);
});
