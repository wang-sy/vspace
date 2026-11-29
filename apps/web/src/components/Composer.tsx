// 评论输入框：支持 @成员、标为决策，Ctrl/⌘+Enter 发送。
import { useRef, useState } from 'react';
import { useUsers } from '../lib/hooks.ts';
import { Icon } from './Icon.tsx';
import { Picker } from './Picker.tsx';
import { Avatar, Button, Checkbox, cx, Textarea } from './ui.tsx';

const URL_RE = /https?:\/\/[^\s<>()（）]+[^\s<>()（）.,;:!?。，；：！？]/g;

export function extractLinks(text: string): string[] {
  return [...new Set(text.match(URL_RE) ?? [])].slice(0, 20);
}

export interface ComposerValue {
  body: string;
  links: string[];
  mentionIds: string[];
  isDecision: boolean;
}

export function Composer({
  onSubmit,
  placeholder = '写评论，@ 提及成员，粘贴文档或 MR 链接',
  allowDecision = true,
  autoFocus,
  onCancel,
  initial = '',
  submitLabel = '发送',
  compact,
}: {
  onSubmit: (value: ComposerValue) => Promise<unknown>;
  placeholder?: string;
  allowDecision?: boolean;
  autoFocus?: boolean;
  onCancel?: () => void;
  initial?: string;
  submitLabel?: string;
  compact?: boolean;
}) {
  const [body, setBody] = useState(initial);
  const [isDecision, setDecision] = useState(false);
  const [mentions, setMentions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const users = useUsers();

  const submit = async () => {
    const text = body.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      const names = new Set((text.match(/@[\p{L}\p{N}_.-]+/gu) ?? []).map((m) => m.slice(1)));
      const mentionIds = (users.data ?? []).filter((u) => mentions.includes(u.id) && names.has(u.name)).map((u) => u.id);
      await onSubmit({ body: text, links: extractLinks(text), mentionIds, isDecision });
      setBody('');
      setDecision(false);
      setMentions([]);
    } catch {
      // 错误提示由调用方的 mutation 负责
    } finally {
      setBusy(false);
    }
  };

  const insertMention = (id: string) => {
    const user = users.data?.find((u) => u.id === id);
    if (!user) return;
    const el = ref.current;
    const pos = el?.selectionStart ?? body.length;
    const before = body.slice(0, pos);
    const insert = `${before && !/\s$/.test(before) ? ' ' : ''}@${user.name} `;
    const next = before + insert + body.slice(pos);
    setBody(next);
    setMentions((m) => [...new Set([...m, id])]);
    requestAnimationFrame(() => {
      el?.focus();
      const at = pos + insert.length;
      el?.setSelectionRange(at, at);
    });
  };

  return (
    <div className="rounded-lg border border-line bg-white focus-within:border-accent-500 focus-within:ring-2 focus-within:ring-accent-100">
      <Textarea
        ref={ref}
        autoFocus={autoFocus}
        rows={compact ? 2 : 3}
        value={body}
        placeholder={placeholder}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void submit();
          }
          if (e.key === 'Escape' && onCancel) onCancel();
        }}
        className="resize-y border-0 focus:ring-0"
      />
      <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
        <Picker
          buttonClassName="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[13px] text-ink-3 hover:bg-line-2 hover:text-ink-2"
          button={<span className="font-medium">@ 提及</span>}
          placeholder="搜索成员"
          searchable
          options={(users.data ?? []).map((u) => ({ value: u.id, label: u.name, icon: <Avatar user={u} size={18} /> }))}
          selected={[]}
          onPick={insertMention}
        />
        {allowDecision && <Checkbox checked={isDecision} onChange={setDecision} label="标为决策" />}
        <div className="ml-auto flex items-center gap-2">
          <span className="hidden text-[12px] text-ink-3 sm:inline">⌘/Ctrl + Enter 发送</span>
          {onCancel && (
            <Button size="sm" variant="ghost" onClick={onCancel}>
              取消
            </Button>
          )}
          <Button size="sm" variant="primary" disabled={!body.trim() || busy} onClick={() => void submit()}>
            <span className={cx(busy && 'opacity-60')}>{submitLabel}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}

export function LinkCards({ links }: { links: { url: string; kind: string; label: string }[] }) {
  if (!links.length) return null;
  const icon = (kind: string) => (kind === 'mr' ? 'merge' : kind === 'chat' ? 'reply' : kind === 'design' ? 'board' : 'link');
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {links.map((l) => (
        <a
          key={l.url}
          href={l.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-white px-2 py-1 text-[12px] text-ink-2 hover:border-accent-200 hover:text-accent-600"
        >
          <Icon name={icon(l.kind)} size={14} className="shrink-0" />
          <span className="truncate">{l.label}</span>
        </a>
      ))}
    </div>
  );
}
