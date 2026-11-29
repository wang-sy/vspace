export async function api(path: string, method = 'GET', data?: unknown) {
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: data ? { 'Content-Type': 'application/json' } : {},
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  if (!r.ok) {
    const body: unknown = await r.json().catch(() => null);
    const parsed = body && typeof body === 'object' && 'error' in body ? body.error : null;
    const message =
      parsed && typeof parsed === 'object' && 'message' in parsed ? parsed.message : null;
    throw new Error(typeof message === 'string' ? message : `请求失败 (${r.status})`);
  }
  return r.json();
}
