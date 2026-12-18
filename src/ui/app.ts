import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables
} from '@modelcontextprotocol/ext-apps';

type MessageRole = 'user' | 'assistant' | 'thinking' | 'tool';

interface SessionInfo {
  id: string;
  title: string;
  updatedAt: number;
  turnCount: number;
  messageCount: number;
  isCurrent: boolean;
}

interface ChatMessage {
  id: string;
  stepIndex: number;
  turnIndex: number;
  role: MessageRole;
  label: string;
  text: string;
  createdAt?: string;
  model?: string;
  toolName?: string;
}

interface GlobalSearchHit {
  conversationId: string;
  conversationTitle: string;
  updatedAt: number;
  messageId: string;
  stepIndex: number;
  turnIndex: number;
  role: MessageRole;
  label: string;
  createdAt?: string;
  snippet: string;
  matchStart: number;
  matchLength: number;
  matchCountInMessage: number;
}

interface GlobalSearchResult {
  query: string;
  totalHits: number;
  matchedConversations: number;
  scannedConversations: number;
  truncated: boolean;
  error?: string;
  hits: GlobalSearchHit[];
}

const state = {
  scope: 'current' as 'current' | 'all',
  query: '',
  caseSensitive: false,
  useRegex: false,
  onlyMatches: false,
  roles: new Set<MessageRole>(['user', 'assistant']),
  sessions: [] as SessionInfo[],
  activeConversationId: '' as string,
  messages: [] as ChatMessage[],
  globalResult: null as GlobalSearchResult | null,
  activeMatchIndex: -1,
  totalMatches: 0,
  canUpdateContext: false,
  pendingScrollMessageId: '' as string,
  loading: false
};

const app = new App({ name: 'Chat Finder', version: '1.0.0' }, {});

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const searchInput = $<HTMLInputElement>('searchInput');
const inputWrap = $<HTMLDivElement>('inputWrap');
const clearBtn = $<HTMLButtonElement>('clearBtn');
const matchCounter = $<HTMLSpanElement>('matchCounter');
const caseBtn = $<HTMLButtonElement>('caseBtn');
const regexBtn = $<HTMLButtonElement>('regexBtn');
const prevBtn = $<HTMLButtonElement>('prevBtn');
const nextBtn = $<HTMLButtonElement>('nextBtn');
const refreshBtn = $<HTMLButtonElement>('refreshBtn');
const scopeCurrentBtn = $<HTMLButtonElement>('scopeCurrentBtn');
const scopeAllBtn = $<HTMLButtonElement>('scopeAllBtn');
const sessionSelect = $<HTMLSelectElement>('sessionSelect');
const onlyMatchesLabel = $<HTMLLabelElement>('onlyMatchesLabel');
const onlyMatchesChk = $<HTMLInputElement>('onlyMatchesChk');
const statusBanner = $<HTMLDivElement>('statusBanner');
const resultsPane = $<HTMLElement>('resultsPane');

let debounceTimer: number | null = null;

function applyTheme(ctx: { theme?: string; styles?: { variables?: Record<string, string> } } | null | undefined) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme as 'light' | 'dark');
    document.documentElement.setAttribute('data-theme', ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatTime(isoOrMs?: string | number): string {
  if (!isoOrMs) return '';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${mo}-${da} ${hh}:${mm}`;
}

function showBanner(text: string, isError = false) {
  if (!text) {
    statusBanner.classList.add('hidden');
    statusBanner.classList.remove('error');
    statusBanner.textContent = '';
    return;
  }
  statusBanner.textContent = text;
  statusBanner.classList.remove('hidden');
  statusBanner.classList.toggle('error', isError);
}

function buildRegex(): { regex: RegExp | null; error?: string } {
  const q = state.query.trim();
  if (!q) return { regex: null };
  const flags = state.caseSensitive ? 'g' : 'gi';
  try {
    const pattern = state.useRegex ? q : escapeRegExp(q);
    return { regex: new RegExp(pattern, flags) };
  } catch (err) {
    return {
      regex: null,
      error: err instanceof Error ? `正则语法错误：${err.message}` : '正则语法错误'
    };
  }
}

function renderSessionSelect() {
  sessionSelect.innerHTML = '';
  for (const s of state.sessions) {
    const opt = document.createElement('option');
    opt.value = s.id;
    const prefix = s.isCurrent ? '● ' : '';
    const timeStr = formatTime(s.updatedAt);
    opt.textContent = `${prefix}${s.title} (${s.turnCount}轮 · ${timeStr})`;
    if (s.id === state.activeConversationId) {
      opt.selected = true;
    }
    sessionSelect.appendChild(opt);
  }
  sessionSelect.classList.toggle('hidden', state.scope === 'all');
  onlyMatchesLabel.classList.toggle('hidden', state.scope === 'all');
}

function updateCounterUI() {
  const hasQuery = state.query.trim().length > 0;
  clearBtn.classList.toggle('hidden', state.query.length === 0);

  if (!hasQuery) {
    matchCounter.textContent = '';
    matchCounter.classList.remove('no-hit');
    prevBtn.disabled = true;
    nextBtn.disabled = true;
    return;
  }

  if (state.totalMatches === 0) {
    matchCounter.textContent = '0 / 0';
    matchCounter.classList.add('no-hit');
    prevBtn.disabled = true;
    nextBtn.disabled = true;
  } else {
    const current = state.activeMatchIndex >= 0 ? state.activeMatchIndex + 1 : 0;
    matchCounter.textContent = `${current} / ${state.totalMatches}`;
    matchCounter.classList.remove('no-hit');
    prevBtn.disabled = false;
    nextBtn.disabled = false;
  }
}

function highlightText(
  text: string,
  regex: RegExp | null,
  counter: { idx: number }
): { html: string; hitCount: number } {
  if (!regex) {
    return { html: escapeHtml(text), hitCount: 0 };
  }
  regex.lastIndex = 0;
  let lastIdx = 0;
  let html = '';
  let hitCount = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    if (match.index > lastIdx) {
      html += escapeHtml(text.slice(lastIdx, match.index));
    }
    const globalIdx = counter.idx++;
    html += `<mark class="cf-mark" data-match-idx="${globalIdx}">${escapeHtml(match[0])}</mark>`;
    lastIdx = match.index + match[0].length;
    hitCount += 1;
    if (hitCount >= 300) break;
  }

  if (lastIdx < text.length) {
    html += escapeHtml(text.slice(lastIdx));
  }
  return { html, hitCount };
}

function activateMatch(targetIndex: number, smooth = true) {
  if (state.scope === 'current') {
    const marks = resultsPane.querySelectorAll<HTMLElement>('.cf-mark');
    if (marks.length === 0) {
      state.activeMatchIndex = -1;
      updateCounterUI();
      return;
    }

    const wrapped = ((targetIndex % marks.length) + marks.length) % marks.length;
    resultsPane.querySelectorAll('.cf-mark.active').forEach((el) => el.classList.remove('active'));
    resultsPane.querySelectorAll('.cf-card.has-active-match').forEach((el) => el.classList.remove('has-active-match'));

    const activeMark = marks[wrapped];
    activeMark.classList.add('active');
    const parentCard = activeMark.closest('.cf-card');
    if (parentCard) parentCard.classList.add('has-active-match');

    activeMark.scrollIntoView({
      behavior: smooth ? 'smooth' : 'auto',
      block: 'center'
    });

    state.activeMatchIndex = wrapped;
    updateCounterUI();
  } else {
    const cards = resultsPane.querySelectorAll<HTMLElement>('.cf-global-card');
    if (cards.length === 0) {
      state.activeMatchIndex = -1;
      updateCounterUI();
      return;
    }

    const wrapped = ((targetIndex % cards.length) + cards.length) % cards.length;
    cards.forEach((c) => c.classList.remove('active'));
    const activeCard = cards[wrapped];
    activeCard.classList.add('active');
    activeCard.scrollIntoView({
      behavior: smooth ? 'smooth' : 'auto',
      block: 'center'
    });

    state.activeMatchIndex = wrapped;
    updateCounterUI();
  }
}

function renderCurrentConversation() {
  inputWrap.classList.remove('has-error');
  showBanner('');

  const { regex, error } = buildRegex();
  if (error) {
    inputWrap.classList.add('has-error');
    showBanner(error, true);
  }

  const filtered = state.messages.filter((m) => state.roles.has(m.role));
  if (filtered.length === 0) {
    state.totalMatches = 0;
    state.activeMatchIndex = -1;
    updateCounterUI();
    resultsPane.innerHTML = `<div class="cf-empty">当前筛选条件下没有可显示的聊天记录。<br/>可以尝试勾选顶部的“用户 / 助手 / 思考 / 工具”芯片。</div>`;
    return;
  }

  const counter = { idx: 0 };
  const hasQuery = Boolean(regex);
  const frag = document.createDocumentFragment();
  let renderedCards = 0;

  for (const msg of filtered) {
    const { html, hitCount } = highlightText(msg.text, regex, counter);
    if (hasQuery && state.onlyMatches && hitCount === 0) {
      continue;
    }

    const card = document.createElement('article');
    card.className = `cf-card role-${msg.role}`;
    card.dataset.messageId = msg.id;

    const head = document.createElement('div');
    head.className = 'cf-card-head';

    const meta = document.createElement('div');
    meta.className = 'cf-card-meta';
    meta.innerHTML = `
      <span class="cf-badge role-${msg.role}">${escapeHtml(msg.label)}</span>
      <span class="cf-meta-text">第 ${msg.turnIndex} 轮</span>
      ${msg.createdAt ? `<span class="cf-meta-text">${escapeHtml(formatTime(msg.createdAt))}</span>` : ''}
      ${hitCount > 0 ? `<span class="cf-hit-pill">${hitCount} 处匹配</span>` : ''}
    `;

    const actions = document.createElement('div');
    actions.className = 'cf-card-actions';

    const copyBtn = document.createElement('button');
    copyBtn.className = 'cf-action-btn';
    copyBtn.type = 'button';
    copyBtn.textContent = '复制';
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(msg.text);
        copyBtn.textContent = '已复制';
        window.setTimeout(() => {
          copyBtn.textContent = '复制';
        }, 1200);
      } catch {
        copyBtn.textContent = '复制失败';
        window.setTimeout(() => {
          copyBtn.textContent = '复制';
        }, 1200);
      }
    };
    actions.appendChild(copyBtn);

    if (state.canUpdateContext) {
      const quoteBtn = document.createElement('button');
      quoteBtn.className = 'cf-action-btn';
      quoteBtn.type = 'button';
      quoteBtn.textContent = '引用到对话';
      quoteBtn.title = '将这条历史消息作为上下文附加到下一条发送的消息中';
      quoteBtn.onclick = async () => {
        try {
          const previewLabel = `引用 · 第${msg.turnIndex}轮 ${msg.label}`;
          await app.updateModelContext({
            content: [
              {
                type: 'text',
                text: `[历史聊天记录引用 - 第 ${msg.turnIndex} 轮 / ${msg.label}]\n${msg.text}`,
                _meta: {
                  'com.google.antigravity/ui': {
                    label: previewLabel
                  }
                }
              } as any
            ]
          });
          quoteBtn.textContent = '已附加';
          window.setTimeout(() => {
            quoteBtn.textContent = '引用到对话';
          }, 1500);
        } catch {
          quoteBtn.textContent = '引用失败';
          window.setTimeout(() => {
            quoteBtn.textContent = '引用到对话';
          }, 1500);
        }
      };
      actions.appendChild(quoteBtn);
    }

    head.appendChild(meta);
    head.appendChild(actions);

    const body = document.createElement('div');
    body.className = 'cf-card-body';
    body.innerHTML = html;

    card.appendChild(head);
    card.appendChild(body);
    frag.appendChild(card);
    renderedCards += 1;
  }

  resultsPane.innerHTML = '';
  if (renderedCards === 0) {
    resultsPane.innerHTML = `<div class="cf-empty">在当前会话中没有找到与「${escapeHtml(state.query)}」匹配的记录。<br/>试试切换到“全部会话”或勾选“思考 / 工具”扩大范围。</div>`;
  } else {
    resultsPane.appendChild(frag);
  }

  state.totalMatches = counter.idx;

  if (state.pendingScrollMessageId) {
    const targetId = state.pendingScrollMessageId;
    state.pendingScrollMessageId = '';
    const targetCard = resultsPane.querySelector<HTMLElement>(`.cf-card[data-message-id="${CSS.escape(targetId)}"]`);
    if (targetCard) {
      const firstMark = targetCard.querySelector<HTMLElement>('.cf-mark');
      if (firstMark && firstMark.dataset.matchIdx) {
        activateMatch(Number(firstMark.dataset.matchIdx), false);
      } else {
        targetCard.scrollIntoView({ behavior: 'auto', block: 'center' });
        updateCounterUI();
      }
      return;
    }
  }

  if (state.totalMatches > 0) {
    activateMatch(0, false);
  } else {
    state.activeMatchIndex = -1;
    updateCounterUI();
  }
}

function renderGlobalResults() {
  inputWrap.classList.remove('has-error');
  const res = state.globalResult;

  if (!state.query.trim()) {
    showBanner('');
    state.totalMatches = 0;
    state.activeMatchIndex = -1;
    updateCounterUI();
    resultsPane.innerHTML = `<div class="cf-empty">输入关键词以在全部本地历史会话中搜索。<br/>点击任意搜索结果可直接进入该会话并高亮定位。</div>`;
    return;
  }

  if (!res) {
    resultsPane.innerHTML = `<div class="cf-empty">正在跨会话搜索…</div>`;
    return;
  }

  if (res.error) {
    inputWrap.classList.add('has-error');
    showBanner(res.error, true);
    state.totalMatches = 0;
    state.activeMatchIndex = -1;
    updateCounterUI();
    resultsPane.innerHTML = `<div class="cf-empty">${escapeHtml(res.error)}</div>`;
    return;
  }

  showBanner(
    `扫描 ${res.scannedConversations} 个会话，在 ${res.matchedConversations} 个会话中找到 ${res.totalHits} 处匹配${
      res.truncated ? `（当前展示前 ${res.hits.length} 条）` : ''
    }`
  );

  if (res.hits.length === 0) {
    state.totalMatches = 0;
    state.activeMatchIndex = -1;
    updateCounterUI();
    resultsPane.innerHTML = `<div class="cf-empty">全部历史会话中未找到与「${escapeHtml(state.query)}」匹配的记录。</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const hit of res.hits) {
    const card = document.createElement('article');
    card.className = 'cf-global-card';

    const before = hit.snippet.slice(0, hit.matchStart);
    const matched = hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength);
    const after = hit.snippet.slice(hit.matchStart + hit.matchLength);

    card.innerHTML = `
      <div class="cf-global-title-row">
        <span class="cf-global-title">${escapeHtml(hit.conversationTitle)}</span>
        <span class="cf-meta-text">${escapeHtml(formatTime(hit.createdAt || hit.updatedAt))}</span>
      </div>
      <div class="cf-card-meta">
        <span class="cf-badge role-${hit.role}">${escapeHtml(hit.label)}</span>
        <span class="cf-meta-text">第 ${hit.turnIndex} 轮</span>
        <span class="cf-hit-pill">${hit.matchCountInMessage} 处匹配</span>
      </div>
      <div class="cf-global-snippet">${escapeHtml(before)}<mark class="cf-mark">${escapeHtml(matched)}</mark>${escapeHtml(after)}</div>
    `;

    card.onclick = async () => {
      state.scope = 'current';
      state.activeConversationId = hit.conversationId;
      state.pendingScrollMessageId = hit.messageId;
      syncScopeButtons();
      renderSessionSelect();
      await loadConversation(hit.conversationId);
    };

    frag.appendChild(card);
  }

  resultsPane.innerHTML = '';
  resultsPane.appendChild(frag);
  state.totalMatches = res.hits.length;
  activateMatch(0, false);
}

function syncScopeButtons() {
  scopeCurrentBtn.classList.toggle('active', state.scope === 'current');
  scopeAllBtn.classList.toggle('active', state.scope === 'all');
  renderSessionSelect();
}

async function loadSessions(preferredId?: string, forceRefresh = false) {
  try {
    const res = await app.callServerTool({
      name: 'chat_finder_list_sessions',
      arguments: {
        preferredId: preferredId || undefined,
        forceRefresh
      }
    });
    const data = res.structuredContent as
      | { activeConversationId?: string | null; sessions?: SessionInfo[] }
      | undefined;
    if (data && Array.isArray(data.sessions)) {
      state.sessions = data.sessions;
      if (preferredId && state.sessions.some((s) => s.id === preferredId)) {
        state.activeConversationId = preferredId;
      } else if (!state.activeConversationId || !state.sessions.some((s) => s.id === state.activeConversationId)) {
        state.activeConversationId = data.activeConversationId || state.sessions[0]?.id || '';
      }
      renderSessionSelect();
    }
  } catch (err) {
    showBanner(`加载会话列表失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function loadConversation(conversationId: string) {
  if (!conversationId) {
    state.messages = [];
    renderCurrentConversation();
    return;
  }
  state.loading = true;
  resultsPane.innerHTML = `<div class="cf-empty">正在读取会话记录…</div>`;
  try {
    const res = await app.callServerTool({
      name: 'chat_finder_get_conversation',
      arguments: { conversationId }
    });
    const data = res.structuredContent as
      | { session?: SessionInfo | null; messages?: ChatMessage[] }
      | undefined;
    state.messages = Array.isArray(data?.messages) ? data.messages : [];
    renderCurrentConversation();
  } catch (err) {
    showBanner(`读取会话失败：${err instanceof Error ? err.message : String(err)}`, true);
    resultsPane.innerHTML = `<div class="cf-empty">无法读取该会话记录。</div>`;
  } finally {
    state.loading = false;
  }
}

async function runGlobalSearch() {
  const q = state.query.trim();
  if (!q) {
    state.globalResult = null;
    renderGlobalResults();
    return;
  }
  resultsPane.innerHTML = `<div class="cf-empty">正在搜索全部历史会话…</div>`;
  try {
    const res = await app.callServerTool({
      name: 'chat_finder_search_all',
      arguments: {
        query: q,
        caseSensitive: state.caseSensitive,
        useRegex: state.useRegex,
        roles: Array.from(state.roles),
        maxHits: 150
      }
    });
    state.globalResult = (res.structuredContent as GlobalSearchResult) || null;
    renderGlobalResults();
  } catch (err) {
    showBanner(`跨会话搜索失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

function triggerSearch(immediate = false) {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  const run = () => {
    if (state.scope === 'current') {
      renderCurrentConversation();
    } else {
      void runGlobalSearch();
    }
  };
  if (immediate) {
    run();
  } else {
    debounceTimer = window.setTimeout(run, state.scope === 'all' ? 220 : 100);
  }
}

// 绑定 UI 事件
searchInput.addEventListener('input', () => {
  state.query = searchInput.value;
  triggerSearch(false);
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (state.totalMatches > 0) {
      activateMatch(state.activeMatchIndex + (e.shiftKey ? -1 : 1));
    } else {
      triggerSearch(true);
    }
  } else if (e.key === 'Escape') {
    if (state.query) {
      e.preventDefault();
      state.query = '';
      searchInput.value = '';
      triggerSearch(true);
    }
  }
});

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  } else if (e.key === '/' && document.activeElement !== searchInput && document.activeElement !== sessionSelect) {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  }
});

clearBtn.addEventListener('click', () => {
  state.query = '';
  searchInput.value = '';
  searchInput.focus();
  triggerSearch(true);
});

caseBtn.addEventListener('click', () => {
  state.caseSensitive = !state.caseSensitive;
  caseBtn.classList.toggle('active', state.caseSensitive);
  triggerSearch(true);
});

regexBtn.addEventListener('click', () => {
  state.useRegex = !state.useRegex;
  regexBtn.classList.toggle('active', state.useRegex);
  triggerSearch(true);
});

prevBtn.addEventListener('click', () => {
  if (state.totalMatches > 0) activateMatch(state.activeMatchIndex - 1);
});

nextBtn.addEventListener('click', () => {
  if (state.totalMatches > 0) activateMatch(state.activeMatchIndex + 1);
});

refreshBtn.addEventListener('click', async () => {
  await loadSessions(state.activeConversationId, true);
  if (state.scope === 'current') {
    await loadConversation(state.activeConversationId);
  } else {
    await runGlobalSearch();
  }
});

scopeCurrentBtn.addEventListener('click', async () => {
  if (state.scope === 'current') return;
  state.scope = 'current';
  syncScopeButtons();
  await loadConversation(state.activeConversationId);
});

scopeAllBtn.addEventListener('click', async () => {
  if (state.scope === 'all') return;
  state.scope = 'all';
  syncScopeButtons();
  await runGlobalSearch();
});

sessionSelect.addEventListener('change', async () => {
  state.activeConversationId = sessionSelect.value;
  await loadConversation(state.activeConversationId);
});

onlyMatchesChk.addEventListener('change', () => {
  state.onlyMatches = onlyMatchesChk.checked;
  if (state.scope === 'current') {
    renderCurrentConversation();
  }
});

document.querySelectorAll<HTMLButtonElement>('.cf-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const role = chip.dataset.role as MessageRole;
    if (state.roles.has(role)) {
      if (state.roles.size === 1) return; // 至少保留一种角色
      state.roles.delete(role);
      chip.classList.remove('active');
    } else {
      state.roles.add(role);
      chip.classList.add('active');
    }
    triggerSearch(true);
  });
});

// 注册 MCP App 生命周期回调（务必在 connect() 之前）
let initializedFromToolResult = false;

app.ontoolresult = async (result) => {
  const sc = result.structuredContent as
    | {
        initialQuery?: string;
        initialScope?: 'current' | 'all';
        activeConversationId?: string | null;
        sessions?: SessionInfo[];
      }
    | undefined;
  if (!sc) return;

  initializedFromToolResult = true;
  if (Array.isArray(sc.sessions)) {
    state.sessions = sc.sessions;
  }
  if (sc.activeConversationId) {
    state.activeConversationId = sc.activeConversationId;
  } else if (!state.activeConversationId && state.sessions[0]) {
    state.activeConversationId = state.sessions[0].id;
  }
  if (typeof sc.initialQuery === 'string' && sc.initialQuery.trim()) {
    state.query = sc.initialQuery.trim();
    searchInput.value = state.query;
  }
  if (sc.initialScope === 'all' || sc.initialScope === 'current') {
    state.scope = sc.initialScope;
  }

  syncScopeButtons();
  if (state.scope === 'all') {
    await runGlobalSearch();
  } else {
    await loadConversation(state.activeConversationId);
  }
  searchInput.focus();
};

app.onhostcontextchanged = (ctx) => {
  applyTheme(ctx as any);
};

async function boot() {
  await app.connect();
  const ctx = app.getHostContext();
  applyTheme(ctx as any);
  const caps = app.getHostCapabilities();
  state.canUpdateContext = Boolean(caps?.updateModelContext);

  // 如果是从侧边栏或全局入口直接打开且尚未收到 toolresult，则主动拉取一次会话
  window.setTimeout(async () => {
    if (!initializedFromToolResult) {
      await loadSessions(undefined, false);
      await loadConversation(state.activeConversationId);
      searchInput.focus();
    }
  }, 120);
}

boot().catch((err) => {
  showBanner(`面板初始化失败：${err instanceof Error ? err.message : String(err)}`, true);
});
