let rules = [];
let pauses = {};
let lastPath = location.pathname;
let lastSearch = location.search;

function isListed() {
  return pickRule(rules, location.hostname, location.pathname) !== null;
}

function isGated() {
  return isListed() && pausedUntil(pauses, location.hostname, Date.now()) === null;
}

function hold() {
  window.stop();
  location.replace(waitPageUrl(location.href));
}

function onSoftNavigation(event) {
  const restart =
    location.pathname !== lastPath || (location.search !== lastSearch && event.navigationType !== 'replace');
  lastPath = location.pathname;
  lastSearch = location.search;
  if (restart && isGated()) hold();
}

async function start() {
  [rules, pauses] = await Promise.all([loadRules(), loadPauses()]);
  if (isListed() && !(await chrome.runtime.sendMessage('arrive')) && isGated()) hold();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.rules) loadRules().then((loaded) => (rules = loaded));
  if (changes.pauses) pauses = parsePauses(changes.pauses.newValue);
});
window.navigation?.addEventListener('currententrychange', onSoftNavigation);
window.addEventListener('popstate', onSoftNavigation);
window.addEventListener('pageshow', (event) => {
  if (event.persisted && isGated()) hold();
});
start();
