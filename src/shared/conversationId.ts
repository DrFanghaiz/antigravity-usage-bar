export const VALID_CONVERSATION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_~-]{0,127}$/;
export const VALID_CONVERSATION_DB_FILE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_~-]{0,127}\.db$/;

export function isValidConversationId(id: string): boolean {
  return typeof id === 'string' && VALID_CONVERSATION_ID_RE.test(id);
}

export function isNavigableConversationId(id: string): boolean {
  return typeof id === 'string' && id.length >= 4 && VALID_CONVERSATION_ID_RE.test(id);
}

const PATH_ROUTE_PATTERNS: Array<{ re: RegExp; allowComposite: boolean }> = [
  { re: /(?:^|\/)c\/([^/?#]+)(?:[/?#]|$)/, allowComposite: true },
  { re: /(?:^|\/)conversations\/([^/?#]+)(?:[/?#]|$)/, allowComposite: false },
  { re: /(?:^|\/)swarm\/([^/?#]+)(?:[/?#]|$)/, allowComposite: false },
];

/**
 * Extracts the primary conversation ID from Antigravity's URL pathname, hash, or search.
 * Supports:
 * - Standard UUIDs and Remote Control IDs containing `~` (e.g. `rc~host~uuid`)
 * - Composite `/c/<id1>+<id2>` routes (returns the primary `<id1>` when all segments are valid)
 * - Percent-encoded path segments and query fallbacks (`?conversationId=...` / `?cid=...`)
 */
export function extractConversationIdFromLocation(
  pathname: string,
  hash = '',
  search = '',
): string {
  for (const source of [pathname, hash]) {
    if (!source) continue;
    for (const { re, allowComposite } of PATH_ROUTE_PATTERNS) {
      const m = source.match(re);
      if (!m) continue;
      const parts = allowComposite ? m[1].split('+') : [m[1]];
      let first = '';
      let valid = parts.length > 0;
      for (let i = 0; i < parts.length; i++) {
        if (!parts[i]) {
          valid = false;
          break;
        }
        let decoded: string;
        try {
          decoded = decodeURIComponent(parts[i]);
        } catch {
          valid = false;
          break;
        }
        if (!isNavigableConversationId(decoded)) {
          valid = false;
          break;
        }
        if (i === 0) first = decoded;
      }
      if (valid && first) return first;
    }
  }
  if (search) {
    try {
      const sp = new URLSearchParams(search);
      const q = (sp.get('conversationId') || sp.get('cid') || '').trim();
      if (isNavigableConversationId(q)) return q;
    } catch {
      // Ignore malformed search string
    }
  }
  return '';
}

const RUNNING_STATUS_HEADING_RE =
  /^(?:正在(?:执行|思考|分析|探索|搜索|读取|阅读|编辑|列出|运行|压缩|提问|加载|启动|停止|连接|创建|生成|处理|发送|删除|检查|验证|构建|测试|等待)|执行中|运行中|处理中|等待中|思考中|生成中|(?:Agent\s+)?(?:Working|Generating|Thinking|Analyzing|Exploring|Searching|Reading|Editing|Listing|Executing|Running|Compacting|Asking|Loading|Starting|Connecting|Creating|Waiting|Sending|Deleting)\b)/i;

/**
 * Checks whether a short non-markdown status heading (`<h6>`) represents an active in-progress turn.
 * Covers both English and Antigravity 2.42+/2.43+ localized Chinese activity labels without matching
 * completed headings such as "Worked for 5s", "Completed", "用时 5秒", or "已完成".
 */
export function isRunningStatusHeading(text: string): boolean {
  const trimmed = String(text ?? '').trim();
  if (!trimmed || trimmed.length > 80) return false;
  return RUNNING_STATUS_HEADING_RE.test(trimmed);
}
