// 对话框，以及\"填写原因\"这类一次性输入。
import type { ReactNode } from 'react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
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
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) (dialog.querySelector<HTMLElement>('[autofocus], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]') ?? dialog).focus();
    return () => { previous?.focus(); };
  }, [open]);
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
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 sm:items-start sm:pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return;
          const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])')).filter((el) => el.getClientRects().length > 0);
          if (!controls.length) { e.preventDefault(); return; }
          const first = controls[0]!;
          const last = controls[controls.length - 1]!;
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }}
        className="flex max-h-[88vh] w-full flex-col rounded-t-dialog bg-white shadow-raised sm:rounded-dialog"
        style={{ maxWidth: width }}
      >
        <div className="flex items-center gap-2 px-6 pt-6 pb-3">
          <h2 id={titleId} className="flex-1 text-lg font-semibold">{title}</h2>
          <IconButton icon="x" label="关闭" onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">{children}</div>
        {footer && (
          <div className="flex justify-end gap-2 border-t border-line-2 px-6 py-4 pb-[max(12px,env(safe-area-inset-bottom))]">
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
