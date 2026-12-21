const DURATION_UNITS = new Map([
  ['', 1],
  ['s', 1],
  ['sec', 1],
  ['m', 60],
  ['min', 60],
  ['h', 3600],
  ['hr', 3600],
]);

function parseDuration(input) {
  const match = /^(\d+)([a-z]*)$/i.exec(String(input).trim());
  if (!match) return null;
  const unit = DURATION_UNITS.get(match[2].toLowerCase());
  if (unit === undefined) return null;
  const seconds = Number(match[1]) * unit;
  return Number.isSafeInteger(seconds) && seconds >= 1 ? seconds : null;
}

function formatDuration(seconds) {
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

function normalizePath(path) {
  const trimmed = path.trim();
  if (!trimmed) return null;
  const pathname = new URL(trimmed.startsWith('/') ? trimmed : `/${trimmed}`, 'http://x').pathname;
  return pathname.replace(/\/+$/, '') || null;
}

function parseTarget(domainInput, pathInput = '') {
  const raw = domainInput.trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    return null;
  }
  const domain = url.hostname.replace(/\.+$/, '').replace(/^www\./, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return null;
  return { domain, path: normalizePath(pathInput) ?? normalizePath(url.pathname) };
}

function upsertRule(rules, target, gate) {
  const existing = rules.find((r) => r.domain === target.domain && (r.path ?? null) === target.path);
  if (existing) existing.gate = gate;
  else rules.push({ id: `r_${crypto.randomUUID().slice(0, 8)}`, ...target, gate });
}

let pendingWrite = Promise.resolve();

function updateRules(change) {
  pendingWrite = pendingWrite
    .catch(() => {})
    .then(async () => {
      const rules = parseRules((await chrome.storage.local.get('rules')).rules);
      change(rules);
      await chrome.storage.local.set({ rules });
    });
  return pendingWrite;
}

const DURATION_ERROR = 'Enter a duration, like 5s, 10m, or 1h';
const DOMAIN_ERROR = 'Enter a domain, like example.com';

const SECOND_LEVEL_LABELS = new Set(['ac', 'co', 'com', 'edu', 'go', 'gov', 'ne', 'net', 'or', 'org']);

function rootDomain(host) {
  const clean = host.toLowerCase().replace(/\.+$/, '').replace(/^www\./, '');
  if (/^[\d.]+$/.test(clean) || clean.includes(':')) return clean;
  const labels = clean.split('.');
  const keep = labels.length > 2 && labels.at(-1).length === 2 && SECOND_LEVEL_LABELS.has(labels.at(-2)) ? 3 : 2;
  return labels.slice(-keep).join('.');
}

const PRESETS = [30, 60, 300, 600, 1800, 3600];

const form = document.getElementById('form');
const domainInput = document.getElementById('domain');
const durationInput = document.getElementById('duration');
const domainError = document.getElementById('domain-error');
const durationError = document.getElementById('duration-error');
const presets = document.getElementById('presets');
const preview = document.getElementById('preview');
const submitButton = document.getElementById('submit');
const message = document.getElementById('message');
const ruleCount = document.getElementById('rule-count');
const allRules = document.getElementById('all-rules');
const announcer = document.getElementById('announce');

const pauseSection = document.getElementById('pause');
const pauseTitle = document.getElementById('pause-title');
const pauseChoices = document.getElementById('pause-presets');
const pauseStatus = document.getElementById('pause-status');
const pauseLeft = document.getElementById('pause-left');

let current = [];
let searchCount = 0;
let pauses = {};
let tabHost = null;

function sameTarget(a, b) {
  return a.domain === b.domain && (a.path ?? null) === (b.path ?? null);
}

function announce(text) {
  announcer.textContent = '';
  setTimeout(() => {
    announcer.textContent = text;
  }, 50);
}

function strong(text) {
  const node = document.createElement('strong');
  node.textContent = text;
  return node;
}

function showError(input, output, text) {
  output.textContent = text;
  input.setAttribute('aria-invalid', String(Boolean(text)));
  if (text) {
    input.focus();
    announce(text);
  }
}

function updatePreview() {
  const seconds = parseDuration(durationInput.value);
  for (const chip of presets.children) chip.setAttribute('aria-pressed', String(Number(chip.value) === seconds));
  const target = parseTarget(domainInput.value);
  const existing = target && current.find((r) => sameTarget(r, target));
  if (seconds === null) {
    preview.textContent = 'Type a delay like 45s, 10m or 1h, or pick one.';
  } else if (!target) {
    preview.textContent = 'Enter a website to see what this rule does.';
  } else {
    const site = strong(`${target.domain}${target.path ?? ''}`);
    const gate = { kind: 'timer', seconds };
    const label = strong(GATES.timer.label(gate));
    if (existing && sameGate(existing.gate, gate)) preview.replaceChildren(site, ' already has ', label, '. Nothing to change.');
    else if (existing) preview.replaceChildren(site, ' has ', strong(gateLabel(existing.gate)), ' now. This changes it to ', label, '.');
    else preview.replaceChildren(site, ' will show ', label, ' before it loads.');
  }
  submitButton.textContent = existing ? 'Update rule' : 'Add rule';
}

function pauseDomain() {
  const covering = current.map(ruleDomain).filter((domain) => tabHost !== null && onDomain(tabHost, domain));
  return covering.sort((a, b) => a.length - b.length)[0] ?? null;
}

function renderPause() {
  const domain = pauseDomain();
  pauseSection.hidden = domain === null;
  if (domain === null) return;
  pauseTitle.textContent = `Pause ${domain}`;
  const now = Date.now();
  const until = pausedUntil(pauses, tabHost, now);
  pauseStatus.hidden = until === null;
  if (until !== null) pauseLeft.textContent = `Paused · ${spell(Math.ceil((until - now) / 60000) * 60)} left`;
}

function render(rules) {
  current = rules;
  const total = rules.length + searchCount;
  ruleCount.textContent = total === 1 ? '1 rule' : `${total} rules`;
  updatePreview();
  renderPause();
}

presets.append(
  ...PRESETS.map((seconds) => {
    const chip = document.createElement('button');
    chip.className = 'chip';
    chip.type = 'button';
    chip.value = seconds;
    chip.textContent = formatDuration(seconds);
    chip.addEventListener('click', () => {
      durationInput.value = formatDuration(seconds);
      showError(durationInput, durationError, '');
      message.textContent = '';
      updatePreview();
    });
    return chip;
  })
);

pauseChoices.append(
  ...PAUSE_MINUTES.map((minutes) => {
    const chip = document.createElement('button');
    chip.className = 'chip';
    chip.type = 'button';
    chip.dataset.minutes = minutes;
    chip.textContent = formatDuration(minutes * 60);
    chip.setAttribute('aria-label', `Pause for ${spell(minutes * 60)}`);
    chip.addEventListener('click', () => pauseSite(pauseDomain(), minutes));
    return chip;
  })
);
document.getElementById('unpause').addEventListener('click', () => unpauseSite(tabHost));

form.addEventListener('input', (event) => {
  if (event.target === domainInput) showError(domainInput, domainError, '');
  if (event.target === durationInput) showError(durationInput, durationError, '');
  message.textContent = '';
  updatePreview();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  message.textContent = '';
  const target = parseTarget(domainInput.value);
  if (!target) return showError(domainInput, domainError, DOMAIN_ERROR);
  const seconds = parseDuration(durationInput.value);
  if (seconds === null) return showError(durationInput, durationError, DURATION_ERROR);
  await updateRules((rules) => upsertRule(rules, target, { kind: 'timer', seconds }));
  message.textContent = `Saved. ${target.domain}${target.path ?? ''} waits ${spell(seconds)}.`;
  announce(message.textContent);
});

allRules.addEventListener('click', (event) => {
  event.preventDefault();
  chrome.runtime.openOptionsPage();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.pauses) pauses = parsePauses(changes.pauses.newValue);
  if (changes.searchRules) searchCount = parseSearchRules(changes.searchRules.newValue).length;
  if (changes.rules || changes.searchRules) render(changes.rules ? parseRules(changes.rules.newValue) : current);
  else if (changes.pauses) renderPause();
});
setInterval(renderPause, 1000);

function siteUrl(tabUrl) {
  try {
    const url = new URL(tabUrl);
    return url.href.startsWith(chrome.runtime.getURL('wait.html')) ? new URL(url.hash.slice(1)) : url;
  } catch {
    return null;
  }
}

Promise.all([loadRules(), loadPauses(), loadSearchRules(), chrome.tabs.query({ active: true, currentWindow: true })]).then(([rules, loaded, searches, [tab]]) => {
  searchCount = searches.length;
  pauses = loaded;
  const url = siteUrl(tab?.url);
  if (url && (url.protocol === 'http:' || url.protocol === 'https:')) {
    domainInput.value = rootDomain(url.hostname);
    tabHost = normalizeHost(url.hostname);
  }
  const target = parseTarget(domainInput.value);
  const existing = target && rules.find((r) => sameTarget(r, target));
  if (existing?.gate.kind === 'timer') durationInput.value = formatDuration(existing.gate.seconds);
  render(rules);
  if (target) {
    durationInput.focus();
    durationInput.select();
  } else {
    domainInput.focus();
  }
});
