import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

type Entry = { key: string; pathname: string; search: string };

export function mainScrollTarget(
  positions: Map<string, number>, previous: Entry | undefined, next: Entry, returning: boolean,
) {
  if (returning) return positions.get(next.key) ?? 0;
  if (previous?.pathname === next.pathname && previous.search !== next.search) return positions.get(previous.key) ?? 0;
  return 0;
}

const scrollKeys = new Set(['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ']);

export function useMainScroll() {
  const mainRef = useRef<HTMLElement>(null);
  const positions = useRef(new Map<string, number>());
  const previous = useRef<Entry>(undefined);
  const { key, pathname, search } = useLocation();
  const navigation = useNavigationType();

  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const next = { key, pathname, search };
    const saved = positions.current;
    const target = mainScrollTarget(saved, previous.current, next, navigation === 'POP');
    previous.current = next;
    saved.set(key, target);

    // A loading placeholder can clamp scrollTop to zero before the list arrives.
    let waiting = true;
    let observer: ResizeObserver | undefined;
    const remember = () => {
      if (!waiting) saved.set(key, main.scrollTop);
    };
    const settle = () => {
      waiting = false;
      observer?.disconnect();
      remember();
    };
    const restore = () => {
      if (!waiting) return;
      const available = Math.max(0, main.scrollHeight - main.clientHeight);
      main.scrollTop = Math.min(target, available);
      if (available >= target) settle();
    };
    restore();
    if (waiting) {
      observer = new ResizeObserver(restore);
      observer.observe(main);
      if (main.firstElementChild) observer.observe(main.firstElementChild);
    }

    const cancelOnKey = (e: KeyboardEvent) => {
      if (!waiting || e.defaultPrevented || !scrollKeys.has(e.key)) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      settle();
    };
    const cancelOnScrollInput = () => { if (waiting) settle(); };
    const cancelOnScrollbar = (e: PointerEvent) => { if (e.target === main) cancelOnScrollInput(); };

    const events = new AbortController();
    const { signal } = events;
    main.addEventListener('scroll', remember, { passive: true, signal });
    main.addEventListener('wheel', cancelOnScrollInput, { passive: true, signal });
    main.addEventListener('touchmove', cancelOnScrollInput, { passive: true, signal });
    main.addEventListener('pointerdown', cancelOnScrollbar, { signal });
    window.addEventListener('keydown', cancelOnKey, { signal });
    // Save before React changes the page even if its last scroll event is still queued.
    const browserNavigation = (window as Window & { navigation?: EventTarget }).navigation;
    browserNavigation?.addEventListener('navigate', remember, { signal });
    document.addEventListener('click', remember, { capture: true, signal });
    document.addEventListener('submit', remember, { capture: true, signal });
    window.addEventListener('popstate', remember, { capture: true, signal });
    return () => {
      waiting = false;
      events.abort();
      observer?.disconnect();
    };
  }, [key, pathname, search, navigation]);

  return mainRef;
}
