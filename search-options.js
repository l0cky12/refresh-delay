const searchForm = document.getElementById('search-form');
const searchTerm = document.getElementById('search-term');
const searchTermError = document.getElementById('search-term-error');
const searchTimer = document.getElementById('search-timer');
const searchBlock = document.getElementById('search-block');
const searchDuration = document.getElementById('search-duration');
const searchDurationField = document.getElementById('search-duration-field');
const searchDurationError = document.getElementById('search-duration-error');
const searchCancel = document.getElementById('search-cancel');
const searchSubmit = document.getElementById('search-submit');
const searchStatus = document.getElementById('search-status');
const searchList = document.getElementById('search-rules');
const searchEmpty = document.getElementById('search-empty');

let editingSearchRule = null;
let currentSearchRules = [];
let writingSearchRules = false;
let receivedSearchChange = false;

function updateSearchRules(change) {
  return navigator.locks.request('searchRules', async () => {
    const { searchRules } = await chrome.storage.local.get('searchRules');
    const rules = parseSearchRules(searchRules);
    const error = change(rules);
    if (error) return error;
    await chrome.storage.local.set({ searchRules: rules });
    return null;
  });
}

async function writeSearchRules(change) {
  writingSearchRules = true;
  searchTerm.readOnly = true;
  searchDuration.readOnly = true;
  searchTimer.disabled = searchBlock.disabled = true;
  searchSubmit.setAttribute('aria-disabled', 'true');
  try {
    return await updateSearchRules(change);
  } catch {
    return 'Could not save search rules. Try again.';
  } finally {
    searchSubmit.removeAttribute('aria-disabled');
    searchTerm.readOnly = false;
    searchDuration.readOnly = false;
    searchTimer.disabled = searchBlock.disabled = false;
    writingSearchRules = false;
  }
}

function setSearchEditing(rule) {
  editingSearchRule = rule;
  searchForm.reset();
  if (rule) {
    searchTerm.value = rule.term;
    searchBlock.checked = rule.gate.kind === 'block';
    if (rule.gate.kind === 'timer') searchDuration.value = formatDuration(rule.gate.seconds);
  }
  searchDurationField.hidden = searchBlock.checked;
  searchCancel.hidden = !rule;
  searchSubmit.textContent = rule ? 'Save changes' : 'Add rule';
  showError(searchTerm, searchTermError, '');
  showError(searchDuration, searchDurationError, '');
  renderSearchRules(currentSearchRules);
}

function searchRuleRow(rule, index) {
  const row = el('li', rule.id === editingSearchRule?.id ? 'rule editing' : 'rule');
  row.dataset.id = rule.id;
  const term = el('span', 'site search-rule-term', rule.term);
  term.id = `search-rule-term-${index}`;
  const blocked = rule.gate.kind === 'block';
  const badge = el('span', blocked ? 'delay blocked' : 'delay');
  if (!blocked) badge.innerHTML = ICONS.timer;
  badge.append(blocked ? 'Blocked permanently' : gateBadge(rule.gate));

  const edit = iconButton('edit', 'Edit search rule', () => {
    if (writingSearchRules) return;
    setSearchEditing(rule);
    searchStatus.textContent = 'Editing search rule.';
    searchTerm.focus();
    searchTerm.select();
  }, 'edit');
  const remove = iconButton('trash', 'Remove search rule', () => removeSearchRule(rule), 'danger');
  edit.setAttribute('aria-describedby', term.id);
  remove.setAttribute('aria-describedby', term.id);
  const actions = el('div', 'row-actions');
  actions.append(edit, remove);
  const meta = el('div', 'meta');
  meta.append(badge, actions);
  row.append(term, meta);
  return row;
}

function renderSearchRules(rules) {
  currentSearchRules = rules;
  const focused = searchList.contains(document.activeElement) && document.activeElement;
  searchList.replaceChildren(...rules.map(searchRuleRow));
  if (focused) {
    const id = CSS.escape(focused.closest('.rule').dataset.id);
    const button = searchList.querySelector(`[data-id="${id}"] [data-key="${focused.dataset.key}"]`);
    (button ?? searchTerm).focus();
  }
  searchEmpty.textContent = 'No search rules yet.';
  searchEmpty.hidden = rules.length > 0;
}

function hasSearchRuleChanged(stored, original) {
  return !stored || stored.term !== original.term || !sameGate(stored.gate, original.gate);
}

const SEARCH_CONFLICT = 'This rule changed in another tab. Open it again to edit the latest version.';

searchForm.addEventListener('input', (event) => {
  if (event.target === searchTerm) showError(searchTerm, searchTermError, '');
  if (event.target === searchDuration || event.target.name === 'search-gate') {
    searchDurationField.hidden = searchBlock.checked;
    showError(searchDuration, searchDurationError, '');
  }
});

searchForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (writingSearchRules) return;
  searchStatus.textContent = '';
  showError(searchTerm, searchTermError, '');
  showError(searchDuration, searchDurationError, '');

  const term = normalizeTerm(searchTerm.value);
  if (!term) return showError(searchTerm, searchTermError, 'Enter a search term or phrase');
  const gate = searchBlock.checked
    ? { kind: 'block' }
    : { kind: 'timer', seconds: parseDuration(searchDuration.value) };
  if (gate.kind === 'timer' && gate.seconds === null) {
    return showError(searchDuration, searchDurationError, DURATION_ERROR);
  }

  const original = editingSearchRule;
  const error = await writeSearchRules((rules) => {
    const index = original ? rules.findIndex((rule) => rule.id === original.id) : -1;
    if (original && hasSearchRuleChanged(rules[index], original)) return 'conflict';
    if (rules.some((rule, i) => i !== index && normalizeTerm(rule.term) === term)) return 'duplicate';
    if (original) {
      rules[index] = { id: original.id, term, gate };
    } else {
      rules.push({ id: crypto.randomUUID(), term, gate });
    }
  });
  if (error === 'duplicate') {
    return showError(searchTerm, searchTermError, 'A rule already covers this search term');
  }
  if (error) {
    searchStatus.textContent = error === 'conflict' ? SEARCH_CONFLICT : error;
    return;
  }
  setSearchEditing(null);
  searchStatus.textContent = original ? 'Search rule saved.' : 'Search rule added.';
  searchTerm.focus();
});

async function removeSearchRule(rule) {
  if (writingSearchRules) return;
  searchStatus.textContent = '';
  const error = await writeSearchRules((rules) => {
    const index = rules.findIndex((stored) => stored.id === rule.id);
    if (hasSearchRuleChanged(rules[index], rule)) return 'conflict';
    rules.splice(index, 1);
  });
  if (error) {
    searchStatus.textContent = error === 'conflict'
      ? 'This rule changed in another tab. Check the list before removing it.'
      : error;
    return;
  }
  if (editingSearchRule?.id === rule.id) setSearchEditing(null);
  searchStatus.textContent = 'Search rule removed.';
}

function cancelSearchEdit() {
  if (writingSearchRules) return;
  setSearchEditing(null);
  searchStatus.textContent = '';
  searchTerm.focus();
}

searchCancel.addEventListener('click', cancelSearchEdit);
searchForm.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && editingSearchRule) cancelSearchEdit();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.searchRules) return;
  receivedSearchChange = true;
  renderSearchRules(parseSearchRules(changes.searchRules.newValue));
});

loadSearchRules().then((rules) => {
  if (!receivedSearchChange) renderSearchRules(rules);
});
