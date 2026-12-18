import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import {
  discoverSessions,
  getConversationMessages,
  refreshConversationTitles,
  searchAllConversations,
  type MessageRole
} from './transcriptStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pluginRoot = path.resolve(__dirname, '..', '..');

const APP_URI = 'ui://chat-finder/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

function loadAppHtml(): string {
  const customHtml = process.env.CHAT_FINDER_APP_HTML;
  const htmlPath =
    customHtml && fs.existsSync(customHtml)
      ? customHtml
      : path.join(pluginRoot, 'dist', 'ui', 'app.html');
  return fs.readFileSync(htmlPath, 'utf8');
}

const server = new Server(
  {
    name: 'chat-finder',
    version: '1.0.0'
  },
  {
    capabilities: {
      tools: {},
      resources: {}
    }
  }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return {
    resources: [
      {
        uri: APP_URI,
        name: 'Chat Finder',
        description: '会话内聊天记录实时搜索面板（类似 Ctrl+F）',
        mimeType: APP_MIME,
        _meta: {
          ui: {
            prefersBorder: false
          }
        }
      }
    ]
  };
});

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${request.params.uri}`);
  }
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: loadAppHtml()
      }
    ]
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'open_chat_finder',
        title: 'Chat Finder',
        description:
          '打开 Chat Finder 会话聊天记录搜索面板，像 Ctrl+F 一样在当前会话或全部历史会话中搜索关键词、高亮并上下跳转。',
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: '可选：预填的搜索关键词，面板打开后会立即搜索并高亮匹配项。'
            },
            conversationId: {
              type: 'string',
              description: '可选：指定要搜索的会话 ID，留空则自动定位当前最新会话。'
            },
            scope: {
              type: 'string',
              enum: ['current', 'all'],
              description: '可选：搜索范围，current 为当前会话（默认），all 为全部历史会话。'
            }
          }
        },
        _meta: {
          ui: {
            resourceUri: APP_URI
          },
          'com.google.antigravity/ui': {
            entrypoints: [
              {
                type: 'aux_pane',
                title: 'Chat Finder',
                hideFloatingComposer: true
              },
              {
                type: 'global',
                title: 'Chat Finder'
              }
            ]
          }
        }
      },
      {
        name: 'chat_finder_list_sessions',
        title: 'List Chat Sessions',
        description: '获取本地所有会话列表（仅面板内部调用）。',
        inputSchema: {
          type: 'object',
          properties: {
            preferredId: { type: 'string' },
            forceRefresh: { type: 'boolean' }
          }
        },
        _meta: {
          ui: {
            visibility: ['app']
          }
        }
      },
      {
        name: 'chat_finder_get_conversation',
        title: 'Get Conversation Messages',
        description: '读取指定会话的结构化聊天记录（仅面板内部调用）。',
        inputSchema: {
          type: 'object',
          properties: {
            conversationId: { type: 'string' }
          },
          required: ['conversationId']
        },
        _meta: {
          ui: {
            visibility: ['app']
          }
        }
      },
      {
        name: 'chat_finder_search_all',
        title: 'Search Across All Conversations',
        description: '在所有历史会话中执行关键词或正则搜索（仅面板内部调用）。',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            caseSensitive: { type: 'boolean' },
            useRegex: { type: 'boolean' },
            roles: {
              type: 'array',
              items: { type: 'string', enum: ['user', 'assistant', 'thinking', 'tool'] }
            },
            maxHits: { type: 'number' }
          },
          required: ['query']
        },
        _meta: {
          ui: {
            visibility: ['app']
          }
        }
      }
    ]
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: rawArgs } = request.params;
  const args = (rawArgs || {}) as Record<string, unknown>;

  if (name === 'open_chat_finder') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const conversationId =
      typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
    const scope = args.scope === 'all' ? 'all' : 'current';

    await refreshConversationTitles();
    const sessions = discoverSessions(80, conversationId || undefined);
    const active =
      (conversationId ? sessions.find((s) => s.id === conversationId) : null) ||
      sessions.find((s) => s.isCurrent) ||
      sessions[0] ||
      null;

    const summaryText = query
      ? `已打开 Chat Finder 面板并搜索「${query}」（范围：${scope === 'all' ? '全部会话' : '当前会话'}）。`
      : `已打开 Chat Finder 聊天记录搜索面板（当前共发现 ${sessions.length} 个本地会话）。`;

    return {
      content: [{ type: 'text', text: summaryText }],
      structuredContent: {
        initialQuery: query,
        initialScope: scope,
        activeConversationId: active?.id || null,
        sessions: sessions.map((s) => ({
          id: s.id,
          title: s.title,
          updatedAt: s.updatedAt,
          turnCount: s.turnCount,
          messageCount: s.messageCount,
          isCurrent: s.isCurrent
        }))
      }
    };
  }

  if (name === 'chat_finder_list_sessions') {
    const preferredId = typeof args.preferredId === 'string' ? args.preferredId.trim() : '';
    const forceRefresh = Boolean(args.forceRefresh);
    await refreshConversationTitles(forceRefresh);
    const sessions = discoverSessions(80, preferredId || undefined);
    const active = sessions.find((s) => s.isCurrent) || sessions[0] || null;
    return {
      content: [{ type: 'text', text: `loaded ${sessions.length} sessions` }],
      structuredContent: {
        activeConversationId: active?.id || null,
        sessions: sessions.map((s) => ({
          id: s.id,
          title: s.title,
          updatedAt: s.updatedAt,
          turnCount: s.turnCount,
          messageCount: s.messageCount,
          isCurrent: s.isCurrent
        }))
      }
    };
  }

  if (name === 'chat_finder_get_conversation') {
    const conversationId =
      typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
    const data = getConversationMessages(conversationId);
    return {
      content: [{ type: 'text', text: `loaded ${data.messages.length} messages` }],
      structuredContent: {
        session: data.session
          ? {
              id: data.session.id,
              title: data.session.title,
              updatedAt: data.session.updatedAt,
              turnCount: data.session.turnCount,
              messageCount: data.session.messageCount,
              isCurrent: data.session.isCurrent
            }
          : null,
        messages: data.messages
      }
    };
  }

  if (name === 'chat_finder_search_all') {
    const query = typeof args.query === 'string' ? args.query : '';
    const caseSensitive = Boolean(args.caseSensitive);
    const useRegex = Boolean(args.useRegex);
    const roles = Array.isArray(args.roles)
      ? (args.roles.filter((r): r is MessageRole =>
          r === 'user' || r === 'assistant' || r === 'thinking' || r === 'tool'
        ))
      : undefined;
    const maxHits = typeof args.maxHits === 'number' ? args.maxHits : 150;

    await refreshConversationTitles();
    const result = searchAllConversations({
      query,
      caseSensitive,
      useRegex,
      roles,
      maxHits
    });
    return {
      content: [{ type: 'text', text: `found ${result.totalHits} hits` }],
      structuredContent: result
    };
  }

  throw new Error(`Unknown tool: ${name}`);
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[chat-finder] fatal error:', err);
  process.exit(1);
});
