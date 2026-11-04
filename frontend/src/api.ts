export async function api<T = any>(url: string, options: RequestInit = {}): Promise<T> {
  const r = await fetch('/api' + url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({ detail: r.statusText }));
    throw new Error(typeof e.detail === 'string' ? e.detail : '输入格式有误，请检查帧号和文本');
  }
  return r.json();
}
