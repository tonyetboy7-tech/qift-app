// Solana JSON-RPC client with timeouts and retries
export class RpcError extends Error { constructor(msg, code, data) { super(msg); this.code = code; this.data = data; } }

export function rpcClient(url, { timeoutMs = 15000 } = {}) {
  let id = 0;
  async function call(method, params = [], { retries = 2 } = {}) {
    for (let attempt = 0; ; attempt++) {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: ctl.signal });
        if (r.status === 429 || r.status >= 500) throw new RpcError(`Solana RPC answered ${r.status}`, r.status, null, true);
        const j = await r.json();
        if (j.error) throw Object.assign(new RpcError(j.error.message || 'RPC error', j.error.code, j.error.data), { final: true });
        return j.result;
      } catch (e) {
        if (e.final || attempt >= retries) throw e.name === 'AbortError' ? new RpcError('Solana RPC timed out', 'timeout') : e;
        await new Promise((res) => setTimeout(res, 400 * (attempt + 1)));
      } finally { clearTimeout(t); }
    }
  }
  return {
    call,
    blockhash: async () => (await call('getLatestBlockhash', [{ commitment: 'confirmed' }])).value,
    balance: async (a) => (await call('getBalance', [a, { commitment: 'confirmed' }])).value,
    tokenAccounts: async (owner, mint) => (await call('getTokenAccountsByOwner', [owner, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }])).value
      .map((x) => ({ pubkey: x.pubkey, program: x.account.owner, amount: BigInt(x.account.data.parsed.info.tokenAmount.amount), decimals: x.account.data.parsed.info.tokenAmount.decimals })),
    tokenAccountsAll: async (owner, programId) => (await call('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }])).value
      .map((x) => ({ pubkey: x.pubkey, mint: x.account.data.parsed.info.mint, amount: BigInt(x.account.data.parsed.info.tokenAmount.amount), decimals: x.account.data.parsed.info.tokenAmount.decimals })),
    send: (b64) => call('sendTransaction', [b64, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 }], { retries: 0 }),
    statuses: async (sigs) => (await call('getSignatureStatuses', [sigs, { searchTransactionHistory: true }])).value,
    tx: (sig) => call('getTransaction', [sig, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]),
    blockHeight: () => call('getBlockHeight', [{ commitment: 'confirmed' }]),
    airdrop: (a, lamports) => call('requestAirdrop', [a, lamports]),
  };
}
