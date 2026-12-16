// Qift Demo Wallet: a Wallet Standard wallet for demo mode only. Real ed25519 keys (WebCrypto), stored in this browser
(() => {
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const b58 = (bytes) => { let z = 0; while (z < bytes.length && bytes[z] === 0) z++; let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b); let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } return '1'.repeat(z) + s; };
  const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  const unhex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
  const CHAINS = ['solana:devnet', 'solana:localnet'];
  let keys = null, account = null; const listeners = new Set();

  async function load() {
    if (keys) return keys;
    let saved = null; try { saved = JSON.parse(localStorage.getItem('qift.demoWallet') || 'null'); } catch {}
    if (saved) {
      const priv = await crypto.subtle.importKey('pkcs8', unhex(saved.priv), { name: 'Ed25519' }, false, ['sign']);
      keys = { priv, pub: unhex(saved.pub) };
    } else {
      const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
      const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)), priv = await crypto.subtle.exportKey('pkcs8', kp.privateKey);
      try { localStorage.setItem('qift.demoWallet', JSON.stringify({ pub: hex(pub), priv: hex(priv) })); } catch {}
      keys = { priv: kp.privateKey, pub };
    }
    account = Object.freeze({ address: b58(keys.pub), publicKey: keys.pub, chains: CHAINS, features: ['solana:signTransaction', 'solana:signMessage'], label: 'Demo wallet' });
    return keys;
  }
  const sign = async (msg) => new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, keys.priv, msg));
  function readCu16(b, o) { let v = 0, s = 0; for (;;) { const x = b[o++]; v |= (x & 0x7f) << s; if (!(x & 0x80)) break; s += 7; } return [v, o]; }

  async function signTransaction(...inputs) {
    await load();
    const out = [];
    for (const { transaction } of inputs) {
      const tx = new Uint8Array(transaction);
      let [n, o] = readCu16(tx, 0); const sigStart = o, msg = tx.slice(o + 64 * n);
      let m = msg[0] & 0x80 ? 1 : 0; const nReq = msg[m]; m += 3;
      let nk; [nk, m] = readCu16(msg, m);
      let idx = -1;
      for (let i = 0; i < Math.min(nk, nReq); i++) { const k = msg.subarray(m + 32 * i, m + 32 * i + 32); if (k.every((x, j) => x === keys.pub[j])) idx = i; }
      if (idx < 0) throw new Error('This transaction is not for the demo wallet');
      const sig = await sign(msg); tx.set(sig, sigStart + 64 * idx);
      out.push({ signedTransaction: tx });
    }
    return out;
  }
  async function signMessage(...inputs) { await load(); const out = []; for (const { message } of inputs) out.push({ signedMessage: message, signature: await sign(message) }); return out; }

  const wallet = {
    version: '1.0.0', name: 'Qift Demo Wallet', chains: CHAINS,
    icon: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#3346ff"/><path d="M9 11h14v10H9z" fill="none" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/><circle cx="20" cy="16" r="1.8" fill="#ff7a5c"/></svg>'),
    get accounts() { return account ? [account] : []; },
    features: {
      'standard:connect': { version: '1.0.0', connect: async () => { await load(); listeners.forEach((f) => f({ accounts: [account] })); return { accounts: [account] }; } },
      'standard:disconnect': { version: '1.0.0', disconnect: async () => {} },
      'standard:events': { version: '1.0.0', on: (ev, fn) => { if (ev !== 'change') return () => {}; listeners.add(fn); return () => listeners.delete(fn); } },
      'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: ['legacy', 0], signTransaction },
      'solana:signMessage': { version: '1.0.0', signMessage },
    },
  };
  const cb = ({ register }) => register(wallet);
  try { window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: cb })); } catch {}
  window.addEventListener('wallet-standard:app-ready', ({ detail }) => cb(detail));
})();
