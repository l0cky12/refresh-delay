importScripts('rules.js', 'search.js');

function searchRegex(term, params = SEARCH_PARAMS, compact = false) {
  if (/[^\x20-\x7e]/.test(term)) return null;
  const value = [...term].map((char) => {
    if (char === ' ') return '(?:\\+|%20|%0[9abcd])+';
    if (compact && /[a-z0-9]/.test(char)) return char;
    const encoded = (c) => '%' + c.charCodeAt(0).toString(16);
    const forms = [encoded(char)];
    if (char >= 'a' && char <= 'z') forms.push(encoded(char.toUpperCase()));
    if (!'%&# +'.includes(char)) forms.unshift(escapeRegex(char));
    return '(?:' + forms.join('|') + ')';
  }).join('');
  const keys = [...params].join('|');
  const prefix = '(?:%[0-9a-f]{2}|[^%&#])*';
  return '^https?://[^?#]*\\?(?:[^&#]*&)*(?:' + keys + ')=' + prefix + value + '.*$';
}

async function searchRedirects(dnr, searchRules, siteCount) {
  const limit = (dnr.MAX_NUMBER_OF_REGEX_RULES ?? 1000) - siteCount;
  const redirects = [];
  async function add(regex) {
    if (!regex || redirects.length >= limit) return;
    if (regex.length >= 2048) return 'memoryLimitExceeded';
    try {
      const support = await dnr.isRegexSupported({ regex, isCaseSensitive: false, requireCapturing: true });
      if (!support.isSupported) return support.reason;
    } catch {
      return;
    }
    redirects.push({
      id: siteCount + redirects.length + 1,
      priority: PRIORITY.searchRedirect,
      action: { type: 'redirect', redirect: { regexSubstitution: waitPageUrl('\\0') } },
      condition: {
        regexFilter: regex,
        isUrlFilterCaseSensitive: false,
        requestMethods: ['get'],
        resourceTypes: ['main_frame'],
      },
    });
  }
  const keys = [...SEARCH_PARAMS];
  for (const term of new Set(searchRules.map((rule) => rule.term))) {
    if (redirects.length >= limit) break;
    if (term.length > 2048) continue;
    if (await add(searchRegex(term)) !== 'memoryLimitExceeded') continue;
    for (let i = 0; i < keys.length; i += 8) {
      const group = keys.slice(i, i + 8);
      if (await add(searchRegex(term, group)) === 'memoryLimitExceeded') {
        await add(searchRegex(term, group, true));
      }
    }
  }
  return redirects;
}

async function applyRedirects() {
  const { rules, pauses, searchRules } = await loadGateSettings();
  const now = Date.now();
  const ends = Object.values(pauses).filter((end) => end > now);
  if (ends.length) chrome.alarms.create('pause', { when: Math.min(...ends) });
  else chrome.alarms.clear('pause');
  const dnr = chrome.declarativeNetRequest;
  const existing = await dnr.getDynamicRules();
  const removeRuleIds = existing.map((rule) => rule.id);
  const siteRedirects = rules.map((rule, i) => {
    const excluded = pauseExclusions(rule, pauses, now);
    return {
      id: i + 1,
      priority: PRIORITY.siteRedirect,
      action: { type: 'redirect', redirect: { regexSubstitution: waitPageUrl('\\0') } },
      condition: {
        regexFilter: ruleRegex(rule),
        isUrlFilterCaseSensitive: true,
        resourceTypes: ['main_frame'],
        ...(excluded.length && { excludedRequestDomains: excluded }),
      },
    };
  });
  const search = await searchRedirects(dnr, searchRules, siteRedirects.length);
  try {
    await dnr.updateDynamicRules({ removeRuleIds, addRules: [...siteRedirects, ...search] });
  } catch (error) {
    if (!search.length) throw error;
    await dnr.updateDynamicRules({ removeRuleIds, addRules: siteRedirects });
  }
}

let syncing = Promise.resolve();

function syncRedirects() {
  syncing = syncing.then(applyRedirects).catch(console.error);
}

function takePass(tabId, url) {
  const key = 'pass:' + tabId;
  return navigator.locks.request(key, async () => {
    const { [key]: pass } = await chrome.storage.session.get(key);
    if (!pass) return null;
    await chrome.storage.session.remove(key);
    if (!(Date.now() < pass.until)) return null;
    const matches = pass.url === undefined ? new RegExp(pass.regex).test(url) : pass.url === url;
    return matches ? pass : null;
  });
}

function dropAllowRule(tabId) {
  return chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [tabId] });
}

function dropPass(tabId) {
  const key = 'pass:' + tabId;
  navigator.locks.request(key, () => Promise.all([
    dropAllowRule(tabId),
    chrome.storage.session.remove(key),
  ])).catch(console.error);
}

chrome.runtime.onInstalled.addListener(syncRedirects);
chrome.runtime.onStartup.addListener(syncRedirects);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.rules || changes.pauses || changes.searchRules)) syncRedirects();
});
chrome.alarms.onAlarm.addListener(syncRedirects);

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const tabId = sender.tab?.id;
  if (tabId === undefined || sender.frameId !== 0 || message !== 'arrive') return false;
  takePass(tabId, sender.url).then(respond, () => respond(null));
  return true;
});

chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => {
  if (frameId === 0 && !url.startsWith(chrome.runtime.getURL(''))) dropAllowRule(tabId).catch(console.error);
});

chrome.webNavigation.onErrorOccurred.addListener(({ tabId, frameId }) => {
  if (frameId === 0) dropPass(tabId);
});

chrome.tabs.onRemoved.addListener(dropPass);
