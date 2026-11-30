/** Keep unrelated query parameters intact when a list filter changes. */
export function setListFilter(params: URLSearchParams, prefix: string, key: string, value: string): URLSearchParams {
  const next = new URLSearchParams(params);
  if (value) next.set(`${prefix}.${key}`, value);
  else next.delete(`${prefix}.${key}`);
  return next;
}
export function listFilterValues(params: URLSearchParams, prefix: string, key: string): string[] {
  return (params.get(`${prefix}.${key}`) ?? '').split(',').filter(Boolean);
}
