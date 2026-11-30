import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { dayNumber, readView, serializeView, timelineView, zoomView, type TimelineView } from './gantt-viewport.ts';

export function useGanttViewport(today: string, container: HTMLElement | null, trackWidth: number) {
  const [params, setParams] = useSearchParams();
  const rangeParam = params.get('range');
  const endParam = params.get('end');
  const offsetParam = params.get('offset');
  const fromUrl = useMemo(() => readView(rangeParam, endParam, today, offsetParam), [rangeParam, endParam, today, offsetParam]);
  const [view, setView] = useState(fromUrl);
  const current = useRef(view);
  const paintOffset = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    // Move every timeline lane together. Its geometry only changes at a day boundary or zoom.
    const origin = Math.floor(view.start);
    paintOffset.current = () => {
      const pixels = (origin - current.current.start) * trackWidth / view.days;
      container?.style.setProperty('--gantt-pan', pixels + 'px');
    };
    paintOffset.current();
  }, [container, trackWidth, view]);
  const change = useCallback((next: TimelineView) => {
    const previous = current.current;
    if (next.days === previous.days && next.start === previous.start) return;
    current.current = next;
    paintOffset.current();
    if (next.days !== previous.days || Math.floor(next.start) !== Math.floor(previous.start) ||
        Math.ceil(next.start) !== Math.ceil(previous.start)) setView(next);
  }, []);
  const writtenView = useRef<TimelineView | null>(null);
  useLayoutEffect(() => {
    const written = writtenView.current;
    writtenView.current = null;
    if (written?.start !== fromUrl.start || written.days !== fromUrl.days) change(fromUrl);
  }, [fromUrl, change]);
  const commit = () => {
    const v = current.current;
    const { range, end, offset } = serializeView(v, today);
    if (range === rangeParam && end === endParam && offset === offsetParam) return;
    writtenView.current = readView(range, end, today, offset);
    setParams(prev => {
      const out = new URLSearchParams(prev);
      if (range) out.set('range', range); else out.delete('range');
      if (end) out.set('end', end); else out.delete('end');
      if (offset) out.set('offset', offset); else out.delete('offset');
      return out;
    }, { replace: true, preventScrollReset: true });
  };
  const save = useRef(commit);
  useLayoutEffect(() => { save.current = commit; });
  const navigate = (next: TimelineView) => { change(next); save.current(); };
  const preset = (days: number) => navigate(timelineView(dayNumber(today) - days + 1, days));
  const focusDate = (day: string) => navigate(timelineView(dayNumber(day) - Math.floor(view.days / 2), view.days));
  const pan = (days: number) => navigate(timelineView(current.current.start + days, current.current.days));
  const zoom = (days: number) => navigate(zoomView(current.current, days));
  return { view, current, change, save, preset, pan, zoom, focusDate };
}

type Camera = ReturnType<typeof useGanttViewport>;
type Point = { x: number; y: number };
const centerX = (a: Point, b?: Point) => b ? (a.x + b.x) / 2 : a.x;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function useTimelineGestures(element: HTMLElement | null, nameWidth: number, { current, change, save }: Camera) {
  useLayoutEffect(() => {
    if (!element) return;
    const points = new Map<number, Point>();
    let base = current.current, startX = 0, startDistance = 0, dragged = false, suppressClick = false;
    let dragThreshold = 0, wheelZoom = 0, wheelTimer: ReturnType<typeof setTimeout>;
    const width = () => Math.max(1, element.clientWidth - nameWidth);
    const fraction = (clientX: number) => (clientX - element.getBoundingClientRect().left - element.clientLeft - nameWidth) / width();
    const reset = () => {
      const [a, b] = [...points.values()];
      base = current.current;
      if (a) startX = centerX(a, b);
      startDistance = a && b ? Math.max(1, distance(a, b)) : 0;
    };
    const down = (e: PointerEvent) => {
      const target = e.target;
      if (!points.size) { dragged = false; suppressClick = false; }
      if (!(target instanceof Element) || e.button !== 0 || !target.closest('[data-gantt-timeline]') ||
          target.closest('button, input, [data-gantt-control], [data-gantt-resize]') || points.size >= 2) return;
      dragThreshold = target.closest('a') || e.pointerType === 'touch' ? 4 : 0;
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (points.size === 2) dragged = true;
      reset();
    };
    const move = (e: PointerEvent) => {
      if (!points.has(e.pointerId)) return;
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const [a, b] = [...points.values()];
      if (!a) return;
      const x = centerX(a, b);
      if (!dragged && Math.abs(x - startX) <= dragThreshold) return;
      dragged = true;
      element.setPointerCapture(e.pointerId);
      const nextDays = b ? base.days * startDistance / Math.max(1, distance(a,b)) : base.days;
      change(zoomView(base, nextDays, fraction(startX), fraction(x)));
    };
    const up = (e: PointerEvent) => {
      if (!points.delete(e.pointerId)) return;
      if (element.hasPointerCapture(e.pointerId)) element.releasePointerCapture(e.pointerId);
      if (points.size) { reset(); return; }
      if (dragged) { suppressClick = true; save.current(); }
    };
    const click = (e: MouseEvent) => {
      if (suppressClick && e.detail !== 0) {
        suppressClick = false;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    const wheel = (e: WheelEvent) => {
      if (fraction(e.clientX) < 0) return;
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? width() : 1;
      const v = current.current;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        wheelZoom += e.deltaY * scale * .012;
        const next = zoomView(v, v.days * Math.exp(wheelZoom), fraction(e.clientX));
        if (next.days !== v.days) {
          wheelZoom -= Math.log(next.days / v.days);
          change(next);
        }
      } else {
        const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
        if (!horizontal && !e.shiftKey) return;
        e.preventDefault();
        const pixels = (horizontal ? e.deltaX : e.deltaY) * scale;
        change(timelineView(v.start + pixels * v.days / width(), v.days));
      }
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => { wheelZoom = 0; save.current(); }, 140);
    };
    const dragStart = (e: DragEvent) => {
      if (e.target instanceof Element && e.target.closest('[data-gantt-timeline]')) e.preventDefault();
    };
    element.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    element.addEventListener('click', click, true);
    element.addEventListener('wheel', wheel, { passive: false });
    element.addEventListener('dragstart', dragStart);
    return () => {
      clearTimeout(wheelTimer);
      element.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      element.removeEventListener('click', click, true);
      element.removeEventListener('wheel', wheel);
      element.removeEventListener('dragstart', dragStart);
    };
  }, [element, nameWidth, current, change, save]);
}
