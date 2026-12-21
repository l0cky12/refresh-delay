importScripts('rules.js');

async function applyRedirects() {
  const [rules, pauses] = await Promise.all([loadRules(), loadPauses()]);
  const now = Date.now();
  const ends = Object.values(pauses).filter((end) => end > now);
  if (ends.length) chrome.alarms.create('pause', { when: Math.min(...ends) });
  else chrome.alarms.clear('pause');
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existing.map((r) => r.id),
    addRules: rules.map((rule, i) => {
      const excluded = pauseExclusions(rule, pauses, now);
      return {
        id: i + 1,
        priority: 1,
        action: { type: 'redirect', redirect: { regexSubstitution: waitPageUrl('\\0') } },
        condition: {
          regexFilter: ruleRegex(rule),
          isUrlFilterCaseSensitive: true,
          resourceTypes: ['main_frame'],
          ...(excluded.length && { excludedRequestDomains: excluded }),
        },
      };
    }),
  });
}

let syncing = Promise.resolve();

function syncRedirects() {
  syncing = syncing.then(applyRedirects, applyRedirects);
}

async function takePass(tabId, url) {
  const key = `pass:${tabId}`;
  const { [key]: pass } = await chrome.storage.session.get(key);
  await chrome.storage.session.remove(key);
  return pass !== undefined && Date.now() < pass.until && new RegExp(pass.regex).test(url);
}

function dropAllowRule(tabId) {
  return chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [tabId] });
}

function dropPass(tabId) {
  dropAllowRule(tabId);
  chrome.storage.session.remove(`pass:${tabId}`);
}

chrome.runtime.onInstalled.addListener(syncRedirects);
chrome.runtime.onStartup.addListener(syncRedirects);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.rules || changes.pauses)) syncRedirects();
});
chrome.alarms.onAlarm.addListener(syncRedirects);

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return false;
  if (message === 'arrive') {
    takePass(tabId, sender.url).then(respond);
    return true;
  }
  return false;
});

chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => {
  if (frameId === 0 && !url.startsWith(chrome.runtime.getURL(''))) dropAllowRule(tabId);
});

chrome.webNavigation.onErrorOccurred.addListener(({ tabId, frameId }) => {
  if (frameId === 0) dropPass(tabId);
});

chrome.tabs.onRemoved.addListener(dropPass);
