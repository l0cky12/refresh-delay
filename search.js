const PRIORITY = { siteRedirect: 1, sitePass: 2, searchRedirect: 3, exactPass: 4 };

const SEARCH_PARAMS = new Set([
  'q', 'query', 'search', 'search_query', 'keyword', 'keywords', 'p', 'text', 'wd',
  'word', 'search_term', 'searchterm', 'searchtext', 'term', 'kw', '_nkw',
]);

function normalizeTerm(text) {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseSearchRules(raw) {
  if (!Array.isArray(raw)) return [];
  const rules = [];
  for (const entry of raw) {
    if (typeof entry?.id !== 'string' || typeof entry.term !== 'string') continue;
    const term = normalizeTerm(entry.term);
    const gate = entry.gate;
    if (!term) continue;
    if (gate?.kind === 'block') rules.push({ id: entry.id, term, gate: { kind: 'block' } });
    if (gate?.kind === 'timer' && GATES.timer.valid(gate)) {
      rules.push({ id: entry.id, term, gate: { kind: 'timer', seconds: gate.seconds } });
    }
  }
  return rules;
}

async function loadSearchRules() {
  const { searchRules } = await chrome.storage.local.get('searchRules');
  return parseSearchRules(searchRules);
}

function searchValues(url) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return [];
  const fragment = url.hash.slice(1);
  const queryStart = fragment.indexOf('?');
  const firstParam = fragment.search(/[=&]/);
  const fragmentQuery = queryStart !== -1 && (firstParam === -1 || queryStart < firstParam) ?
    fragment.slice(queryStart + 1) : fragment;
  const fragmentParams = new URLSearchParams(fragmentQuery);
  const values = [];
  for (const params of [url.searchParams, fragmentParams]) {
    for (const [key, value] of params) {
      if (SEARCH_PARAMS.has(key.toLowerCase())) {
        const term = normalizeTerm(value);
        if (term) values.push(term);
      }
    }
  }
  return values;
}

function sameSearchValues(a, b) {
  const before = searchValues(a);
  const after = searchValues(b);
  return before.length === after.length && before.every((term, index) => term === after[index]);
}

function sameSearchDestination(previous, target) {
  const host = (url) => normalizeHost(url.hostname).replace(/^www\./, '');
  return host(previous) === host(target) && sameSearchValues(previous, target);
}

function pickSearchRule(rules, url) {
  if (!rules.length) return null;
  const values = searchValues(url);
  let winner = null;
  for (const rule of rules) {
    if (!values.some((value) => value.includes(rule.term))) continue;
    if (rule.gate.kind === 'block') return rule;
    if (winner === null || rule.gate.seconds > winner.gate.seconds) winner = rule;
  }
  return winner;
}

async function loadGateSettings() {
  const { rules, pauses, searchRules } = await chrome.storage.local.get(['rules', 'pauses', 'searchRules']);
  return { rules: parseRules(rules), pauses: parsePauses(pauses), searchRules: parseSearchRules(searchRules) };
}

function gatesFor(settings, url) {
  const site = pickRule(settings.rules, url.hostname, url.pathname);
  const search = pickSearchRule(settings.searchRules, url);
  const paused = pausedUntil(settings.pauses, url.hostname, Date.now()) !== null;
  return {
    site,
    search,
    paused,
    siteGate: paused ? undefined : site?.gate,
    searchGate: search?.gate,
  };
}

function passCovers(pass, url, { site, siteGate, searchGate }) {
  const exactRequired = Boolean(searchGate);
  if (!pass || searchGate?.kind === 'block' || (exactRequired && pass.url === undefined)) return false;
  if (pass.url !== undefined && pass.url !== url.href) return false;
  if (siteGate && pass.regex && pass.regex !== ruleRegex(site)) return false;
  if (!pass.gates) return !exactRequired;
  return (!siteGate || sameGate(siteGate, pass.gates.site ?? {})) &&
    (!searchGate || sameGate(searchGate, pass.gates.search ?? {}));
}
