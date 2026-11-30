import { expect, it } from 'vitest';
import { mainScrollTarget } from '../src/components/useMainScroll.ts';

const list = { key: 'list1', pathname: '/mine', search: '?page=2' };
const duplicate = { ...list, key: 'list2' };
const filtered = { ...list, key: 'filtered', search: '?filter=open' };
const detail = { key: 'detail', pathname: '/requirements/r1', search: '' };
const positions = new Map([[list.key, 659], [duplicate.key, 125], [detail.key, 380]]);
it('restores individual history entries in either direction even when their URLs match', () => {
  expect(mainScrollTarget(positions, detail, list, true)).toBe(659);
  expect(mainScrollTarget(positions, list, duplicate, true)).toBe(125);
  expect(mainScrollTarget(positions, duplicate, detail, true)).toBe(380);
});
it('keeps the viewport on a same-page query change and starts fresh pages at the top', () => {
  expect(mainScrollTarget(positions, list, filtered, false)).toBe(659);
  expect(mainScrollTarget(positions, list, detail, false)).toBe(0);
  expect(mainScrollTarget(positions, list, duplicate, false)).toBe(0);
  expect(mainScrollTarget(positions, undefined, filtered, true)).toBe(0);
});
