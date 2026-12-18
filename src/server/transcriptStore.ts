import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type MessageRole = 'user' | 'assistant' | 'thinking' | 'tool';

export interface SessionInfo {
  id: string;
  title: string;
  updatedAt: number;
  turnCount: number;
  messageCount: number;
  isCurrent: boolean;
  transcriptPath: string;
}

export interface ChatMessage {
  id: string;
  stepIndex: number;
  turnIndex: number;
  role: MessageRole;
  label: string;
  text: string;
  createdAt?: string;
  model?: string;
  toolName?: string;
  truncated?: boolean;
}

export interface GlobalSearchHit {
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

export interface GlobalSearchResult {
  query: string;
  totalHits: number;
  matchedConversations: number;
  scannedConversations: number;
  truncated: boolean;
  error?: string;
  hits: GlobalSearchHit[];
}

interface RawStep {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  created_at?: string;
  model?: string;
  content?: string;
  response?: string;
  thinking?: string;
  exit_code?: number;
  tool_calls?: Array<{ name?: string; args?: unknown }>;
  truncated_fields?: string[];
}

interface CachedTitle {
  title?: string;
  archived?: boolean;
}

const titleCache = new Map<string, CachedTitle>();
let titleCacheAt = 0;
const TITLE_CACHE_TTL_MS = 30_000;

function getBrainRoots(): string[] {
  const home = os.homedir();
  const candidates = [
    path.join(home, '.gemini', 'antigravity', 'brain'),
    path.join(home, '.gemini', 'antigravity-ide', 'brain'),
    path.join(home, '.gemini', 'antigravity-cli', 'brain')
  ];
  return candidates.filter((dir) => {
    try {
      return fs.existsSync(dir) && fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
}

export async function refreshConversationTitles(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - titleCacheAt < TITLE_CACHE_TTL_MS && titleCache.size > 0) {
    return;
  }

  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) {
    titleCacheAt = now;
    return;
  }

  try {
    let pageToken = '';
    for (let page = 0; page < 3; page++) {
      const body: Record<string, unknown> = { pageSize: 100, includeArchived: true };
      if (pageToken) body.pageToken = pageToken;

      const res = await fetch(
        `http://${lsAddr}/product.v1.ConversationService/ListConversations`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': csrf
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(1200)
        }
      );
      if (!res.ok) break;
      const data = (await res.json()) as {
        conversations?: Array<{
          id?: string;
          annotations?: { title?: string; archived?: boolean };
          state?: { summary?: string };
        }>;
        nextPageToken?: string;
      };

      if (Array.isArray(data.conversations)) {
        for (const conv of data.conversations) {
          const id = typeof conv.id === 'string' ? conv.id.trim() : '';
          if (!id) continue;
          const title =
            (typeof conv.annotations?.title === 'string' && conv.annotations.title.trim()) ||
            (typeof conv.state?.summary === 'string' && conv.state.summary.trim()) ||
            '';
          titleCache.set(id, {
            title: title || titleCache.get(id)?.title,
            archived: Boolean(conv.annotations?.archived)
          });
        }
      }

      pageToken = typeof data.nextPageToken === 'string' ? data.nextPageToken.trim() : '';
      if (!pageToken) break;
    }
  } catch {
    // 静默降级：从 transcript 首条用户输入提取标题
  }

  titleCacheAt = now;
}

function cleanUserInput(raw: string): string {
  if (!raw) return '';
  const match = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (match) return match[1].trim();
  // 去掉末尾常见的系统元数据块
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .trim();
}

function makeShortTitle(text: string, maxLen = 52): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (!single) return '';
  return single.length > maxLen ? `${single.slice(0, maxLen)}…` : single;
}

function readTranscriptLines(transcriptPath: string): RawStep[] {
  try {
    if (!fs.existsSync(transcriptPath)) return [];
    const content = fs.readFileSync(transcriptPath, 'utf8');
    if (!content.trim()) return [];
    const lines = content.split(/\r?\n/);
    const steps: RawStep[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        steps.push(JSON.parse(trimmed) as RawStep);
      } catch {
        // 忽略正在写入中的残缺行
      }
    }
    return steps;
  } catch {
    return [];
  }
}

function formatToolArgs(args: unknown): string {
  if (args == null) return '';
  if (typeof args === 'string') return args;
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}

function stripToolTimestamps(content: string): string {
  return content
    .replace(/^Created At:.*\r?\n/i, '')
    .replace(/^Completed At:.*\r?\n/i, '')
    .trim();
}

export function parseTranscriptMessages(transcriptPath: string): {
  messages: ChatMessage[];
  turnCount: number;
  firstUserTitle: string;
} {
  const steps = readTranscriptLines(transcriptPath);
  const messages: ChatMessage[] = [];
  let turnIndex = 0;
  let firstUserTitle = '';

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const stepIndex = typeof step.step_index === 'number' ? step.step_index : i;
    const stepType = step.type || '';

    if (stepType === 'USER_INPUT') {
      turnIndex += 1;
      const body = cleanUserInput(step.content || '');
      if (!firstUserTitle && body) {
        firstUserTitle = makeShortTitle(body);
      }
      if (body) {
        messages.push({
          id: `msg-${stepIndex}-user`,
          stepIndex,
          turnIndex,
          role: 'user',
          label: '用户',
          text: body,
          createdAt: step.created_at
        });
      }
      continue;
    }

    if (stepType === 'PLANNER_RESPONSE') {
      const effectiveTurn = turnIndex > 0 ? turnIndex : 1;

      const thinkingText = (step.thinking || '').trim();
      if (thinkingText) {
        messages.push({
          id: `msg-${stepIndex}-thinking`,
          stepIndex,
          turnIndex: effectiveTurn,
          role: 'thinking',
          label: '思考过程',
          text: thinkingText,
          createdAt: step.created_at,
          model: step.model
        });
      }

      const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
      if (calls.length > 0) {
        const candidateResults: RawStep[] = [];
        for (let j = i + 1; j < steps.length; j++) {
          const next = steps[j];
          if (next.type === 'USER_INPUT' || next.type === 'PLANNER_RESPONSE') break;
          candidateResults.push(next);
        }

        for (let k = 0; k < calls.length; k++) {
          const call = calls[k];
          const toolName = String(call.name || 'tool');
          const resultStep = candidateResults[k];
          const argsStr = formatToolArgs(call.args);
          const rawOutput = resultStep?.content ? stripToolTimestamps(resultStep.content) : '';
          const maxToolText = 4000;
          let combined = `[工具调用] ${toolName}`;
          if (argsStr && argsStr !== '{}') {
            combined += `\n参数: ${argsStr.length > 800 ? argsStr.slice(0, 800) + '…' : argsStr}`;
          }
          if (rawOutput) {
            combined += `\n输出:\n${rawOutput.length > maxToolText ? rawOutput.slice(0, maxToolText) + '\n…（已截断）' : rawOutput}`;
          }
          messages.push({
            id: `msg-${stepIndex}-tool-${k}`,
            stepIndex,
            turnIndex: effectiveTurn,
            role: 'tool',
            label: `工具 · ${toolName}`,
            toolName,
            text: combined,
            createdAt: resultStep?.created_at || step.created_at,
            truncated:
              rawOutput.length > maxToolText ||
              (Array.isArray(resultStep?.truncated_fields) &&
                resultStep.truncated_fields.includes('content'))
          });
        }
      }

      const responseText = (step.response || step.content || '').trim();
      if (responseText) {
        messages.push({
          id: `msg-${stepIndex}-assistant`,
          stepIndex,
          turnIndex: effectiveTurn,
          role: 'assistant',
          label: '助手',
          text: responseText,
          createdAt: step.created_at,
          model: step.model
        });
      }
    }
  }

  return { messages, turnCount: turnIndex, firstUserTitle };
}

function quickSummarizeTranscript(transcriptPath: string): {
  firstUserTitle: string;
  turnCount: number;
  messageCount: number;
} {
  const parsed = parseTranscriptMessages(transcriptPath);
  const chatCount = parsed.messages.filter(
    (m) => m.role === 'user' || m.role === 'assistant'
  ).length;
  return {
    firstUserTitle: parsed.firstUserTitle,
    turnCount: parsed.turnCount,
    messageCount: chatCount
  };
}

export function discoverSessions(limit = 80, preferredId?: string): SessionInfo[] {
  const roots = getBrainRoots();
  const found = new Map<string, { id: string; transcriptPath: string; updatedAt: number }>();

  for (const root of roots) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const convId = entry.name;
      const transcriptPath = path.join(root, convId, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        if (!fs.existsSync(transcriptPath)) continue;
        const stat = fs.statSync(transcriptPath);
        const existing = found.get(convId);
        if (!existing || stat.mtimeMs > existing.updatedAt) {
          found.set(convId, {
            id: convId,
            transcriptPath,
            updatedAt: stat.mtimeMs
          });
        }
      } catch {
        // ignore
      }
    }
  }

  const envConvId = (process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim();
  const sortedRaw = Array.from(found.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);

  const currentId =
    (preferredId && found.has(preferredId) ? preferredId : '') ||
    (envConvId && found.has(envConvId) ? envConvId : '') ||
    sortedRaw[0]?.id ||
    '';

  return sortedRaw.map((item) => {
    const cached = titleCache.get(item.id);
    const summary = quickSummarizeTranscript(item.transcriptPath);
    const title = cached?.title || summary.firstUserTitle || `会话 ${item.id.slice(0, 8)}`;
    return {
      id: item.id,
      title,
      updatedAt: item.updatedAt,
      turnCount: summary.turnCount,
      messageCount: summary.messageCount,
      isCurrent: item.id === currentId,
      transcriptPath: item.transcriptPath
    };
  });
}

export function getConversationMessages(conversationId: string): {
  session: SessionInfo | null;
  messages: ChatMessage[];
} {
  const sessions = discoverSessions(120, conversationId);
  const target = sessions.find((s) => s.id === conversationId) || sessions[0] || null;
  if (!target) {
    return { session: null, messages: [] };
  }
  const parsed = parseTranscriptMessages(target.transcriptPath);
  return {
    session: target,
    messages: parsed.messages
  };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildSearchRegex(
  query: string,
  options: { caseSensitive?: boolean; useRegex?: boolean }
): { regex: RegExp | null; error?: string } {
  const q = query.trim();
  if (!q) return { regex: null };
  const flags = options.caseSensitive ? 'g' : 'gi';
  try {
    const pattern = options.useRegex ? q : escapeRegExp(q);
    return { regex: new RegExp(pattern, flags) };
  } catch (err) {
    return {
      regex: null,
      error: err instanceof Error ? `正则表达式语法错误: ${err.message}` : '正则表达式语法错误'
    };
  }
}

function buildSnippet(
  text: string,
  matchIndex: number,
  matchLength: number,
  radius = 60
): { snippet: string; matchStart: number; matchLength: number } {
  const start = Math.max(0, matchIndex - radius);
  const end = Math.min(text.length, matchIndex + matchLength + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  const rawSlice = text.slice(start, end).replace(/\r?\n/g, ' ');
  return {
    snippet: `${prefix}${rawSlice}${suffix}`,
    matchStart: prefix.length + (matchIndex - start),
    matchLength
  };
}

export function searchAllConversations(params: {
  query: string;
  caseSensitive?: boolean;
  useRegex?: boolean;
  roles?: MessageRole[];
  maxHits?: number;
}): GlobalSearchResult {
  const query = params.query || '';
  const maxHits = Math.min(Math.max(params.maxHits || 150, 10), 400);
  const allowedRoles = new Set<MessageRole>(
    params.roles && params.roles.length > 0 ? params.roles : ['user', 'assistant']
  );

  const { regex, error } = buildSearchRegex(query, {
    caseSensitive: params.caseSensitive,
    useRegex: params.useRegex
  });

  const sessions = discoverSessions(80);
  if (error) {
    return {
      query,
      totalHits: 0,
      matchedConversations: 0,
      scannedConversations: sessions.length,
      truncated: false,
      error,
      hits: []
    };
  }

  if (!regex) {
    return {
      query,
      totalHits: 0,
      matchedConversations: 0,
      scannedConversations: sessions.length,
      truncated: false,
      hits: []
    };
  }

  const hits: GlobalSearchHit[] = [];
  let totalHits = 0;
  let matchedConversations = 0;
  let truncated = false;

  for (const session of sessions) {
    const parsed = parseTranscriptMessages(session.transcriptPath);
    let sessionMatched = false;

    for (const msg of parsed.messages) {
      if (!allowedRoles.has(msg.role)) continue;
      if (!msg.text) continue;

      regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      let firstMatchIndex = -1;
      let firstMatchLen = 0;
      let countInMsg = 0;

      while ((match = regex.exec(msg.text)) !== null) {
        if (match[0].length === 0) {
          regex.lastIndex += 1;
          continue;
        }
        if (firstMatchIndex === -1) {
          firstMatchIndex = match.index;
          firstMatchLen = match[0].length;
        }
        countInMsg += 1;
        totalHits += 1;
        if (countInMsg >= 50) break;
      }

      if (countInMsg > 0) {
        sessionMatched = true;
        if (hits.length < maxHits) {
          const snip = buildSnippet(msg.text, firstMatchIndex, firstMatchLen);
          hits.push({
            conversationId: session.id,
            conversationTitle: session.title,
            updatedAt: session.updatedAt,
            messageId: msg.id,
            stepIndex: msg.stepIndex,
            turnIndex: msg.turnIndex,
            role: msg.role,
            label: msg.label,
            createdAt: msg.createdAt,
            snippet: snip.snippet,
            matchStart: snip.matchStart,
            matchLength: snip.matchLength,
            matchCountInMessage: countInMsg
          });
        } else {
          truncated = true;
        }
      }
    }

    if (sessionMatched) matchedConversations += 1;
  }

  return {
    query,
    totalHits,
    matchedConversations,
    scannedConversations: sessions.length,
    truncated,
    hits
  };
}
