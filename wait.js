const $ = (id) => document.getElementById(id);
const PASS_MS = 60_000;

// The wait page grants the pass itself: an unpacked extension can keep running an older
// service worker after its files change, and that worker may not recognize the rule.
async function grantPass(rule) {
  const { id: tabId } = await chrome.tabs.getCurrent();
  const regex = ruleRegex(rule);
  await chrome.storage.session.set({ [`pass:${tabId}`]: { until: Date.now() + PASS_MS, regex } });
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [tabId],
    addRules: [
      {
        id: tabId,
        priority: 2,
        action: { type: 'allow' },
        condition: { tabIds: [tabId], regexFilter: regex, isUrlFilterCaseSensitive: true, resourceTypes: ['main_frame'] },
      },
    ],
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

function runTimer(gate, release) {
  const count = $('count');
  count.hidden = false;
  const end = Date.now() + gate.seconds * 1000;
  const timer = setInterval(tick, 250);
  function tick() {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    count.textContent = formatRemaining(left);
    if (left > 0) return;
    clearInterval(timer);
    release();
  }
  tick();
}

async function runCards(gate, release) {
  const { deck } = await chrome.storage.local.get('deck');
  const cards = deck?.cards;
  if (!canQuiz(cards)) {
    showNote(`No flashcard deck is imported, so this is a ${spell(FALLBACK_SECONDS)} countdown instead. Import one on the rules page.`);
    return runTimer({ kind: 'timer', seconds: FALLBACK_SECONDS }, release);
  }
  $('cards').hidden = false;
  let queue = [];
  let right = 0;
  let choose = null;

  const progress = () => {
    $('cards-progress').textContent = `${right} of ${gate.count} answered correctly`;
  };

  function ask() {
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
      button.addEventListener('click', () => choose?.(i));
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
        setStatus('cards-status', 'Correct. Opening the site…', 'good');
        return release();
      }
      setStatus('cards-status', 'Correct', 'good');
      setTimeout(ask, 700);
    };
  }

  $('next').addEventListener('click', ask);
  document.addEventListener('keydown', (event) => {
    const picked = Number(event.key) - 1;
    if (!choose || event.ctrlKey || event.metaKey || event.altKey || !(picked >= 0 && picked < $('choices').children.length)) return;
    event.preventDefault();
    choose(picked);
  });
  ask();
}

function runTyping(gate, release) {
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
      setStatus('typing-status', `${result} Opening the site…`, 'good');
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
  });
  for (const type of ['paste', 'drop']) input.addEventListener(type, (event) => event.preventDefault());
  $('retry').addEventListener('click', begin);
  begin();
}

const GATE_VIEWS = { timer: runTimer, cards: runCards, typing: runTyping };

async function start() {
  const target = readTarget();
  if (!target) {
    $('count').hidden = false;
    $('count').textContent = 'Nothing to open';
    return;
  }
  const [rules, pauses] = await Promise.all([loadRules(), loadPauses()]);
  const rule = pickRule(rules, target.hostname, target.pathname);
  $('domain').textContent = rule ? ruleDomain(rule) : target.hostname;
  document.title = `Waiting for ${$('domain').textContent}`;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    whenVisible(async () => {
      if (rule) await grantPass(rule);
      location.replace(target.href);
    });
  };
  const gate = rule?.gate ?? { kind: 'timer', seconds: 0 };
  let started = false;
  const startGate = () => {
    if (started) return;
    started = true;
    GATE_VIEWS[gate.kind](gate, release);
  };
  const isPaused = (current) => pausedUntil(current, target.hostname, Date.now()) !== null;
  const releaseIfStillPaused = () =>
    whenVisible(async () => {
      const paused = isPaused(await loadPauses());
      if (document.hidden) releaseIfStillPaused();
      else if (paused) release();
      else startGate();
    });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.pauses && isPaused(parsePauses(changes.pauses.newValue))) releaseIfStillPaused();
  });
  if (isPaused(pauses)) releaseIfStillPaused();
  else startGate();
}

start();
