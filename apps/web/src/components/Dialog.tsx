// 对话框，以及\"填写原因\"这类一次性输入。
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Textarea } from './ui.tsx';
import { IconButton } from './ui.tsx';

export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  width = 520,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/30 sm:items-start sm:pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[88vh] w-full flex-col rounded-t-xl bg-white shadow-2xl sm:rounded-xl"
        style={{ maxWidth: width }}
      >
        <div className="flex items-center gap-2 px-5 pt-4 pb-2">
          <h2 className="flex-1 text-base font-semibold">{title}</h2>
          <IconButton icon="x" label="关闭" onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">{children}</div>
        {footer && (
          <div className="flex justify-end gap-2 border-t border-line-2 px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))]">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export interface ReasonRequest {
  title: string;
  label?: string;
  placeholder?: string;
  required?: boolean;
  confirm?: string;
  danger?: boolean;
  onSubmit: (reason: string) => void;
}

/** 让用户填一段原因后再执行。返回 [请求函数, 对话框节点]。 */
export function useReasonDialog(): [(req: ReasonRequest) => void, ReactNode] {
  const [req, setReq] = useState<ReasonRequest | null>(null);
  const [text, setText] = useState('');
  const close = () => setReq(null);
  const submit = () => {
    if (!req) return;
    if (req.required && !text.trim()) return;
    req.onSubmit(text.trim());
    close();
  };
  const node = (
    <Dialog
      open={!!req}
      onClose={close}
      title={req?.title ?? ''}
      width={460}
      footer={
        <>
          <Button onClick={close}>取消</Button>
          <Button
            variant={req?.danger ? 'danger' : 'primary'}
            disabled={!!req?.required && !text.trim()}
            onClick={submit}
          >
            {req?.confirm ?? '确定'}
          </Button>
        </>
      }
    >
      {req?.label && <div className="mb-2 text-[13px] text-ink-2">{req.label}</div>}
      <Textarea
        autoFocus
        rows={3}
        value={text}
        placeholder={req?.placeholder ?? (req?.required ? '必填' : '可选')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit();
        }}
      />
    </Dialog>
  );
  return [
    (r) => {
      setText('');
      setReq(r);
    },
    node,
  ];
}
