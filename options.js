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

const PRESETS = [30, 60, 300, 600, 1800, 3600];
const HUES = [20, 145, 175, 210, 245, 275, 305, 340];
const ICONS = {
  timer: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  cards: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="14" height="14" rx="2"/><path d="M7 3h12a2 2 0 0 1 2 2v12"/></svg>',
  typing: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8"/></svg>',
  edit: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  trash: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>',
};

const form = document.getElementById('form');
const formTitle = document.getElementById('form-title');
const domainInput = document.getElementById('domain');
const pathInput = document.getElementById('path');
const durationInput = document.getElementById('duration');
const domainError = document.getElementById('domain-error');
const durationError = document.getElementById('duration-error');
const cardsInput = document.getElementById('cards-count');
const cardsError = document.getElementById('cards-error');
const cardsHelp = document.getElementById('cards-help');
const wpmInput = document.getElementById('typing-wpm');
const wpmError = document.getElementById('typing-error');
const deckStatus = document.getElementById('deck-status');
const deckError = document.getElementById('deck-error');
const deckFile = document.getElementById('deck-file');
const deckClear = document.getElementById('deck-clear');
const presets = document.getElementById('presets');
const preview = document.getElementById('preview');
const submitButton = document.getElementById('submit');
const cancelButton = document.getElementById('cancel');
const list = document.getElementById('rules');
const count = document.getElementById('count');
const toast = document.getElementById('toast');
const toastText = document.getElementById('toast-text');
const announcer = document.getElementById('announce');

const wholeNumber = (text) => (/^\d+$/.test(text.trim()) ? Number(text) : null);
const range = (kind) => GATES[kind].limits.join(' to ');

const GATE_FIELDS = {
  timer: {
    input: durationInput,
    error: durationError,
    message: DURATION_ERROR,
    hint: 'Type a delay like 45s, 10m or 1h, or pick one.',
    read: () => ({ kind: 'timer', seconds: parseDuration(durationInput.value) }),
    fill: (gate) => (durationInput.value = formatDuration(gate.seconds)),
  },
  cards: {
    input: cardsInput,
    error: cardsError,
    message: `Enter a number from ${range('cards')}`,
    hint: `Enter how many questions you must get right, from ${range('cards')}.`,
    read: () => ({ kind: 'cards', count: wholeNumber(cardsInput.value) }),
    fill: (gate) => (cardsInput.value = gate.count),
  },
  typing: {
    input: wpmInput,
    error: wpmError,
    message: `Enter a speed from ${range('typing')}`,
    hint: `Enter a typing speed from ${range('typing')} words per minute.`,
    read: () => ({ kind: 'typing', wpm: wholeNumber(wpmInput.value) }),
    fill: (gate) => (wpmInput.value = gate.wpm),
  },
};

let editingId = null;
let current = [];
let pauses = {};
let deck = null;
let removed = [];
let toastTimer = null;

function describe(rule) {
  return `${rule.domain}${rule.path ?? ''}`;
}

function sameTarget(a, b) {
  return a.domain === b.domain && (a.path ?? null) === (b.path ?? null);
}

function announce(text) {
  announcer.textContent = '';
  setTimeout(() => {
    announcer.textContent = text;
  }, 50);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconButton(icon, label, onClick, className = '') {
  const b = el('button', `icon-btn ${className}`);
  b.type = 'button';
  b.title = label;
  b.dataset.key = className;
  b.setAttribute('aria-label', label);
  b.innerHTML = ICONS[icon];
  b.addEventListener('click', onClick);
  return b;
}

function showError(input, output, text) {
  output.textContent = text;
  input.setAttribute('aria-invalid', String(Boolean(text)));
  if (text) input.focus();
}

function clearErrors() {
  showError(domainInput, domainError, '');
  for (const field of Object.values(GATE_FIELDS)) showError(field.input, field.error, '');
}

function gateKind() {
  return form.elements.gate.value;
}

function readGate() {
  const gate = GATE_FIELDS[gateKind()].read();
  return GATES[gate.kind].valid(gate) ? gate : null;
}

function showGateFields() {
  for (const field of form.querySelectorAll('[data-gate]')) field.hidden = field.dataset.gate !== gateKind();
}

function updatePreview() {
  const seconds = parseDuration(durationInput.value);
  for (const chip of presets.children) chip.setAttribute('aria-pressed', String(Number(chip.value) === seconds));
  const gate = readGate();
  const target = parseTarget(domainInput.value, pathInput.value);
  const existing = target && current.find((r) => r.id !== editingId && sameTarget(r, target));
  if (gate === null) {
    preview.textContent = GATE_FIELDS[gateKind()].hint;
  } else if (!target) {
    preview.textContent = 'Enter a website to see what this rule does.';
  } else {
    const site = el('strong', '', describe(target));
    const label = el('strong', '', gateLabel(gate));
    const was = existing && el('strong', '', gateLabel(existing.gate));
    if (existing && editingId) preview.replaceChildren(site, ' already has its own rule (', was, ').');
    else if (existing && sameGate(existing.gate, gate)) preview.replaceChildren(site, ' already has ', label, '. Nothing to change.');
    else if (existing) preview.replaceChildren(site, ' has ', was, ' now. This changes it to ', label, '.');
    else preview.replaceChildren(site, ' will show ', label, ' before it loads.');
  }
  if (!editingId) submitButton.textContent = existing ? 'Update rule' : 'Add rule';
}

function setEditing(rule) {
  editingId = rule?.id ?? null;
  form.classList.toggle('editing', Boolean(rule));
  formTitle.textContent = rule ? `Edit ${rule.domain}` : 'Add a rule';
  submitButton.textContent = rule ? 'Save changes' : 'Add rule';
  cancelButton.hidden = !rule;
}

function resetForm() {
  setEditing(null);
  form.reset();
  showGateFields();
  clearErrors();
  updatePreview();
  render(current);
}

function startEdit(rule) {
  setEditing(rule);
  domainInput.value = rule.domain;
  pathInput.value = rule.path ?? '';
  form.elements.gate.value = rule.gate.kind;
  const field = GATE_FIELDS[rule.gate.kind];
  field.fill(rule.gate);
  showGateFields();
  clearErrors();
  updatePreview();
  render(current);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  form.scrollIntoView({ behavior: reduceMotion ? 'instant' : 'smooth', block: 'nearest' });
  field.input.focus({ preventScroll: true });
  field.input.select();
}

function hue(domain) {
  let h = 0;
  for (const c of domain) h = Math.imul(h ^ c.charCodeAt(0), 2654435761) >>> 0;
  return HUES[h >>> 29];
}

function armToastTimer() {
  clearTimeout(toastTimer);
  if (toast.hidden || toast.matches(':hover') || toast.contains(document.activeElement)) return;
  toastTimer = setTimeout(hideToast, 6000);
}

function hideToast() {
  clearTimeout(toastTimer);
  toast.hidden = true;
  removed = [];
}

function rowButton(id, key) {
  return list.querySelector(`[data-id="${CSS.escape(id)}"] [data-key="${key}"]`);
}

async function refresh() {
  const rules = await loadRules();
  render(rules);
  return rules;
}

async function remove(rule) {
  if (editingId === rule.id) resetForm();
  let index = -1;
  let stored = null;
  await updateRules((all) => {
    index = all.findIndex((r) => r.id === rule.id);
    stored = index === -1 ? null : all.splice(index, 1)[0];
  });
  if (!stored) return;
  removed.push({ rule: stored, index });
  toastText.textContent =
    removed.length === 1 ? `Removed ${describe(stored)}` : `Removed ${removed.length} rules`;
  toast.hidden = false;
  armToastTimer();
  announce(`${toastText.textContent}. Press Control+Z to undo.`);
  const rules = await refresh();
  const next = rules[Math.min(index, rules.length - 1)];
  (next ? rowButton(next.id, 'danger') : document.getElementById('empty-title')).focus();
}

async function undoRemove() {
  const batch = removed;
  hideToast();
  if (!batch.length) return;
  let restored = [];
  await updateRules((all) => {
    restored = [];
    for (const { rule, index } of batch.toReversed()) {
      if (all.some((r) => sameTarget(r, rule))) continue;
      all.splice(Math.min(index, all.length), 0, rule);
      restored.unshift(rule);
    }
  });
  await refresh();
  if (!restored.length) {
    domainInput.focus();
    return announce('Nothing to restore. Those sites already have rules.');
  }
  rowButton(restored[0].id, 'edit')?.focus();
  announce(restored.length === 1 ? `Restored ${describe(restored[0])}` : `Restored ${restored.length} rules`);
}

function miniButton(text, label, key, onClick) {
  const b = el('button', 'mini', text);
  b.type = 'button';
  b.dataset.key = key;
  b.setAttribute('aria-label', label);
  b.addEventListener('click', onClick);
  return b;
}

function pauseControls(rule) {
  const domain = ruleDomain(rule);
  const status = el('div', 'pause-status');
  status.hidden = true;
  status.append(
    el('span', 'pause-left'),
    miniButton('Unpause now', `Unpause ${describe(rule)}`, 'unpause', () => unpauseSite(domain))
  );
  const choices = el('div', 'pause-choices');
  choices.append(
    el('span', 'pause-label', 'Pause for'),
    ...PAUSE_MINUTES.map((minutes) =>
      miniButton(formatDuration(minutes * 60), `Pause ${describe(rule)} for ${spell(minutes * 60)}`, String(minutes), () => pauseSite(domain, minutes))
    )
  );
  const box = el('div', 'pause');
  box.append(status, choices);
  return box;
}

function showPauses() {
  const now = Date.now();
  for (const li of list.children) {
    const until = pausedUntil(pauses, li.dataset.domain, now);
    li.querySelector('.pause-status').hidden = until === null;
    if (until !== null) li.querySelector('.pause-left').textContent = `Paused · ${spell(Math.ceil((until - now) / 60000) * 60)} left`;
  }
}

function ruleRow(rule) {
  const li = el('li', rule.id === editingId ? 'rule editing' : 'rule');
  li.dataset.id = rule.id;
  li.dataset.domain = ruleDomain(rule);
  const mono = el('div', 'mono', rule.domain[0]);
  mono.style.setProperty('--hue', hue(rule.domain));
  mono.setAttribute('aria-hidden', 'true');

  const site = el('div', 'site');
  const scope = el('div', 'scope');
  if (rule.path) scope.append(el('code', '', rule.path), ' and its subpages');
  else scope.textContent = 'Whole site';
  site.append(el('div', 'domain', rule.domain), scope, pauseControls(rule));

  const delay = el('span', 'delay');
  delay.innerHTML = ICONS[rule.gate.kind];
  delay.append(gateBadge(rule.gate));

  const actions = el('div', 'row-actions');
  actions.append(
    iconButton('edit', `Edit ${describe(rule)}${rule.path ? '' : ', whole site'}`, () => startEdit(rule), 'edit'),
    iconButton('trash', `Delete ${describe(rule)}${rule.path ? '' : ', whole site'}`, () => remove(rule), 'danger')
  );
  const meta = el('div', 'meta');
  meta.append(delay, actions);
  li.append(mono, site, meta);
  return li;
}

function render(rules) {
  current = rules;
  if (editingId && !rules.some((r) => r.id === editingId)) setEditing(null);
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const keep = focused && [focused.closest('.rule').dataset.id, focused.dataset.key];
  list.replaceChildren(...rules.map(ruleRow));
  if (keep) rowButton(...keep)?.focus();
  showPauses();
  document.getElementById('empty').hidden = rules.length > 0;
  count.textContent = rules.length === 0 ? '' : rules.length === 1 ? '1 rule' : `${rules.length} rules`;
  updatePreview();
}

presets.append(
  ...PRESETS.map((seconds) => {
    const chip = el('button', 'chip', formatDuration(seconds));
    chip.type = 'button';
    chip.value = seconds;
    chip.addEventListener('click', () => {
      durationInput.value = formatDuration(seconds);
      showError(durationInput, durationError, '');
      updatePreview();
    });
    return chip;
  })
);

form.addEventListener('input', (event) => {
  if (event.target === domainInput || event.target === pathInput) showError(domainInput, domainError, '');
  if (event.target.name === 'gate') showGateFields();
  for (const field of Object.values(GATE_FIELDS)) if (event.target === field.input) showError(field.input, field.error, '');
  updatePreview();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearErrors();
  const target = parseTarget(domainInput.value, pathInput.value);
  if (!target) return showError(domainInput, domainError, DOMAIN_ERROR);
  const gate = readGate();
  const field = GATE_FIELDS[gateKind()];
  if (gate === null) return showError(field.input, field.error, field.message);
  if (gate.kind === 'cards' && !canQuiz(deck?.cards)) return showError(field.input, field.error, 'Import a flashcard deck below first');
  const id = editingId;
  if (id && current.some((r) => r.id !== id && sameTarget(r, target))) {
    return showError(domainInput, domainError, 'Another rule already covers this site and path');
  }
  await updateRules((rules) => {
    const rule = rules.find((r) => r.id === id);
    if (rule) Object.assign(rule, target, { gate });
    else if (!id) upsertRule(rules, target, gate);
  });
  announce(`Saved ${describe(target)}, shows ${gateLabel(gate)}`);
  if (editingId !== id) return;
  resetForm();
  domainInput.focus();
});

function cancelEdit() {
  resetForm();
  domainInput.focus();
}

cancelButton.addEventListener('click', cancelEdit);
form.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && editingId) cancelEdit();
});

document.getElementById('undo').addEventListener('click', undoRemove);
document.addEventListener('keydown', (event) => {
  const undoKey = (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z';
  if (!undoKey || !removed.length || event.target instanceof HTMLInputElement) return;
  event.preventDefault();
  undoRemove();
});
toast.addEventListener('mouseenter', () => clearTimeout(toastTimer));
toast.addEventListener('focusin', () => clearTimeout(toastTimer));
toast.addEventListener('mouseleave', armToastTimer);
toast.addEventListener('focusout', () => setTimeout(armToastTimer));

function renderDeck() {
  const size = deck?.cards.length ?? 0;
  deckStatus.textContent = deck ? `${size} cards from ${deck.name}` : 'No deck imported yet.';
  deckClear.hidden = !deck;
  cardsHelp.textContent = deck
    ? `Questions come from your ${size}-card deck, with up to ${CHOICES} choices each.`
    : 'Import a flashcard deck at the bottom of this page to use this.';
}

async function importDeck(file) {
  deckError.textContent = '';
  const cards = parseAnki(await file.text());
  if (!canQuiz(cards)) {
    deckError.textContent = `Found ${cards.length} cards in ${file.name}. A deck needs at least 2 cards with different answers.`;
    return;
  }
  try {
    await chrome.storage.local.set({ deck: { name: file.name, cards } });
  } catch {
    deckError.textContent = `${file.name} is too large to store. Try exporting fewer cards.`;
    return;
  }
  announce(`Imported ${cards.length} cards`);
}

document.getElementById('deck-import').addEventListener('click', () => deckFile.click());
deckFile.addEventListener('change', () => {
  const [file] = deckFile.files;
  deckFile.value = '';
  if (file) importDeck(file);
});
deckClear.addEventListener('click', async () => {
  await chrome.storage.local.remove('deck');
  deckError.textContent = '';
  announce('Removed the flashcard deck');
  document.getElementById('deck-import').focus();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.pauses) {
    pauses = parsePauses(changes.pauses.newValue);
    showPauses();
  }
  if (changes.rules) render(parseRules(changes.rules.newValue));
  if (changes.deck) {
    deck = changes.deck.newValue ?? null;
    renderDeck();
  }
});

document.getElementById('typing-help').textContent =
  `You type a ${PASSAGE_WORDS}-word passage, and at least ${MIN_ACCURACY * 100}% of the words must be right.`;
updatePreview();
renderDeck();
loadPauses().then((loaded) => {
  pauses = loaded;
  showPauses();
});
loadRules().then(render);
setInterval(showPauses, 1000);
chrome.storage.local.get('deck').then((stored) => {
  deck = stored.deck ?? null;
  renderDeck();
});
