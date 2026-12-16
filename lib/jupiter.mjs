// Jupiter Swap API v2, Price API v3 and Tokens API v2 client
export function jupiterClient(base, apiKey, { timeoutMs = 15000 } = {}) {
  async function req(method, path, { query, body } = {}) {
    const u = new URL(base.replace(/\/$/, '') + path);
    if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(u, { method, headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(apiKey ? { 'x-api-key': apiKey } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
      const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = { error: text.slice(0, 200) }; }
      if (!r.ok) throw Object.assign(new Error(`Jupiter ${path} answered ${r.status}: ${j.error || j.message || text.slice(0, 120)}`), { status: r.status, body: j });
      return j;
    } catch (e) { if (e.name === 'AbortError') throw new Error('Jupiter timed out'); throw e; }
    finally { clearTimeout(t); }
  }
  return {
    order: (q) => req('GET', '/swap/v2/order', { query: q }),
    execute: (signedTransaction, requestId) => req('POST', '/swap/v2/execute', { body: { signedTransaction, requestId } }),
    prices: (ids) => req('GET', '/price/v3', { query: { ids: ids.join(',') } }),
    search: (query) => req('GET', '/tokens/v2/search', { query: { query } }),
  };
}
