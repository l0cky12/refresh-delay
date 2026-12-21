const $ = (id) => document.getElementById(id);
const PASS_MS = 60_000;
const MAX_REDIRECTS = 10;

function exactCondition(target) {
  const networkUrl = target.href.split('#', 1)[0];
  const fragment = target.href.slice(networkUrl.length);
  if (!fragment && !/[*^|]/.test(networkUrl)) return { urlFilter: '|' + networkUrl + '|' };
  const tail = fragment ? '(?:' + escapeRegex(fragment) + ')?' : '';
  return { regexFilter: '^' + escapeRegex(networkUrl) + tail + '$' };
}

async function grantPass(target, plan, redirects) {
  const exact = Boolean(plan.searchGate) || !plan.siteGate;
  const { id: tabId } = await chrome.tabs.getCurrent();
  const key = 'pass:' + tabId;
  const regex = plan.siteGate ? ruleRegex(plan.site) : undefined;
  const filter = exact ? exactCondition(target) : { regexFilter: regex };
  const pass = {
    url: exact ? target.href : undefined,
    regex,
    redirects,
    until: Date.now() + PASS_MS,
    gates: { site: plan.siteGate, search: plan.searchGate },
  };
  await navigator.locks.request(key, async () => {
    const dnr = chrome.declarativeNetRequest;
    if (exact && filter.regexFilter) {
      const support = await dnr.isRegexSupported({ regex: filter.regexFilter, isCaseSensitive: true });
      if (!support.isSupported) throw new Error('Unsupported pass URL');
    }
    await dnr.updateSessionRules({
      removeRuleIds: [tabId],
      addRules: [{
        id: tabId,
        priority: exact ? PRIORITY.exactPass : PRIORITY.sitePass,
        action: { type: 'allow' },
        condition: { ...filter, tabIds: [tabId], isUrlFilterCaseSensitive: true, resourceTypes: ['main_frame'] },
      }],
    });
    try {
      await chrome.storage.session.set({ [key]: pass });
    } catch (error) {
      await dnr.updateSessionRules({ removeRuleIds: [tabId] });
      throw error;
    }
  });
}

async function takeRedirectPass(target) {
  const { id: tabId } = await chrome.tabs.getCurrent();
  const key = 'pass:' + tabId;
  return navigator.locks.request(key, async () => {
    const { [key]: pass } = await chrome.storage.session.get(key);
    if (!pass) return;
    const dnr = chrome.declarativeNetRequest;
    const active = (await dnr.getSessionRules()).some((rule) => rule.id === tabId);
    await chrome.storage.session.remove(key);
    if (!active) return;
    await dnr.updateSessionRules({ removeRuleIds: [tabId] });
    if (Date.now() >= pass.until) return;
    if (pass.url === target.href || pass.redirects >= MAX_REDIRECTS) throw new Error('Navigation loop');
    if (pass.gates) return pass;
  });
}

function readTarget() {
  try {
    const url = new URL(location.hash.slice(1));
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function whenVisible(callback) {
  if (!document.hidden) return callback();
  document.addEventListener('visibilitychange', function onChange() {
    if (document.hidden) return;
    document.removeEventListener('visibilitychange', onChange);
    callback();
  });
}

function showNote(text) {
  $('note').textContent = text;
  $('note').hidden = false;
}

function setStatus(id, text, tone = '') {
  $(id).textContent = text;
  $(id).className = `status ${tone}`;
}

function runTimer(end, release, signal) {
  const count = $('count');
  count.hidden = false;
  const timer = setInterval(tick, 250);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  function tick() {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    count.textContent = formatRemaining(left);
    if (left > 0) return;
    clearInterval(timer);
    release();
  }
  tick();
}

async function runCards(gate, release, signal) {
  const { deck } = await chrome.storage.local.get('deck');
  if (signal.aborted) return;
  const cards = deck?.cards;
  if (!canQuiz(cards)) {
    showNote(`No flashcard deck is imported, so this is a ${spell(FALLBACK_SECONDS)} countdown instead. Import one on the rules page.`);
    return runTimer(Date.now() + FALLBACK_SECONDS * 1000, release, signal);
  }
  $('cards').hidden = false;
  let queue = [];
  let right = 0;
  let choose = null;

  const progress = () => {
    $('cards-progress').textContent = `${right} of ${gate.count} answered correctly`;
  };

  function ask() {
    if (signal.aborted) return;
    if (!queue.length) queue = shuffled(cards);
    const question = buildQuestion(cards, queue.pop());
    progress();
    setStatus('cards-status', '');
    $('next').hidden = true;
    $('prompt').textContent = question.prompt;
    const buttons = question.choices.map((text, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'choice';
      const key = document.createElement('kbd');
      key.textContent = String(i + 1);
      button.append(key, text);
      button.addEventListener('click', () => choose?.(i), { signal });
      return button;
    });
    $('choices').replaceChildren(...buttons);
    buttons[0].focus();

    choose = (picked) => {
      choose = null;
      for (const button of buttons) button.disabled = true;
      buttons[question.answer].classList.add('right');
      if (picked !== question.answer) {
        buttons[picked].classList.add('wrong');
        setStatus('cards-status', 'Not quite. The right answer is highlighted.', 'bad');
        $('next').hidden = false;
        $('next').focus();
        return;
      }
      right++;
      progress();
      if (right >= gate.count) {
        setStatus('cards-status', 'Complete', 'good');
        return release();
      }
      setStatus('cards-status', 'Correct', 'good');
      setTimeout(ask, 700);
    };
  }

  $('next').addEventListener('click', ask, { signal });
  document.addEventListener('keydown', (event) => {
    const picked = Number(event.key) - 1;
    if (!choose || event.ctrlKey || event.metaKey || event.altKey || !(picked >= 0 && picked < $('choices').children.length)) return;
    event.preventDefault();
    choose(picked);
  }, { signal });
  ask();
}

function runTyping(gate, release, signal) {
  const input = $('typed');
  const passage = $('passage');
  const needed = `${gate.wpm} WPM with ${MIN_ACCURACY * 100}% of words right`;
  $('typing').hidden = false;
  $('typing-goal').textContent = `Type the passage at ${needed}. Press space after each word.`;
  let words = [];
  let typed = [];
  let spans = [];
  let startedAt = null;
  let live = null;
  signal.addEventListener('abort', () => clearInterval(live), { once: true });

  function mark() {
    const span = spans[typed.length];
    span.className = 'current';
    span.classList.toggle('off', !words[typed.length].startsWith(input.value));
  }

  function showLive() {
    const { wpm } = scoreTyping(words, typed, performance.now() - startedAt);
    $('typing-live').textContent = `${typed.length} of ${words.length} words, ${wpm} WPM`;
  }

  function begin() {
    words = makePassage();
    typed = [];
    startedAt = null;
    spans = words.map((word) => {
      const span = document.createElement('span');
      span.textContent = word;
      return span;
    });
    passage.replaceChildren(...spans.flatMap((span) => [span, ' ']));
    $('typing-live').textContent = 'The timer starts at your first key.';
    setStatus('typing-status', '');
    $('retry').hidden = true;
    input.value = '';
    input.disabled = false;
    input.focus();
    mark();
  }

  function finish() {
    clearInterval(live);
    live = null;
    input.disabled = true;
    const score = scoreTyping(words, typed, performance.now() - startedAt);
    const result = `${score.wpm} WPM, ${Math.round(score.accuracy * 100)}% of words right.`;
    $('typing-live').textContent = '';
    if (typingPassed(score, gate.wpm)) {
      setStatus('typing-status', `${result} Complete`, 'good');
      return release();
    }
    setStatus('typing-status', `${result} You need ${needed}.`, 'bad');
    $('retry').hidden = false;
    $('retry').focus();
  }

  function commit(word) {
    const i = typed.length;
    typed.push(word);
    spans[i].className = word === words[i] ? 'right' : 'wrong';
    if (typed.length === words.length) finish();
    else mark();
  }

  input.addEventListener('input', () => {
    startedAt ??= performance.now();
    live ??= setInterval(showLive, 500);
    const value = input.value;
    const space = value.search(/\s/);
    if (space === -1) {
      if (typed.length === words.length - 1 && value === words.at(-1)) {
        input.value = '';
        commit(value);
      } else {
        mark();
      }
      return;
    }
    input.value = value.slice(space + 1).trimStart();
    if (space > 0) commit(value.slice(0, space));
    else mark();
  }, { signal });
  for (const type of ['paste', 'drop']) input.addEventListener(type, (event) => event.preventDefault(), { signal });
  $('retry').addEventListener('click', begin, { signal });
  begin();
}

const CHALLENGES = { cards: runCards, typing: runTyping };

function timerEnd(timer, gate) {
  return timer && sameGate(timer.gate, gate) ? timer : { gate, end: Date.now() + gate.seconds * 1000 };
}

function unfinished(gate, completed) {
  return gate && (!completed || !sameGate(gate, completed)) ? gate : undefined;
}

function start() {
  const target = readTarget();
  if (!target) {
    $('count').hidden = false;
    $('count').textContent = 'Nothing to open';
    return;
  }

  let revision = 0;
  let stage;
  let originalSite;
  const completedSites = [];
  let completedSearch;
  let siteTimer;
  let searchTimer;
  let blockShown = false;
  const arrival = takeRedirectPass(target);

  function clearStage() {
    stage?.controller.abort();
    stage = undefined;
    for (const id of ['count', 'note', 'cards', 'typing']) $(id).hidden = true;
  }

  function failed(error) {
    console.error(error);
    clearStage();
    showNote('Refresh Delay could not open this page. Reload to try again.');
  }

  function refresh() {
    if (blockShown) return;
    const check = ++revision;
    update(check).catch((error) => {
      if (check === revision) failed(error);
    });
  }

  async function update(check) {
    const [settings, pass] = await Promise.all([loadGateSettings(), arrival]);
    if (check !== revision) return;
    const plan = gatesFor(settings, target);
    if (originalSite === undefined) {
      originalSite = plan.site?.gate ?? null;
      if (pass?.gates.site && plan.site && pass.regex === ruleRegex(plan.site) && sameGate(pass.gates.site, originalSite)) {
        completedSites.push(originalSite);
      }
      if (pass?.gates.search && pass.url && sameSearchDestination(new URL(pass.url), target)) {
        completedSearch = pass.gates.search;
      }
    }
    $('domain').textContent = plan.site ? ruleDomain(plan.site) : target.hostname;
    const searchTerm = $('search-term');
    searchTerm.hidden = !plan.search;
    searchTerm.textContent = plan.search ? 'Matched search term “' + plan.search.term + '”' : '';
    document.title = 'Waiting for ' + $('domain').textContent;

    const site = plan.paused ? undefined : [originalSite, plan.siteGate].find((gate) =>
      gate && !completedSites.some((done) => sameGate(done, gate) ||
        (done.kind === 'timer' && gate.kind === 'timer' && done.seconds >= gate.seconds))
    );
    const search = unfinished(plan.searchGate, completedSearch);
    if (search?.kind === 'block') {
      blockShown = true;
      clearStage();
      document.title = 'Search blocked';
      $('count').textContent = 'Search blocked';
      $('count').hidden = false;
      return;
    }

    if (site && site.kind !== 'timer') {
      if (stage?.challenge && sameGate(stage.challenge, site)) return;
      clearStage();
      const controller = new AbortController();
      stage = { controller, challenge: site };
      await CHALLENGES[site.kind](site, () => {
        completedSites.push(site);
        clearStage();
        refresh();
      }, controller.signal);
      return;
    }

    clearStage();
    if (site || search) {
      siteTimer = site && timerEnd(siteTimer, site);
      searchTimer = search && timerEnd(searchTimer, search);
      const end = Math.max(siteTimer?.end ?? 0, searchTimer?.end ?? 0);
      const controller = new AbortController();
      stage = { controller };
      runTimer(end, () => {
        if (site) completedSites.push(site);
        completedSearch = search ?? completedSearch;
        clearStage();
        refresh();
      }, controller.signal);
      return;
    }

    if (document.hidden) return whenVisible(refresh);
    await grantPass(target, plan, pass ? (pass.redirects ?? 0) + 1 : 0);
    if (check !== revision) return;
    if (document.hidden) return whenVisible(refresh);
    location.replace(target.href);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.rules || changes.pauses || changes.searchRules)) refresh();
  });
  refresh();
}

start();
