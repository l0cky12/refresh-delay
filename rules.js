function ruleDomain(rule) {
  return rule.domain.toLowerCase().replace(/\.+$/, '').replace(/^www\./, '');
}

function rulePath(rule) {
  const path = (rule.path || '').replace(/\/+$/, '');
  return path === '' ? null : path;
}

function normalizeHost(host) {
  return host.toLowerCase().replace(/\.+$/, '');
}

function onDomain(host, domain) {
  return host === domain || host.endsWith('.' + domain);
}

function matchesRule(rule, host, path) {
  if (!onDomain(host, ruleDomain(rule))) return false;
  const prefix = rulePath(rule);
  return prefix === null || path === prefix || path.startsWith(prefix + '/');
}

function rank(rule) {
  const prefix = rulePath(rule);
  return prefix === null ? [0, 0, ruleDomain(rule).length] : [1, prefix.length, 0];
}

function outranks(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

function pickRule(rules, host, path) {
  host = normalizeHost(host);
  let winner = null;
  let winnerRank = null;
  for (const rule of rules) {
    if (!matchesRule(rule, host, path)) continue;
    const r = rank(rule);
    if (winner === null || outranks(r, winnerRank)) {
      winner = rule;
      winnerRank = r;
    }
  }
  return winner;
}

function formatRemaining(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

function spell(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [h && `${h} hr`, m && `${m} min`, s && `${s} sec`].filter(Boolean).join(' ');
}

const inRange = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

const GATES = {
  timer: {
    valid: (gate) => inRange(gate.seconds, 1, Number.MAX_SAFE_INTEGER),
    label: (gate) => `a ${spell(gate.seconds)} countdown`,
    badge: (gate) => spell(gate.seconds),
  },
  cards: {
    limits: [1, 20],
    valid: (gate) => inRange(gate.count, ...GATES.cards.limits),
    label: (gate) => (gate.count === 1 ? '1 flashcard' : `${gate.count} flashcards`),
    badge: (gate) => (gate.count === 1 ? '1 card' : `${gate.count} cards`),
  },
  typing: {
    limits: [10, 200],
    valid: (gate) => inRange(gate.wpm, ...GATES.typing.limits),
    label: (gate) => `a ${gate.wpm} WPM typing test`,
    badge: (gate) => `${gate.wpm} WPM`,
  },
};

function gateLabel(gate) {
  return GATES[gate.kind].label(gate);
}

function gateBadge(gate) {
  return GATES[gate.kind].badge(gate);
}

function sameGate(a, b) {
  return a.kind === b.kind && a.seconds === b.seconds && a.count === b.count && a.wpm === b.wpm;
}

function parseRule(raw) {
  if (typeof raw?.domain !== 'string' || !(raw.path == null || typeof raw.path === 'string')) return null;
  const gate = raw.gate ?? { kind: 'timer', seconds: raw.seconds };
  if (!Object.hasOwn(GATES, gate?.kind) || !GATES[gate.kind].valid(gate)) return null;
  return { id: raw.id, domain: raw.domain, path: raw.path ?? null, gate };
}

function parseRules(raw) {
  return Array.isArray(raw) ? raw.map(parseRule).filter(Boolean) : [];
}

function escapeRegex(text) {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

function ruleRegex(rule) {
  const prefix = rulePath(rule);
  const host = `^https?://([^/?#@]*@)?([^/?#@]*\\.)?${escapeRegex(ruleDomain(rule))}\\.?(:\\d+)?`;
  return prefix === null ? `${host}/.*$` : `${host}${escapeRegex(prefix)}([/?].*)?$`;
}

async function loadRules() {
  try {
    const { rules } = await chrome.storage.local.get('rules');
    return parseRules(rules);
  } catch {
    return [];
  }
}

const PAUSE_MINUTES = [10, 30, 60, 180];

function parsePauses(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([, end]) => Number.isFinite(end)));
}

function pausedUntil(pauses, host, now) {
  host = normalizeHost(host);
  let latest = null;
  for (const [domain, end] of Object.entries(pauses)) {
    if (end > now && onDomain(host, domain) && (latest === null || end > latest)) latest = end;
  }
  return latest;
}

function pauseExclusions(rule, pauses, now) {
  const domain = ruleDomain(rule);
  return Object.keys(pauses).filter(
    (d) => pausedUntil(pauses, d, now) !== null && (onDomain(d, domain) || onDomain(domain, d))
  );
}

async function loadPauses() {
  try {
    const { pauses } = await chrome.storage.local.get('pauses');
    return parsePauses(pauses);
  } catch {
    return {};
  }
}

// The popup and the rules page can both write; the lock is shared by every page of the extension.
function updatePauses(change) {
  return navigator.locks.request('pauses', async () => {
    const pauses = await loadPauses();
    change(pauses);
    await chrome.storage.local.set({ pauses });
  });
}

function pauseSite(domain, minutes) {
  return updatePauses((pauses) => (pauses[domain] = Date.now() + minutes * 60_000));
}

function unpauseSite(host) {
  host = normalizeHost(host);
  return updatePauses((pauses) => {
    for (const domain of Object.keys(pauses)) if (onDomain(host, domain)) delete pauses[domain];
  });
}

function waitPageUrl(target) {
  return `${chrome.runtime.getURL('wait.html')}#${target}`;
}
