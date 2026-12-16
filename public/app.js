import * as kem from './pq/mlkem.mjs';
import * as dsa from './pq/mldsa.mjs';

const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
// the $QIFT contract address comes from the server's QIFT_MINT setting
let CA = '';
const BR = [['Steam', '#2a475e', '#fff', 'St'], ['Amazon', '#ff9900', '#111', 'Am'], ['PlayStation', '#0070d1', '#fff', 'PS'], ['Apple', '#2b2b2f', '#fff', 'Ap'], ['Xbox', '#107c10', '#fff', 'Xb'], ['Nintendo eShop', '#e60012', '#fff', 'Ni'], ['Google Play', '#01875f', '#fff', 'GP'], ['Netflix', '#b20710', '#fff', 'Nf'], ['Spotify', '#1db954', '#111', 'Sp'], ['Roblox', '#393b3d', '#fff', 'Rb'], ['Uber', '#111', '#fff', 'Ub'], ['Airbnb', '#ff5a5f', '#111', 'Ab'], ['DoorDash', '#ff3008', '#fff', 'DD'], ['Starbucks', '#00704a', '#fff', 'Sb']];
const BN = BR.map((b) => b[0]), VAL = [10, 25, 50, 100];
const S = { cfg: null, prices: {}, bal: null, me: null, wallet: null, account: null, tok: 'SOL', brand: 'Steam', val: 25, busy: false, orders: [], vault: null, ready: false };
const te = new TextEncoder(), td = new TextDecoder();

// ---------- small helpers
const bb = (n) => BR.find((b) => b[0] === n) || BR[0];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (n, sz = 16) => `<svg class="ic" width="${sz}" height="${sz}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const short = (a) => (a && a.length > 10 ? a.slice(0, 4) + '…' + a.slice(-4) : a || '');
const badge = (n) => { const b = bb(n), d = LOGO.brands[b[0]]; return `<i class="bd" style="background:${b[1]};color:${b[2]}" aria-hidden="true">${d ? `<svg viewBox="0 0 24 24" width="58%" height="58%" fill="currentColor"><path d="${d}"/></svg>` : b[3]}</i>`; };
const coin = (s, cls = 'dot') => (LOGO.coins[s] ? `<img class="${cls}" src="${LOGO.coins[s]}" alt="" width="28" height="28">` : `<i class="${cls}" style="background:var(--g);color:#fff"><svg width="16" height="16"><use href="#mk"/></svg></i>`);
const fmt = (n, d = 2) => (n == null || isNaN(n) ? '—' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n === 0 ? '0' : n < 0.01 ? n.toPrecision(3) : n.toFixed(d));
const usd = (n) => '$' + Number(n).toFixed(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h) => new Uint8Array((h.match(/../g) || []).map((x) => parseInt(x, 16)));
const b64 = (u) => { let s = ''; const b = new Uint8Array(u); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58 = (bytes) => { let z = 0; while (z < bytes.length && bytes[z] === 0) z++; let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b); let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } return '1'.repeat(z) + s; };
const sha256 = async (b) => hex(await crypto.subtle.digest('SHA-256', b));
function canon(v) { if (v === null || typeof v !== 'object') return JSON.stringify(v); if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']'; return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'; }
const tk = (s) => S.cfg?.tokens.find((t) => t.symbol === s);
const price = (s) => S.prices[s];
const brandVals = (n) => S.cfg?.brands.find((b) => b.name === n)?.values || [];
const feeRate = () => S.me?.fee ?? S.cfg?.feeTiers.at(-1)[1] ?? 0.015;
const explorer = (sig) => (S.cfg?.explorer && sig ? S.cfg.explorer.includes('{sig}') ? S.cfg.explorer.replace('{sig}', sig) : S.cfg.explorer + sig : null);

class ApiError extends Error { constructor(m, status, code) { super(m); this.status = status; this.code = code; } }
async function api(method, path, body) {
  let r;
  try { r = await fetch(path, { method, headers: { 'content-type': 'application/json', 'x-qift': '1' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' }); }
  catch { throw new ApiError('Can\'t reach Qift, check your connection and try again', 0, 'network'); }
  let j = {}; try { j = await r.json(); } catch {}
  if (!r.ok) { if (r.status === 401 && j.code === 'auth') { S.me = { wallet: null }; renderWalletBtn(); } throw new ApiError(j.error || `Qift answered ${r.status}`, r.status, j.code); }
  return j;
}

// ---------- toasts
const toastBox = $('#toasts');
function toast(kind, title, desc, action) {
  const el = document.createElement('div'); el.className = 'toast ' + kind; el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  const icn = { ok: 'check', err: 'alert', info: 'info' }[kind] || 'info';
  el.innerHTML = `<span class="ti">${ic(icn, 20)}</span><div class="tb"><b>${esc(title)}</b>${desc ? `<span>${esc(desc)}</span>` : ''}${action ? `<a href="${esc(action[1])}" class="ta"${/^https?:/.test(action[1]) ? ' target="_blank" rel="noopener"' : ''}>${esc(action[0])}</a>` : ''}</div><button class="tx" aria-label="Dismiss">${ic('x', 16)}</button>`;
  while (toastBox.children.length >= 3) toastBox.firstElementChild.remove();
  toastBox.appendChild(el);
  const kill = () => { el.classList.add('out'); setTimeout(() => el.remove(), 250); };
  el.querySelector('.tx').addEventListener('click', kill); el.querySelector('.ta')?.addEventListener('click', kill);
  setTimeout(kill, kind === 'err' ? 8000 : 5000);
}
async function copy(text, what) { try { await navigator.clipboard.writeText(text); toast('ok', what + ' copied'); } catch { toast('err', `Couldn't copy the ${what.toLowerCase()}`, 'Your browser blocked clipboard access, select the text and copy it manually'); } }

// ---------- dropdowns
let ddOpen = null;
function dd(id, opts, cur, label) {
  const o = opts.find((x) => x.v === cur) || opts[0];
  $('#' + id).innerHTML = `<button type="button" class="ddb" aria-haspopup="listbox" aria-expanded="false" aria-label="${label}: ${esc(o?.t)}">${o?.h || ''}<span class="ddt">${esc(o?.t)}</span>${ic('chevron', 16)}</button><ul class="ddl" role="listbox" aria-label="${label}" hidden>${opts.map((x) => `<li role="option" tabindex="-1" data-v="${esc(x.v)}" aria-selected="${x.v === cur}" ${x.dis ? 'aria-disabled="true"' : ''}>${x.h}<span>${esc(x.t)}</span>${x.note ? `<small class="tag" style="margin-left:auto">${esc(x.note)}</small>` : ''}${x.v === cur ? ic('check', 16) : ''}</li>`).join('')}</ul>`;
}
function ddToggle(w, open) {
  const b = w.querySelector('.ddb'), l = w.querySelector('.ddl'); if (open === undefined) open = l.hidden;
  if (ddOpen && ddOpen !== w) ddToggle(ddOpen, false);
  l.hidden = !open; b.setAttribute('aria-expanded', open); ddOpen = open ? w : null;
  if (open) (l.querySelector('[aria-selected=true]') || l.firstElementChild).focus();
}
function ddPick(w, v, li) {
  if (li?.getAttribute('aria-disabled') === 'true') return toast('info', `${v} swaps run on mainnet only`, 'On devnet pay with SOL or USDC');
  ddToggle(w, false); const id = w.id;
  if (id === 'dd-tok') S.tok = v; if (id === 'dd-brand') { S.brand = v; fixVal(); } if (id === 'dd-val') S.val = +v;
  render(); $('#' + id + ' .ddb')?.focus();
}
const fixVal = () => { const vs = brandVals(S.brand); if (vs.length && !vs.includes(S.val)) S.val = vs.includes(25) ? 25 : vs[0]; };
document.addEventListener('keydown', (e) => { if (e.target.id === 'mintin' && e.key === 'Enter') { e.preventDefault(); return findToken(); }
  const w = e.target.closest?.('.dd');
  if (!w) { if (e.key === 'Escape') { closeDlg(); if (!S.busy) $('#mod').classList.remove('on'); } return; }
  const l = w.querySelector('.ddl');
  if (e.target.classList.contains('ddb') && ['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); ddToggle(w, true); return; }
  if (e.target.matches('li')) {
    const items = [...l.children], i = items.indexOf(e.target);
    if (e.key === 'ArrowDown') { e.preventDefault(); (items[i + 1] || items[0]).focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); (items[i - 1] || items.at(-1)).focus(); }
    else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); } else if (e.key === 'End') { e.preventDefault(); items.at(-1).focus(); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ddPick(w, e.target.dataset.v, e.target); }
    else if (e.key === 'Escape') { e.preventDefault(); ddToggle(w, false); w.querySelector('.ddb').focus(); }
    else if (e.key === 'Tab') ddToggle(w, false);
  }
});

// ---------- dialogs
let lastFocus = null;
function openDlg(title, html) { lastFocus = document.activeElement; $('#dt').textContent = title; $('#db').innerHTML = html; $('#dlg').classList.add('on'); setTimeout(() => $('#dlg .mb button:not(.tx), #dlg .mb a')?.focus(), 30); }
function otherTokenDlg(msg = '') {
  openDlg('Pay with another token', `<p class="mu sm" style="margin:0 0 12px">Paste the token's mint address. Any token Jupiter can swap to USDC works, if it has enough liquidity</p>
    <input id="mintin" class="inp" placeholder="Token mint address" autocomplete="off" spellcheck="false" style="width:100%;min-height:46px;border-radius:12px;border:1px solid var(--ln);background:rgba(255,255,255,.04);color:var(--ink);padding:0 14px;font:14px 'Geist Mono',monospace">
    <div id="mintout" class="mu sm" style="margin:12px 0;min-height:1.4em" aria-live="polite">${esc(msg)}</div>
    <button class="btn" data-act="findtok" style="width:100%">Find token</button>`);
  setTimeout(() => $('#mintin')?.focus(), 40);
}
async function findToken() {
  const mint = ($('#mintin')?.value || '').trim(), out = $('#mintout');
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) { out.textContent = 'That doesn\'t look like a Solana address'; return; }
  out.textContent = 'Looking it up on Jupiter';
  try {
    const t = await api('GET', '/api/token/' + encodeURIComponent(mint));
    S.found = t;
    out.innerHTML = `<b style="color:var(--ink)">${esc(t.symbol)}</b> ${esc(t.name && t.name !== t.symbol ? '· ' + t.name : '')}<br>${t.usdPrice ? '$' + fmt(t.usdPrice) : 'No price right now'}${t.custom ? (t.verified ? ' · verified on Jupiter' : ' · <span style="color:var(--bad)">not verified on Jupiter, check the address</span>') : ''}${t.payable ? '' : '<br>Swaps run on mainnet only, on devnet pay with SOL or USDC'}`;
    if (t.payable && t.usdPrice) out.insertAdjacentHTML('beforeend', `<button class="btn pri" data-act="usetok" style="width:100%;margin-top:12px">Pay with ${esc(t.symbol)}</button>`);
  } catch (e) { out.textContent = e.message; }
}
function useToken() {
  const t = S.found; if (!t) return;
  let sym = t.symbol; const clash = S.cfg.tokens.find((x) => x.symbol === sym && x.mint !== t.mint);
  if (clash) sym = `${t.symbol} ${t.mint.slice(0, 4)}`;
  if (!tk(sym)) S.cfg.tokens.push({ symbol: sym, mint: t.mint, decimals: t.decimals, payable: t.payable, note: t.note, custom: t.custom });
  S.prices[sym] = t.usdPrice; S.tok = sym; closeDlg(); render();
  toast('ok', `Paying with ${sym}`, 'Jupiter swaps it to USDC in the same transaction');
}
async function loadProof() {
  let p; try { p = await api('GET', '/api/proof'); } catch { $('#pf-r').innerHTML = '<p class="mu sm">Couldn\'t load the live numbers right now</p>'; return; }
  const acct = (a) => p.cluster === 'mainnet' ? `https://solscan.io/account/${a}` : p.cluster === 'devnet' ? `https://solscan.io/account/${a}?cluster=devnet` : '';
  $('#pf-n').textContent = String(p.sealed); $('#pf-v').textContent = `Gift value $${p.sealedUsd.toLocaleString()}${p.mode === 'live' ? '' : p.mode === 'test' ? ' · devnet test codes' : ' · demo codes'}`;
  $('#pf-t').innerHTML = p.treasury ? (acct(p.treasury) ? `<a href="${esc(acct(p.treasury))}" target="_blank" rel="noopener">${esc(p.treasury)}</a>` : esc(p.treasury)) : '—';
  $('#pf-k').textContent = p.receiptKey || '—';
  if (p.source) $('#pf-intro').textContent = 'Live numbers from this server. Every payment below is a Solana transaction you can open on Solscan, every code comes with a receipt anyone can check on Verify, and the code that runs Qift is public';
  $('#pf-s').innerHTML = p.source ? `<a class="btn" href="${esc(p.source)}" target="_blank" rel="noopener">View on GitHub</a>` : '<span class="mu sm">Link coming soon</span>';
  $('#pf-r').innerHTML = p.recent.length ? `<table><thead><tr><th>Card</th><th>Paid with</th><th>When</th><th>Payment</th></tr></thead><tbody>${p.recent.map((o) => `<tr><td>$${o.value} ${esc(o.brand)}${o.kind === 'box' ? ' · box' : ''}</td><td>${esc(o.paid)} ${esc(o.token)}</td><td>${new Date(o.at).toLocaleString()}</td><td>${explorer(o.tx) ? `<a class="mono" href="${esc(explorer(o.tx))}" target="_blank" rel="noopener">${esc(o.tx.slice(0, 8))}…</a>` : `<span class="mono">${esc(o.tx.slice(0, 8))}…</span>`}</td></tr>`).join('')}</tbody></table>` : '<p class="mu sm">No cards delivered yet</p>';
  $('#pf-bbw').hidden = !p.buybacks.length;
  $('#pf-bb').innerHTML = p.buybacks.map((b) => `<p class="sm">$${b.usd} on ${new Date(b.at).toLocaleDateString()} · <a class="mono" href="${esc(explorer(b.signature) || '#')}" target="_blank" rel="noopener">${esc(String(b.signature).slice(0, 8))}…</a></p>`).join('');
}
function closeDlg() { if (!$('#dlg').classList.contains('on')) return; $('#dlg').classList.remove('on'); lastFocus?.focus?.(); }

// ---------- wallets (Wallet Standard, so Phantom, Solflare, Backpack and others all work the same way)
const WALLETS = new Map();
const walletApi = Object.freeze({ register: (...ws) => { for (const w of ws) { if (w?.features?.['standard:connect'] && w.chains?.some((c) => String(c).startsWith('solana:'))) WALLETS.set(w.name, w); } if ($('#dlg').classList.contains('on') && !S.me?.wallet) walletDlg(); return () => {}; } });
addEventListener('wallet-standard:register-wallet', ({ detail }) => { try { detail(walletApi); } catch {} });
dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: walletApi }));
const canUse = (w) => w.features['solana:signTransaction'] && w.features['solana:signMessage'];
const walletList = () => [...WALLETS.values()].filter(canUse).sort((a, b) => (b.name === 'Qift Demo Wallet') - (a.name === 'Qift Demo Wallet'));

function walletError(e, name) {
  const m = String(e?.message || e || '');
  if (e?.code === 4001 || /reject|denied|declin|cancel|closed/i.test(m)) return toast('err', `You declined the request in ${name}`, `Nothing happened, press the button again and approve it in ${name} to continue`);
  if (/network|cluster|chain/i.test(m)) return toast('err', `${name} is on the wrong network`, `Switch ${name} to ${S.cfg.cluster === 'mainnet' ? 'Solana mainnet' : 'Solana devnet'}, then try again`);
  if (/lock/i.test(m)) return toast('err', `${name} is locked`, `Unlock ${name} with your password, then try again`);
  toast('err', `${name} couldn't finish that`, (m ? m.slice(0, 140) + ', ' : '') + 'refresh this page and try again');
}
function walletDlg() {
  if (S.me?.wallet) {
    const demo = S.wallet?.name === 'Qift Demo Wallet';
    openDlg('Your wallet', `<div class="wrow"><span class="code">${short(S.me.wallet)}</span><button class="btn" data-act="copyw">${ic('copy', 20)}Copy address</button></div>
      <p class="mu sm">${S.wallet ? 'Connected with ' + esc(S.wallet.name) : 'Signed in, reconnect your wallet to sign payments'} · fee tier ${(feeRate() * 100).toFixed(2)}%${S.me.qift ? ` · ${fmt(S.me.qift)} $QIFT held` : ''}</p>
      ${demo ? `<button class="btn" data-act="faucet" style="width:100%;margin-bottom:8px">Top up demo funds</button>` : ''}
      <button class="btn" data-act="disc" style="width:100%">Disconnect</button>`);
    return;
  }
  const ws = walletList(), net = S.cfg?.cluster === 'mainnet' ? 'mainnet' : 'devnet';
  openDlg('Connect a wallet', `${ws.length ? ws.map((w) => `<button class="btn wopt" data-wal="${esc(w.name)}">${w.icon ? `<img src="${esc(w.icon)}" width="22" height="22" alt="" style="border-radius:6px">` : ic('wallet', 20)}${esc(w.name)}<span class="tag">${w.name === 'Qift Demo Wallet' ? 'Test funds' : 'Detected'}</span></button>`).join('')
    : `<p class="mu sm" style="margin:0 0 8px">No Solana wallet found in this browser<br>Install <a href="https://phantom.com/download" target="_blank" rel="noopener">Phantom</a> or <a href="https://solflare.com/download" target="_blank" rel="noopener">Solflare</a>, or open qift in your wallet's in-app browser</p>`}
    <p class="tag" style="margin:6px 0 0">${S.cfg?.mode === 'demo' ? 'Demo mode runs on a local test chain, use the Qift Demo Wallet' : S.cfg?.mode === 'test' ? `Test mode runs on Solana ${net}, switch your wallet to ${net} first` : 'You\'ll sign a message to prove the wallet is yours, it can\'t move funds'}</p>`);
}
async function connect(name) {
  const w = WALLETS.get(name); closeDlg(); if (!w) return;
  try {
    const r = await w.features['standard:connect'].connect();
    const acc = (r?.accounts || w.accounts)[0];
    if (!acc) throw new Error('The wallet shared no account');
    S.wallet = w; S.account = acc;
    if (S.me?.wallet !== acc.address) {
      const n = await api('POST', '/api/auth/nonce', { wallet: acc.address });
      const [out] = await w.features['solana:signMessage'].signMessage({ account: acc, message: te.encode(n.message) });
      await api('POST', '/api/auth/verify', { wallet: acc.address, nonce: n.nonce, signature: b58(out.signature) });
    }
    try { localStorage.setItem('qift.wallet', name); } catch {}
    watchWallet(w);
    await afterLogin();
    if (S.cfg.mode === 'demo' && S.bal && S.bal.SOL.ui === 0) await faucet(true);
    toast('ok', `${name} connected`, short(acc.address));
  } catch (e) { if (e instanceof ApiError) toast('err', 'Sign-in failed', e.message); else walletError(e, name); }
}
function watchWallet(w) {
  w.features['standard:events']?.on?.('change', ({ accounts }) => {
    if (!accounts) return;
    if (!accounts.length || accounts[0].address !== S.me?.wallet) { toast('info', 'Your wallet switched accounts', 'Connect again to use the new account'); disconnect(true); }
  });
}
async function afterLogin() { S.me = await api('GET', '/api/me'); S.vault = null; await Promise.all([loadBal(), loadOrders()]); render(); }
async function reconnectSilently() {
  let name; try { name = localStorage.getItem('qift.wallet'); } catch {}
  const w = name && WALLETS.get(name); if (!w || !S.me?.wallet) return;
  try { const acc = w.accounts.find((a) => a.address === S.me.wallet) || (await w.features['standard:connect'].connect({ silent: true }))?.accounts?.find((a) => a.address === S.me.wallet); if (acc) { S.wallet = w; S.account = acc; watchWallet(w); renderWalletBtn(); } } catch {}
}
async function disconnect(quiet) {
  try { await S.wallet?.features['standard:disconnect']?.disconnect(); } catch {}
  try { await api('POST', '/api/auth/logout'); } catch {}
  try { localStorage.removeItem('qift.wallet'); } catch {}
  S.wallet = null; S.account = null; S.me = { wallet: null }; S.bal = null; S.orders = []; S.vault = null;
  closeDlg(); render(); if (location.hash === '#codes') codes(); if (!quiet) toast('info', 'Wallet disconnected');
}
async function needWallet() {
  if (!S.me?.wallet) { walletDlg(); return false; }
  if (!S.wallet) {
    await reconnectSilently();
    if (!S.wallet) { toast('info', 'Reconnect your wallet', 'Pick the wallet you signed in with to sign this payment'); S.me = { wallet: null }; renderWalletBtn(); walletDlg(); return false; }
  }
  return true;
}
async function faucet(silent) {
  try { await api('POST', '/api/demo/faucet', { wallet: S.me.wallet }); await loadBal(); render(); if (!silent) toast('ok', 'Demo funds added', '5 SOL, 500 USDC and test memecoins on the local chain'); }
  catch (e) { toast('err', 'Couldn\'t add demo funds', e.message); }
}

// ---------- the vault: a post-quantum key derived from one wallet signature, so it works on any device
async function vaultKeys(register = true) {
  if (S.vault) return S.vault;
  const addr = S.me.wallet, store = 'qift.vault.' + addr;
  let seed = null;
  try { const s = sessionStorage.getItem(store); if (s) seed = unhex(s); } catch {}
  if (!seed) {
    if (!(await needWallet())) throw new Error('wallet');
    toast('info', 'Approve your vault key', 'One signature creates the key that opens your codes, it can\'t move funds');
    const [out] = await S.wallet.features['solana:signMessage'].signMessage({ account: S.account, message: te.encode(`Qift vault key v1\nWallet: ${addr}`) });
    seed = new Uint8Array(await crypto.subtle.digest('SHA-512', out.signature));
    try { sessionStorage.setItem(store, hex(seed)); } catch {}
  }
  const k = kem.keygen(seed), fp = (await sha256(k.publicKey)).slice(0, 32);
  if (register && S.me.vault !== fp) { await api('POST', '/api/vault', { ek: b64(k.publicKey) }); S.me.vault = fp; }
  S.vault = { ...k, fp };
  return S.vault;
}
async function openSealed(id, sealed) {
  const v = await vaultKeys(false);
  const K = kem.decapsulate(v.secretKey, unb64(sealed.kemCt));
  const base = await crypto.subtle.importKey('raw', K, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: te.encode(id), info: te.encode('qift-seal-v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(sealed.iv), additionalData: te.encode(id) }, key, unb64(sealed.ct));
  return JSON.parse(td.decode(pt));
}

// ---------- data
async function loadBal() { if (!S.me?.wallet) { S.bal = null; return; } try { S.bal = await api('GET', '/api/balances'); } catch (e) { S.bal = null; if (e.status !== 401) toast('err', 'Couldn\'t load your balances', e.message); } }
async function loadOrders() { if (!S.me?.wallet) { S.orders = []; return; } try { S.orders = await api('GET', '/api/orders'); } catch { S.orders = []; } }
async function loadPrices() { try { const keep = Object.fromEntries((S.cfg?.tokens || []).filter((t) => t.custom).map((t) => [t.symbol, S.prices[t.symbol]])); S.prices = { ...keep, ...(await api('GET', '/api/prices')) }; } catch {} }
const balOf = (s) => { const t = tk(s); if (t?.custom) return S.bal ? (S.bal.mints?.[t.mint] ?? 0) : null; return S.bal?.[s]?.ui ?? null; };
const tokParam = () => { const t = tk(S.tok); return t?.custom ? t.mint : S.tok; };

// ---------- quotes
// what the supplier charges for a card value (falls back to the face value)
const supCost = (brand, v) => S.cfg?.brands.find((b) => b.name === brand)?.cost?.[v] ?? v;
const boxCost = (brand) => Math.max(S.cfg.box.price, S.cfg.box.odds.reduce((s, [v, p]) => s + p * supCost(brand, v), 0));
function quote(sym, base, supplier = base) { const f = feeRate(), cost = supplier + base * f, p = price(sym); return { f, cost, sup: supplier, amt: p ? cost / p : null, p, sym }; }
function rows(q, val, label = 'Card value') {
  return `<div class="rr"><span class="mu">${label}</span><span>${usd(val)}</span></div>${q.sup - val > 0.005 ? `<div class="rr"><span class="mu">Supplier price difference</span><span>${usd(q.sup - val)}</span></div>` : ''}<div class="rr"><span class="mu">Swap fee (${(q.f * 100).toFixed(2)}%)</span><span>${usd(val * q.f)}</span></div><div class="rr"><span class="mu">Network fee</span><span>~$0.001</span></div><div class="rr"><span class="mu">Rate</span><span>${q.p ? `1 ${q.sym} = $${fmt(q.p, 4)}` : 'loading'}</span></div><div class="rr big"><span>You pay</span><span>${q.amt != null ? `${fmt(q.amt)} ${q.sym}` : '—'}</span></div>${tk(q.sym) && tk(q.sym).symbol !== 'USDC' && tk(q.sym).symbol !== 'SOL' ? '<p class="tag" style="margin:6px 0 0">Includes a 1% price buffer for the Jupiter swap, the exact amount shows in your wallet</p>' : ''}`;
}

// ---------- rendering
function renderWalletBtn() { $('#conn').innerHTML = S.me?.wallet ? ic('wallet', 20) + short(S.me.wallet) : 'Connect wallet'; }
function home() {
  const toks = S.cfg.tokens;
  $('#tgrid').innerHTML = toks.map((t) => `<button class="tok" aria-pressed="${t.symbol === S.tok}" data-t="${t.symbol}" ${t.payable ? '' : 'aria-disabled="true"'}>${coin(t.symbol)}<span><b>${t.symbol}</b><span>${price(t.symbol) ? '$' + fmt(price(t.symbol), 4) : t.note || '—'}</span></span></button>`).join('');
  $('#hbrand').innerHTML = BN.map((v) => `<button class="pill" aria-pressed="${v === S.brand}" data-v="${v}" ${brandVals(v).length ? '' : 'disabled title="Not available right now"'}>${badge(v)}${v}</button>`).join('');
  $('#hval').innerHTML = VAL.map((v) => `<button class="pill" aria-pressed="${v === S.val}" data-v="${v}" ${brandVals(S.brand).includes(v) ? '' : 'disabled'}>$${v}</button>`).join('');
  $('#htok').innerHTML = toks.filter((t) => t.payable).map((t) => `<button class="pill" aria-pressed="${t.symbol === S.tok}" data-v="${t.symbol}">${coin(t.symbol, 'dot sm2')}${t.symbol}</button>`).join('');
  $('#hrc').innerHTML = `<div class="cb" style="margin-bottom:6px">${badge(S.brand)}<span class="mu sm">${S.brand} gift card</span></div>` + rows(quote(S.tok, S.val, supCost(S.brand, S.val)), S.val);
}
function boxes(el, n) {
  const B = S.cfg.box, odds = B.odds.map(([v, p]) => `<div class="odd"><span>$${v}</span><i><b style="width:${p * 100}%"></b></i><span>${Math.round(p * 100)}%</span></div>`).join('');
  $(el).innerHTML = B.brands.length ? B.brands.slice(0, n).map((b) => { const c = bb(b); return `<div class="card box"><div class="art2" style="background:radial-gradient(120% 100% at 0% 0%,${c[1]},#141633 70%),linear-gradient(135deg,#2c3be0,#ff5a3c)">${badge(b)}</div><div class="row" style="justify-content:space-between"><h3>${b} box</h3><span class="sg" style="font-size:20px">${usd(boxCost(b))}</span></div>${odds}<button class="btn pri" data-box="${b}">Open box</button></div>`; }).join('')
    : '<div class="empty"><p class="mu">Boxes are restocking, check back soon</p></div>';
}
function app() {
  const t = tk(S.tok), q = quote(S.tok, S.val, supCost(S.brand, S.val));
  dd('dd-tok', S.cfg.tokens.map((x) => ({ v: x.symbol, t: x.symbol, h: coin(x.symbol, 'dot sm2'), dis: !x.payable, note: x.payable ? '' : x.note })), S.tok, 'Token to pay with');
  dd('dd-brand', BN.filter((x) => brandVals(x).length).map((x) => ({ v: x, t: x, h: badge(x) })), S.brand, 'Gift card brand');
  dd('dd-val', brandVals(S.brand).map((x) => ({ v: String(x), t: '$' + x, h: '' })), String(S.val), 'Card value');
  $('#gbadge').innerHTML = `<span class="cb">${badge(S.brand)}Gift card</span>`;
  $('#pay').textContent = q.amt != null ? fmt(q.amt) : '—'; $('#payusd').textContent = usd(q.cost);
  const b = balOf(S.tok);
  $('#bal').textContent = !S.me?.wallet ? 'Balance: connect wallet' : b == null ? 'Balance: loading' : `Balance: ${fmt(b)} ${S.tok}`;
  $('#maxb').disabled = !S.me?.wallet || b == null || !q.p;
  $('#adet').innerHTML = rows(q, S.val); $('#btok').textContent = S.tok;
  const g = $('#gob'), hint = $('#ahint'); g.disabled = false; hint.textContent = '';
  if (S.busy && S.busy.kind === 'card') { g.innerHTML = `<span class="spn">${ic('loader', 20)}</span>${esc(S.busy.label)}`; g.disabled = true; g.setAttribute('aria-busy', 'true'); }
  else {
    g.removeAttribute('aria-busy');
    if (!S.me?.wallet) g.innerHTML = ic('wallet', 20) + 'Connect wallet';
    else if (!t?.payable) { g.textContent = `${S.tok} isn't payable here`; g.disabled = true; hint.textContent = t?.note ? `${S.tok}: ${t.note.toLowerCase()}, pick SOL or USDC` : ''; }
    else if (!brandVals(S.brand).includes(S.val)) { g.textContent = 'Pick a card value'; g.disabled = true; }
    else if (S.busy) { g.textContent = 'Finishing your other order'; g.disabled = true; }
    else if (b != null && q.amt != null && q.amt * (S.tok === 'SOL' ? 1 : 1) > b) { g.textContent = `Not enough ${S.tok}`; g.disabled = true; hint.textContent = `You need about ${fmt(q.amt)} ${S.tok} and hold ${fmt(b)}${S.cfg.mode === 'demo' ? ', top up demo funds from your wallet menu' : ', pick a smaller card or another token'}`; }
    else g.textContent = `Swap for ${usd(S.val)} ${S.brand} card`;
  }
  renderWalletBtn(); feed();
}
const ago = (ts) => { const m = Math.round((Date.now() - ts) / 6e4); return m < 1 ? 'now' : m < 60 ? m + 'm' : m < 1440 ? Math.round(m / 60) + 'h' : Math.round(m / 1440) + 'd'; };
const STATUS = { awaiting_signature: 'Waiting for signature', submitted: 'Sending payment', confirming: 'Confirming on Solana', paid: 'Paid, buying your card', fulfilling: 'Buying your card', sealed: 'Sealed', failed: 'Failed, not charged', expired: 'Expired', refund_due: 'Refund due', refunded: 'Refunded', needs_review: 'Delayed, in review' };
function feed() {
  const mine = S.orders.filter((o) => o.status !== 'awaiting_signature').slice(0, 6);
  $('#feed').innerHTML = mine.length ? mine.map((o) => `<div class="fi">${coin(o.token)}<span>${esc(o.payAmount)} ${esc(o.token)} for a <b>${o.value ? '$' + o.value : '$?'} ${esc(o.brand)}</b> ${o.kind === 'box' ? 'box' : 'card'}<br><span class="tag">${esc(STATUS[o.status] || o.status)}</span></span><span class="tag">${ago(o.createdAt)}</span></div>`).join('')
    : `<div class="empty" style="padding:28px 8px"><p class="mu sm" style="margin:0">${S.me?.wallet ? 'Your swaps and box openings show here, make your first swap on the left' : 'Connect a wallet and your swaps and box openings show here'}</p></div>`;
}
let fresh = null;
const revealed = new Map(); // id -> secret, this tab only
function codes() {
  const el = $('#clist');
  if (!S.me?.wallet) { el.innerHTML = `<div class="empty"><h3>Connect your wallet</h3><p class="mu">Your sealed gift codes are tied to your wallet and show here once you connect</p><button class="btn pri" data-act="conn">${ic('wallet', 20)}Connect wallet</button></div>`; return; }
  const list = S.orders.filter((o) => !['awaiting_signature', 'expired'].includes(o.status));
  if (!list.length) { el.innerHTML = `<div class="empty"><h3>No codes yet</h3><p class="mu">Every gift code you buy or win lands here sealed, swap a token or open a box to get your first</p><a class="btn pri" href="#app">Swap to a gift card</a></div>`; return; }
  el.innerHTML = `<table class="tbl"><thead><tr><th>Card</th><th>Code</th><th>Status</th><th class="r">Bought</th><th></th></tr></thead><tbody>${list.map((o) => {
    const sec = revealed.get(o.id), sealed = o.status === 'sealed', link = explorer(o.signature);
    const codeCell = sec ? `${esc(sec.code)}${sec.pin ? `<br><span class="tag">PIN ${esc(sec.pin)}</span>` : ''}` : sealed ? '••••-••••-••••' : `<span class="tag">${esc(o.error || STATUS[o.status])}</span>`;
    const chip = sealed ? (o.openedAt ? `<span class="chip">Revealed ${new Date(o.openedAt).toLocaleDateString()}</span>` : '<span class="chip on">Sealed</span>') : `<span class="chip">${esc(STATUS[o.status] || o.status)}</span>`;
    const acts = sealed ? `${sec ? `<button class="btn" data-copy="${o.id}">${ic('copy', 20)}Copy code</button>` : `<button class="btn pri" data-rev="${o.id}">${ic('lock', 20)}${o.openedAt ? 'Show code' : 'Reveal once'}</button>`} <button class="btn" data-rcpt="${o.id}">Receipt</button>` : link ? `<a class="btn" href="${esc(link)}" target="_blank" rel="noopener">View payment</a>` : '';
    const refund = o.refund ? `<br><span class="tag">Refund ${esc(o.refund.amount)} · ${esc(o.refund.status)}${o.refund.signature && explorer(o.refund.signature) ? ` · <a href="${esc(explorer(o.refund.signature))}" target="_blank" rel="noopener">view</a>` : ''}</span>` : '';
    return `<tr><td><div class="cb">${badge(o.brand)}<span><b>${o.value ? '$' + o.value : '$?'} ${esc(o.brand)}</b><br><span class="tag">${o.kind === 'box' ? 'Box' : 'Swap'} · ${esc(o.payAmount)} ${esc(o.token)}</span>${refund}</span></div></td><td class="code ${o.id === fresh ? 'new' : ''}">${codeCell}</td><td>${chip}</td><td class="r tag">${new Date(o.createdAt).toLocaleString()}</td><td class="r">${acts}</td></tr>`;
  }).join('')}</tbody></table>`;
  fresh = null;
}
function route() {
  let h = location.hash.slice(1) || 'home'; const sub = h === 'fees' || h === 'proof' ? h : null; if (sub) h = 'home';
  const VIEWS = ['home', 'app', 'boxes', 'codes', 'verify']; if (!VIEWS.includes(h)) h = 'home';
  VIEWS.forEach((v) => ($('#v-' + v).style.display = v === h ? 'block' : 'none'));
  $$('.nav a').forEach((a) => a.toggleAttribute('aria-current', a.dataset.r === (sub || h)));
  if (h === 'codes') { codes(); if (S.me?.wallet) loadOrders().then(codes); }
  if (sub) { $('#' + sub).scrollIntoView(); if (sub === 'proof') loadProof(); } else scrollTo(0, 0);
}
function render() { if (!S.cfg) return; home(); app(); boxes('#hbox', 4); boxes('#abox', 8); if (location.hash === '#codes') codes(); }

// ---------- the payment flow, shared by cards and boxes
const busy = (kind, label) => { S.busy = { ...(S.busy || {}), kind, label }; if (kind === 'card') app(); else boxModal(S.busy.brand + ' box', '$?', label, false, false); };
async function payOrder(kind, body) {
  if (!(await needWallet())) return null;
  await vaultKeys(true);
  busy(kind, 'Building your payment');
  const order = await api('POST', '/api/orders', body);
  busy(kind, `Confirm in ${S.wallet.name}`);
  let signed;
  try {
    const [out] = await S.wallet.features['solana:signTransaction'].signTransaction({ account: S.account, transaction: unb64(order.transaction), chain: S.cfg.chain });
    signed = out.signedTransaction;
  } catch (e) { walletError(e, S.wallet.name); return null; }
  busy(kind, kind === 'box' ? 'Paying and opening your box' : 'Paying and buying your card');
  let o = await api('POST', `/api/orders/${order.id}/submit`, { signedTransaction: b64(signed) });
  const labels = { submitted: 'Sending payment', confirming: 'Confirming on Solana', paid: 'Payment confirmed', fulfilling: kind === 'box' ? 'Collapsing the box' : 'Buying your card' };
  const end = Date.now() + 180e3;
  while (!['sealed', 'failed', 'refunded', 'refund_due', 'needs_review', 'expired'].includes(o.status) && Date.now() < end) {
    busy(kind, labels[o.status] || 'Working');
    await sleep(900);
    try { o = await api('GET', `/api/orders/${order.id}`); } catch {}
  }
  return { order, o };
}
async function swap() {
  if (S.busy) return;
  try {
    const r = await payOrder('card', { kind: 'card', brand: S.brand, value: S.val, token: tokParam() });
    if (!r) return;
    const { o } = r, link = explorer(o.signature);
    if (o.status === 'sealed') { fresh = o.id; toast('ok', `Your $${o.value} ${o.brand} code is sealed`, 'Reveal it once in My codes when you\'re ready to use it', ['Open My codes', '#codes']); }
    else if (o.status === 'failed' || o.status === 'expired') toast('err', 'Swap failed, nothing was charged', o.error || 'Try again');
    else if (o.status === 'refunded' || o.status === 'refund_due') toast('err', o.status === 'refunded' ? 'Refunded' : 'Refund on its way', o.error || 'The supplier couldn\'t deliver this card', link ? ['View payment', link] : null);
    else toast('info', 'Still working on it', 'Your order is in My codes and updates there', ['Open My codes', '#codes']);
  } catch (e) { if (e.message !== 'wallet') toast('err', e.code === 'funds' ? 'Not enough balance' : 'Swap didn\'t start, nothing was charged', e.message); }
  finally { S.busy = false; await Promise.all([loadBal(), loadOrders()]); render(); }
}
function boxModal(title, big, text, done, go) { $('#mod').classList.add('on'); $('#mt').textContent = title; $('#mspin').textContent = big; $('#mspin').className = 'spin' + (done ? ' done' : ''); $('#mtx').textContent = text; $('#mclose').hidden = !go; $('#mx').disabled = !done; }
async function openBox(brand, btn) {
  if (S.busy) return;
  const t = tk(S.tok);
  if (!t?.payable) return toast('info', `${S.tok} isn't payable here`, 'Pick SOL or USDC on the Swap page, then open the box again');
  const clientSeed = hex(crypto.getRandomValues(new Uint8Array(16)));
  btn.disabled = true; let spin;
  try {
    S.busy = { kind: 'box', brand, label: '' };
    const r = await payOrder('box', { kind: 'box', brand, token: tokParam(), clientSeed });
    if (!r) { $('#mod').classList.remove('on'); return; }
    const { order, o } = r;
    let i = 0; const sp = $('#mspin'); spin = setInterval(() => (sp.textContent = '$' + VAL[i++ % 4]), 90);
    await sleep(900); clearInterval(spin);
    if (o.status === 'sealed') {
      const okCommit = (await sha256(te.encode(o.box.serverSeed))) === order.box.commit && o.box.clientSeed === clientSeed;
      fresh = o.id;
      boxModal(brand + ' box', '$' + o.value, `Collapsed to a $${o.value} ${brand} card, sealed in My codes${okCommit ? ' · the draw matches the seed Qift committed to before you paid' : ''}`, true, true);
    } else boxModal(brand + ' box', '—', o.status === 'failed' || o.status === 'expired' ? `The box didn't open and nothing was charged: ${o.error || 'try again'}` : o.error || 'Your order is in My codes and updates there', true, o.status !== 'failed');
  } catch (e) { clearInterval(spin); if (e.message === 'wallet') $('#mod').classList.remove('on'); else boxModal(brand + ' box', '—', `The box didn't open and nothing was charged: ${e.message}`, true, false); }
  finally { S.busy = false; btn.disabled = false; await Promise.all([loadBal(), loadOrders()]); render(); }
}

// ---------- reveal and receipts
async function reveal(id, btn) {
  btn.disabled = true; btn.innerHTML = `<span class="spn">${ic('loader', 20)}</span>Opening`;
  try {
    const r = await api('POST', `/api/codes/${id}/open`);
    const secret = await openSealed(id, r.sealed);
    revealed.set(id, secret); fresh = id;
    const o = S.orders.find((x) => x.id === id); if (o) o.openedAt = r.openedAt;
    toast('ok', 'Code revealed', secret.redeem || 'The reveal is now recorded on your receipt');
  } catch (e) { if (e.message !== 'wallet') toast('err', 'Couldn\'t open this code', e instanceof ApiError ? e.message : 'Your vault key didn\'t match, reconnect with the same wallet and try again'); }
  codes();
}
function receiptText(o) { return JSON.stringify({ receipt: o.receipt.payload, signature: o.receipt.signature }, null, 1); }
async function verify(btn) {
  const out = $('#vout'); let r;
  try { r = JSON.parse($('#vin').value); if (!r.receipt || !r.signature) throw 0; } catch { out.innerHTML = `<p class="st bad" style="margin:0">That isn't a valid receipt, open My codes, press Receipt on a code and paste the whole text here</p>`; return; }
  btn.disabled = true; btn.innerHTML = `<span class="spn">${ic('loader', 20)}</span>Checking`;
  out.innerHTML = '<div class="sk" style="height:22px;margin:8px 0"></div>'.repeat(4);
  const chk = []; let st = null;
  try {
    const key = await api('GET', '/api/pq-key');
    chk.push(['Signed by this Qift server', r.receipt.server === key.fingerprint]);
    const sigOk = /^[0-9a-f]+$/.test(r.signature) && dsa.verify(unhex(key.publicKey), te.encode(canon(r.receipt)), unhex(r.signature), te.encode('qift-receipt-v1'));
    chk.push(['ML-DSA-65 signature valid', sigOk]);
    if (r.receipt.box) {
      const b = r.receipt.box, commitOk = (await sha256(te.encode(b.serverSeed))) === b.commit;
      const k = await crypto.subtle.importKey('raw', unhex(b.serverSeed), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const h = new Uint8Array(await crypto.subtle.sign('HMAC', k, te.encode(`${b.clientSeed}:${r.receipt.id}`)));
      const roll = h.slice(0, 6).reduce((a, x) => a * 256 + x, 0) / 2 ** 48;
      let acc = 0, val = b.odds.at(-1)[0]; for (const [v, p] of b.odds) { acc += p; if (roll < acc) { val = v; break; } }
      chk.push(['Box draw matches the committed seed', commitOk && roll === b.roll && val === r.receipt.value]);
    }
    try {
      const s = await api('GET', `/api/receipts/${encodeURIComponent(r.receipt.id)}/status`);
      const sOk = dsa.verify(unhex(key.publicKey), te.encode(canon(s.status)), unhex(s.signature), te.encode('qift-status-v1'));
      st = sOk ? s.status : null; chk.push(['Reveal status signed by Qift', sOk]);
    } catch { chk.push(['Reveal status found', false]); }
  } catch (e) { chk.push(['Reached Qift to check', false]); }
  const all = chk.every((c) => c[1]), link = explorer(r.receipt.paid?.tx);
  out.innerHTML = chk.map(([k, v]) => `<div class="rr"><span>${k}</span><span class="st ${v ? 'ok' : 'bad'}">${v ? 'Pass' : 'Fail'}</span></div>`).join('')
    + `<div class="rr"><span>Card</span><span>$${esc(r.receipt.value)} ${esc(r.receipt.brand)}</span></div>`
    + `<div class="rr"><span>Reveal status</span><span class="st">${st ? (st.state === 'opened' ? 'Revealed ' + new Date(st.openedAt).toLocaleString() : 'Never revealed') : 'Unknown'}</span></div>`
    + `<div class="rr"><span>Payment</span><span>${esc(r.receipt.paid?.amount)} ${esc(r.receipt.paid?.token)}${link ? ` · <a href="${esc(link)}" target="_blank" rel="noopener">view on Solscan</a>` : ''}</span></div>`
    + `<p class="st ${all ? 'ok' : 'bad'}" style="margin:14px 0 0">${all ? 'Valid Qift receipt' : 'Rejected, this receipt was edited or isn\'t from this Qift server, ask the sender for the original'}</p>`;
  btn.disabled = false; btn.textContent = 'Verify';
}

// ---------- the home page seal demo, with real ML-KEM and ML-DSA in the browser
let demo = null;
async function sealDemo(btn) {
  btn.disabled = true; btn.innerHTML = `<span class="spn">${ic('loader', 20)}</span>Sealing`; await sleep(20);
  const rnd = (n) => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return [...crypto.getRandomValues(new Uint8Array(n))].map((x) => a[x % a.length]).join(''); };
  const code = `${rnd(4)}-${rnd(4)}-${rnd(4)}`, k = kem.keygen(), { sharedSecret, cipherText } = kem.encapsulate(k.publicKey);
  const key = await crypto.subtle.importKey('raw', sharedSecret, 'AES-GCM', false, ['encrypt']), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(code)));
  const blob = new Uint8Array([...cipherText.slice(0, 48), ...iv, ...ct]), s = dsa.keygen(), sig = dsa.sign(s.secretKey, blob);
  demo = { blob, sig, pk: s.publicKey };
  $('#dhex').textContent = `Code ${code} → ML-KEM-768 sealed: ${hex(blob).slice(0, 120)}…`;
  $('#dst').className = 'st ' + (dsa.verify(s.publicKey, blob, sig) ? 'ok' : 'bad'); $('#dst').textContent = 'Sealed and ML-DSA-65 signed, verification: valid';
  $('#flipb').disabled = false; btn.disabled = false; btn.textContent = 'Seal a sample code';
}
function flipDemo() {
  if (!demo) return; const bad = demo.blob.slice(); bad[20] ^= 1;
  const ok = dsa.verify(demo.pk, bad, demo.sig);
  $('#dhex').textContent = `One bit flipped: ${hex(bad).slice(0, 120)}…`;
  $('#dst').className = 'st ' + (ok ? 'ok' : 'bad'); $('#dst').textContent = ok ? 'Valid' : 'Rejected, one bit changed and the ML-DSA signature no longer matches';
}
function caUI() {
  CA = S.cfg?.qiftMint || '';
  const set = !!CA;
  $('#cachip').innerHTML = set ? `$QIFT ${short(CA)} <button class="cpy" data-act="copyca" aria-label="Copy contract address">${ic('copy', 16)}</button>` : '$QIFT not launched yet';
  $('#cabar').innerHTML = set ? `<span style="flex:1">Official $QIFT contract address <b class="code">${short(CA)}</b></span><button class="btn" data-act="copyca">${ic('copy', 20)}Copy</button>` : `<span>The official $QIFT contract address goes here at launch, only trust the one shown on this site</span>`;
}

// ---------- clicks
document.addEventListener('click', async (e) => {
  if (ddOpen && !e.target.closest('.dd')) ddToggle(ddOpen, false);
  const li = e.target.closest('.ddl li'); if (li) return ddPick(li.closest('.dd'), li.dataset.v, li);
  const ddb = e.target.closest('.ddb'); if (ddb) return ddToggle(ddb.closest('.dd'));
  if (e.target.id === 'dlg') return closeDlg();
  const el = e.target.closest('button,[data-act]'); if (!el || el.disabled) return; const d = el.dataset;
  if (el.id === 'conn' || d.act === 'conn') return walletDlg();
  if (d.wal) return connect(d.wal); if (d.act === 'disc') return disconnect(); if (d.act === 'faucet') { closeDlg(); return faucet(); }
  if (d.act === 'copyw') return copy(S.me.wallet, 'Wallet address'); if (d.act === 'copyca') return copy(CA, 'Contract address'); if (d.act === 'dx') return closeDlg();
  if (d.act === 'other') return otherTokenDlg(); if (d.act === 'findtok') return findToken(); if (d.act === 'usetok') return useToken();
  if (d.t) { const t = tk(d.t); if (!t.payable) return toast('info', `${d.t} swaps run on mainnet only`, 'On devnet pay with SOL or USDC'); S.tok = d.t; render(); return; }
  if (el.closest('#htok') && d.v) { S.tok = d.v; render(); return; }
  if (el.closest('#hbrand')) { S.brand = d.v; fixVal(); render(); return; } if (el.closest('#hval')) { S.val = +d.v; render(); return; }
  if (d.box) return openBox(d.box, el); if (el.id === 'gob') return S.me?.wallet ? swap() : walletDlg();
  if (el.id === 'maxb') { const b = balOf(S.tok); S.val = [...brandVals(S.brand)].reverse().find((v) => (quote(S.tok, v, supCost(S.brand, v)).amt || Infinity) <= b) || brandVals(S.brand)[0]; render(); return; }
  if (el.id === 'mx' || el.id === 'mclose') { $('#mod').classList.remove('on'); if (el.id === 'mclose') location.hash = 'codes'; return; }
  if (d.rev) return reveal(d.rev, el);
  if (d.copy) return copy(revealed.get(d.copy)?.code, 'Gift code');
  if (d.rcpt) { const o = S.orders.find((x) => x.id === d.rcpt); $('#vin').value = receiptText(o); location.hash = 'verify'; return; }
  if (d.act === 'verify') return verify(el);
  if (d.act === 'last') { const o = S.orders.find((x) => x.receipt); if (!o) { $('#vout').innerHTML = '<p class="mu" style="margin:0">No receipts for this wallet yet, make a swap or open a box first</p>'; return; } $('#vin').value = receiptText(o); return verify($('[data-act=verify]')); }
  if (d.act === 'seal') return sealDemo(el);
  if (d.act === 'flip') return flipDemo();
});

// ---------- decoration
const FAN = [['Netflix', 25, -22], ['Apple', 50, -11], ['Amazon', 100, 11], ['PlayStation', 50, 22], ['Steam', 100, 0]];
$('#fan').innerHTML = FAN.map(([n, v, r], i) => { const b = bb(n), dd2 = LOGO.brands[n], front = r === 0; return `<div class="gcd${front ? ' front' : ''}" style="--r:${r}deg;--d:${i * -1.3}s;z-index:${front ? 9 : (5 - Math.abs(r) / 11) | 0}"><div class="fc" style="color:${b[2]};background:radial-gradient(120% 120% at 100% 0%,rgba(255,255,255,.28),transparent 55%),linear-gradient(140deg,${b[1]},color-mix(in srgb,${b[1]} 45%,#05060a))"><div class="t"><span class="lg"><svg viewBox="0 0 24 24" fill="currentColor"><path d="${dd2}"/></svg></span><span class="nm">${n}<small>Gift card</small></span></div><span class="holo"></span><div class="b"><div><div class="v">$${v}</div><div class="cd">${front ? '••••-••••-••••' : 'sealed'}</div></div><span class="qm"><svg><use href="#mk"/></svg>qift</span></div></div></div>`; }).join('');
const gface = (n, v, i) => { const b = bb(n), d = LOGO.brands[n]; return `<div class="gcd" style="--d:${-i * 0.9}s"><div class="fc" style="color:${b[2]};background:radial-gradient(120% 120% at 100% 0%,rgba(255,255,255,.28),transparent 55%),linear-gradient(140deg,${b[1]},color-mix(in srgb,${b[1]} 45%,#05060a))"><div class="t"><span class="lg"><svg viewBox="0 0 24 24" fill="currentColor"><path d="${d}"/></svg></span><span class="nm">${n}<small>Gift card</small></span></div><span class="holo"></span><div class="b"><div><div class="v">$${v}</div><div class="cd">sealed</div></div><span class="qm"><svg><use href="#mk"/></svg>qift</span></div></div></div>`; };
$('#wall').innerHTML = Array.from({ length: 13 }, (_, c) => { const cards = Array.from({ length: 8 }, (_, k) => gface(BN[(c * 5 + k * 3) % BN.length], VAL[(c + k) % 4], c * 7 + k)).join(''); return `<div class="wcol" style="animation-duration:${60 + c * 9}s">${cards + cards}</div>`; }).join('');
const mqh = BN.map((n) => `<span>${badge(n)}${n}</span>`).join(''); $('#mq').innerHTML = mqh + mqh;
const io = new IntersectionObserver((es) => es.forEach((x) => { if (x.isIntersecting) { x.target.classList.add('in'); io.unobserve(x.target); } }), { threshold: 0.12 });
$$('.rv').forEach((n) => io.observe(n));
const hh = () => document.documentElement.style.setProperty('--hh', $('.top').offsetHeight + 'px'); hh(); new ResizeObserver(hh).observe($('.top'));
const tb = $('.top'), onsc = () => tb.classList.toggle('sc', scrollY > 8); addEventListener('scroll', onsc, { passive: true }); onsc();
caUI();
$('#hrc').innerHTML = '<div class="sk" style="height:200px"></div>'; $('#adet').innerHTML = '<div class="sk" style="height:150px"></div>';
addEventListener('hashchange', route); route();

// ---------- start
async function start() {
  try {
    S.cfg = await api('GET', '/api/config');
  } catch (e) { toast('err', 'Qift couldn\'t load', e.message); return; }
  caUI();
  const mb = document.createElement('div'); mb.className = 'modebar';
  const notes = { demo: 'Demo mode · local test chain, test funds and test gift codes, nothing here has value', test: 'Test mode · Solana devnet and test gift codes, nothing here has value', live: '' };
  if (notes[S.cfg.mode]) { mb.textContent = notes[S.cfg.mode]; $('.top').appendChild(mb); }
  if ($('#supname')) $('#supname').textContent = S.cfg.supplierName || 'our gift card supplier';
  $('#modenote').textContent = S.cfg.mode === 'live' ? 'Codes are real and delivered sealed to your wallet' : notes[S.cfg.mode];
  $('#foot').textContent = S.cfg.mode === 'live' ? 'Qift' : S.cfg.mode === 'demo' ? 'Demo build' : 'Devnet test build';
  if (S.cfg.mode === 'demo') { const s = document.createElement('script'); s.src = '/demo-wallet.js'; document.head.appendChild(s); }
  if (!S.cfg.supplierOk) toast('err', 'Gift cards are unavailable right now', 'The supplier isn\'t answering, try again in a few minutes');
  if (!tk(S.tok)?.payable) S.tok = 'SOL'; fixVal();
  await loadPrices();
  try { S.me = await api('GET', '/api/me'); } catch { S.me = { wallet: null }; }
  if (S.me.wallet) { await Promise.all([loadBal(), loadOrders()]); setTimeout(reconnectSilently, 400); }
  S.ready = true; render(); route(); loadProof();
  if (S.cfg.source) $('#foot').insertAdjacentHTML('afterend', ` · <a href="${esc(S.cfg.source)}" target="_blank" rel="noopener" style="color:inherit">source code</a>`);
  const DONE = ['sealed', 'failed', 'expired', 'refunded'];
  setInterval(async () => { if (location.hash === '#codes' && !S.busy && S.me?.wallet && S.orders.some((o) => !DONE.includes(o.status) && o.status !== 'awaiting_signature')) { await loadOrders(); codes(); } }, 4000);
  setInterval(async () => { await loadPrices(); if (!S.busy) { if (S.me?.wallet) await loadBal(); render(); } }, 30000);
}
start();
