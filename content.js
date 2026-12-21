let settings;
let ready = false;
let holding = false;
let lastUrl = new URL(location.href);
const pendingSearches = new Map();
let restartOnArrival = false;
let settingsVersion = 0;
let reveal;

function conceal() {
  if (reveal) return;
  let root;
  let display;
  let priority;
  const hideRoot = () => {
    if (!document.documentElement?.style || document.documentElement === root) return;
    root = document.documentElement;
    display = root.style.getPropertyValue('display');
    priority = root.style.getPropertyPriority('display');
    root.style.setProperty('display', 'none', 'important');
  };
  const observer = new MutationObserver(hideRoot);
  observer.observe(document, { childList: true });
  hideRoot();
  reveal = () => {
    observer.disconnect();
    if (root?.style.getPropertyValue('display') === 'none' && root.style.getPropertyPriority('display') === 'important') {
      root.style.setProperty('display', display, priority);
    }
    reveal = undefined;
  };
}

function hold(url) {
  if (holding) return;
  holding = true;
  conceal();
  window.stop();
  location.replace(waitPageUrl(url.href));
}

function rememberSearch(url) {
  if (!searchValues(url).length) return false;
  pendingSearches.set(url.href, url);
  conceal();
  return true;
}

function onSoftNavigation(event) {
  const url = new URL(location.href);
  const previous = lastUrl;
  if (url.href === previous.href) return;
  lastUrl = url;
  if (url.pathname === previous.pathname && (event.navigationType === 'replace' || url.search === previous.search)) {
    if (sameSearchValues(previous, url)) return;
  }
  if (!ready) {
    if (event.navigationType !== 'replace') restartOnArrival = true;
    rememberSearch(url);
    return;
  }
  const restartSite = url.pathname !== previous.pathname ||
    (url.search !== previous.search && event.navigationType !== 'replace');
  const { siteGate, searchGate } = gatesFor(settings, url);
  if (searchGate || (restartSite && siteGate)) hold(url);
}

function readPass() {
  return chrome.runtime.sendMessage('arrive').catch(() => null);
}

async function start() {
  const arrived = lastUrl;
  const arriving = rememberSearch(arrived) ? readPass() : undefined;
  while (!settings) {
    const version = settingsVersion;
    const snapshot = await loadGateSettings();
    if (settingsVersion === version) settings = snapshot;
  }

  const initial = gatesFor(settings, arrived);
  const pass = !initial.siteGate && !initial.searchGate ? null : await (arriving ?? readPass());

  const url = new URL(location.href);
  for (const candidate of pendingSearches.values()) {
    const plan = gatesFor(settings, candidate);
    if (plan.searchGate && (candidate.href !== arrived.href || !passCovers(pass, candidate, plan))) {
      return hold(candidate);
    }
  }
  pendingSearches.clear();

  const plan = gatesFor(settings, url);
  ready = true;
  if (plan.siteGate || plan.searchGate) {
    if (restartOnArrival || !passCovers(pass, arrived, plan)) return hold(url);
  }
  reveal?.();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(changes.rules || changes.pauses || changes.searchRules)) return;
  settingsVersion++;
  if (!settings) return;
  const url = new URL(location.href);
  if (changes.rules) settings.rules = parseRules(changes.rules.newValue);
  if (changes.pauses) settings.pauses = parsePauses(changes.pauses.newValue);
  if (changes.searchRules) {
    const before = pickSearchRule(settings.searchRules, url);
    settings.searchRules = parseSearchRules(changes.searchRules.newValue);
    const after = pickSearchRule(settings.searchRules, url);
    if (ready && after && (!before || !sameGate(before.gate, after.gate))) hold(url);
  }
});

window.navigation?.addEventListener('currententrychange', onSoftNavigation);
window.addEventListener('popstate', onSoftNavigation);
window.addEventListener('hashchange', onSoftNavigation);
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  const url = new URL(location.href);
  if (!ready) {
    restartOnArrival = true;
    rememberSearch(url);
    return;
  }
  const { siteGate, searchGate } = gatesFor(settings, url);
  if (siteGate || searchGate) hold(url);
});

start().catch((error) => {
  console.error(error);
  const pending = pendingSearches.values().next().value;
  if (pending) hold(pending);
});
