import type { LinkCard, LinkKind } from './dto.ts';

const URL_PATTERN = /https?:\/\/[^\s<>()\]]+[^\s<>()\].,;:!?'"，。；：！？）】]/g;

/** 从 Markdown 正文里提取 URL，去重并保持出现顺序。 */
export function extractUrls(text: string): string[] {
  return [...new Set(text.match(URL_PATTERN) ?? [])];
}

const RULES: { kind: LinkKind; label: string; test: (url: URL) => boolean }[] = [
  {
    kind: 'mr',
    label: 'MR',
    test: (u) => /\/(merge_requests|pull|pulls)\/\d+/.test(u.pathname),
  },
  {
    kind: 'design',
    label: '设计稿',
    test: (u) => /(^|\.)figma\.com$|(^|\.)mastergo\.com$|(^|\.)js\.design$|(^|\.)pixso\.cn$/.test(u.hostname),
  },
  {
    kind: 'chat',
    label: '群消息',
    test: (u) => /(feishu\.cn|larksuite\.com)$/.test(u.hostname) && /\/(messenger|chat)/.test(u.pathname),
  },
  {
    kind: 'doc',
    label: '文档',
    test: (u) =>
      /(feishu\.cn|larksuite\.com|docs\.qq\.com|notion\.so|docs\.google\.com|yuque\.com)$/.test(
        u.hostname,
      ),
  },
];

/** 按域名把链接识别成文档、设计稿、MR 等，用于显示成卡片。 */
export function classifyLink(raw: string): LinkCard {
  try {
    const url = new URL(raw);
    const rule = RULES.find((r) => r.test(url));
    return { url: raw, kind: rule?.kind ?? 'link', label: rule?.label ?? url.hostname };
  } catch {
    return { url: raw, kind: 'link', label: raw };
  }
}
