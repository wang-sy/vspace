// 轻量提示条：右下角显示，几秒后消失。
import { useEffect, useState } from 'react';

type Toast = { id: number; text: string; tone: 'info' | 'error' };

let listeners: ((items: Toast[]) => void)[] = [];
let items: Toast[] = [];
let seq = 0;

function emit() {
  for (const l of listeners) l(items);
}

export function toast(text: string, tone: Toast['tone'] = 'info') {
  const id = ++seq;
  items = [...items, { id, text, tone }];
  emit();
  setTimeout(
    () => {
      items = items.filter((t) => t.id !== id);
      emit();
    },
    tone === 'error' ? 5000 : 2500,
  );
}

export function Toaster() {
  const [list, setList] = useState<Toast[]>(items);
  useEffect(() => {
    listeners.push(setList);
    return () => {
      listeners = listeners.filter((l) => l !== setList);
    };
  }, []);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[100] flex flex-col items-center gap-2 px-4">
      {list.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto rounded-md px-3.5 py-2 text-[13px] shadow-lg ${
            t.tone === 'error' ? 'bg-red-600 text-white' : 'bg-ink text-white'
          }`}
        >
          {t.text}
        </div>
      ))}
    </div>
  );
}
