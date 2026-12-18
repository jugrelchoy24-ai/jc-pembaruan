// J^C Finansial – penyimpanan sinkron (Cloudflare Worker + KV).
// v4: + notifikasi saat aplikasi ditutup (Web Push, cron setiap 5 menit).
// v6: emas dunia punya sumber cadangan (CoinGecko, lalu xaus.com x kurs USD/IDR) bila CoinGecko membatasi (429).
// v5: + harga emas otomatis (emas dunia per gram dan Antam jual/buyback) lewat GET /emas, dan alarm emas ikut dipantau cron.
// Menyimpan SATU berkas terenkripsi milik Anda. Server tidak pernah melihat isi data (sudah dienkripsi di perangkat).
// Persiapan di Cloudflare:
//   1) Workers & Pages > KV > Create namespace (nama bebas, mis. jc-sync)
//   2) Worker ini > Settings > Bindings > Add > KV namespace: Variable name = JC_SYNC, pilih namespace tadi
//   3) Settings > Variables and Secrets:
//        SYNC_TOKEN    (Secret) kata kunci panjang buatan Anda
//        ALLOW_ORIGIN  (Text)   alamat aplikasi, mis. https://jcfinansial.pages.dev
const MAX = 5_000_000;
const KEEP_MANUAL = 10; // cadangan manual terakhir
const KEEP_AUTO = 40;   // cadangan otomatis (perubahan, keluar, ditutup) terakhir
const KINDS = ["manual", "otomatis", "keluar", "tutup"];
function terenkripsi(s) { try { const e = JSON.parse(s); return !!e && typeof e.ct === "string" && typeof e.iv === "string" && typeof e.s === "string"; } catch (x) { return false; } }
async function backup(req, env, u, cors) {
  const idOk = id => /^bk:[0-9TZ:.\-]+$/.test(id || "");
  if (req.method === "GET") {
    const id = u.searchParams.get("id");
    if (id) {
      if (!idOk(id)) return j({ error: "id salah" }, 400, cors);
      const raw = await env.JC_SYNC.get(id);
      if (!raw) return j({ error: "Tidak ditemukan" }, 404, cors);
      return j(JSON.parse(raw), 200, cors);
    }
    const l = await env.JC_SYNC.list({ prefix: "bk:" });
    const items = l.keys.map(k => { const m = k.metadata || {}; return { id: k.name, t: m.t || k.name.slice(3), size: m.size || 0, kind: m.kind || "manual", note: m.note || "", csv: !!m.csv }; }).sort((a, b) => b.id.localeCompare(a.id));
    return j({ items, keep: { manual: KEEP_MANUAL, auto: KEEP_AUTO } }, 200, cors);
  }
  if (req.method === "PUT") {
    if (Number(req.headers.get("Content-Length") || 0) > 2 * MAX + 2000) return j({ error: "Data terlalu besar" }, 413, cors);
    let b; try { b = await req.json(); } catch (e) { return j({ error: "Format salah" }, 400, cors); }
    if (typeof b.blob !== "string" || b.blob.length < 20 || b.blob.length > MAX) return j({ error: "Data tidak valid" }, 400, cors);
    // hanya terima salinan TERENKRIPSI (punya ct, iv, s). Data polos ditolak.
    if (!terenkripsi(b.blob)) return j({ error: "Hanya cadangan terenkripsi yang diterima" }, 400, cors);
    let csv = null;
    if (b.csv != null) {
      if (typeof b.csv !== "string" || b.csv.length > MAX || !terenkripsi(b.csv)) return j({ error: "CSV harus terenkripsi" }, 400, cors);
      csv = b.csv;
    }
    const kind = KINDS.includes(b.kind) ? b.kind : "manual";
    const note = String(b.note || "").slice(0, 140);
    const t = new Date().toISOString(), id = "bk:" + t;
    await env.JC_SYNC.put(id, JSON.stringify({ id, t, kind, note, blob: b.blob, csv }), { metadata: { t, size: b.blob.length, kind, note, csv: !!csv } });
    const l = await env.JC_SYNC.list({ prefix: "bk:" });
    const urut = l.keys.slice().sort((a, c) => c.name.localeCompare(a.name));
    const man = urut.filter(k => ((k.metadata || {}).kind || "manual") === "manual");
    const aut = urut.filter(k => ((k.metadata || {}).kind || "manual") !== "manual");
    for (const k of man.slice(KEEP_MANUAL)) await env.JC_SYNC.delete(k.name);
    for (const k of aut.slice(KEEP_AUTO)) await env.JC_SYNC.delete(k.name);
    return j({ id, t, size: b.blob.length, kind, backup: true }, 200, cors);
  }
  if (req.method === "DELETE") {
    const id = u.searchParams.get("id");
    if (!idOk(id)) return j({ error: "id salah" }, 400, cors);
    await env.JC_SYNC.delete(id);
    return j({ ok: true }, 200, cors);
  }
  return j({ error: "Metode tidak didukung" }, 405, cors);
}

// ---------- NOTIFIKASI SAAT APLIKASI DITUTUP (Web Push) ----------
// Server hanya tahu: koin, arah dan harga target alarm. Tidak ada data keuangan lain.
const CGID = { BTC: "bitcoin", ETH: "ethereum", BNB: "binancecoin", SOL: "solana", XRP: "ripple", ADA: "cardano", DOGE: "dogecoin", TRX: "tron", TON: "the-open-network", AVAX: "avalanche-2", DOT: "polkadot", LINK: "chainlink", LTC: "litecoin", SHIB: "shiba-inu", USDT: "tether", USDC: "usd-coin", BCH: "bitcoin-cash", XLM: "stellar", ATOM: "cosmos", NEAR: "near", APT: "aptos", ARB: "arbitrum", OP: "optimism", PEPE: "pepe", SUI: "sui" };
const enc = new TextEncoder();
/* ---------- harga emas (v5) ---------- */
const VER = 6;
const EMAS = { EMASDUNIA: "Emas dunia", EMASANTAM: "Emas Antam jual", EMASBUYBACK: "Antam buyback" };
const GRAM_OZ = 31.1034768;
function angka(t) { return +String(t).replace(/[^0-9]/g, ""); }
function bersihHtml(h) { return String(h).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/gi, " ").replace(/\s+/g, " "); }
function hariIni() { return new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10); }
function selisihHari(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 864e5); }
// Emas dunia, urutan sumber: (1) PAX Gold di CoinGecko (1 token = 1 troy ounce), (2) harga emas spot xaus.com (US$/oz) dikali kurs USD/IDR.
async function jsonDari(u, ket) {
  const r = await fetch(u, { headers: { "Accept": "application/json", "User-Agent": "jc-finansial" } });
  if (!r.ok) throw new Error(ket + " " + r.status);
  return r.json();
}
async function kursUsdIdr() {
  try { const d = await jsonDari("https://api.frankfurter.dev/v1/latest?base=USD&symbols=IDR", "Kurs"); const v = d && d.rates && +d.rates.IDR; if (v > 5000 && v < 100000) return v; } catch (e) { }
  try { const d = await jsonDari("https://open.er-api.com/v6/latest/USD", "Kurs"); const v = d && d.rates && +d.rates.IDR; if (v > 5000 && v < 100000) return v; } catch (e) { }
  return 0;
}
async function emasDunia() {
  const galat = [];
  try {
    const d = await jsonDari("https://api.coingecko.com/api/v3/simple/price?ids=pax-gold&vs_currencies=idr,usd", "CoinGecko"), x = d && d["pax-gold"], idr = x && +x.idr;
    if (idr > 0) return { perGram: Math.round(idr / GRAM_OZ), usdOz: +x.usd > 0 ? Math.round(+x.usd * 100) / 100 : null, sumber: "CoinGecko (PAX Gold)" };
    galat.push("CoinGecko: harga kosong");
  } catch (e) { galat.push(String(e && e.message || "CoinGecko: jaringan").slice(0, 30)); }
  try {
    const d = await jsonDari("https://xaus.com/api/v1/spot", "xaus"), usd = d && +d.spot_usd_oz;
    if (usd > 100 && usd < 100000) {
      const k = await kursUsdIdr();
      if (k > 0) return { perGram: Math.round(usd * k / GRAM_OZ), usdOz: Math.round(usd * 100) / 100, sumber: "xaus.com (emas spot) x kurs USD/IDR" };
      galat.push("kurs USD/IDR tidak terbaca");
    } else galat.push("xaus: data tidak terbaca");
  } catch (e) { galat.push(String(e && e.message || "xaus: jaringan").slice(0, 30)); }
  return { galat: galat.join("; ").slice(0, 100) };
}
// Kontan menampilkan data Logam Mulia sebagai baris: "18/12/2026 GOLD Rp 2.473.000" dan "18/12/2026 BUYBACK Rp 2.205.000".
function uraiKontan(html) {
  const t = bersihHtml(html), re = /(\d{2})\/(\d{2})\/(\d{4})\s+(GOLD|BUYBACK)\s+Rp\s*([\d.,]+)/gi;
  let m, jual = null, bb = null;
  while ((m = re.exec(t))) {
    const tgl = m[3] + "-" + m[2] + "-" + m[1], v = angka(m[5]);
    if (!(v > 100000 && v < 50000000)) continue;
    if (m[4].toUpperCase() === "GOLD") { if (!jual || tgl > jual.tgl) jual = { v, tgl }; }
    else if (!bb || tgl > bb.tgl) bb = { v, tgl };
  }
  return { jual, bb };
}
// Cadangan: situs resmi Logam Mulia, baris "1 gr <harga dasar> <harga + pajak>".
function uraiLogam(html) {
  const t = bersihHtml(html), m = /\b1\s*gr\b\s*(?:Rp\s*)?([\d.,]{7,12})/i.exec(t);
  if (!m) return null; const v = angka(m[1]);
  return v > 100000 && v < 50000000 ? { v, tgl: hariIni() } : null;
}
async function ambilTeks(u, ket) {
  const r = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0 (compatible; jc-finansial)", "Accept": "text/html" }, cf: { cacheTtl: 300, cacheEverything: true } });
  if (!r.ok) throw new Error(ket + " " + r.status);
  return r.text();
}
async function emasAntam() {
  const galat = []; let kon = null;
  try { kon = uraiKontan(await ambilTeks("https://pusatdata.kontan.co.id/amp/market/logam_mulia", "Kontan")); if (!kon.jual) galat.push("Kontan: data tidak terbaca"); } catch (e) { galat.push(String(e && e.message || "Kontan: jaringan").slice(0, 40)); }
  let jual = kon && kon.jual, bb = kon && kon.bb, sumber = "Kontan (data Logam Mulia)";
  if (!jual || selisihHari(jual.tgl, hariIni()) > 4) {
    try { const lm = uraiLogam(await ambilTeks("https://www.logammulia.com/id/harga-emas-hari-ini", "Logam Mulia")); if (lm) { jual = lm; sumber = "logammulia.com"; } else galat.push("Logam Mulia: data tidak terbaca"); } catch (e) { galat.push(String(e && e.message || "Logam Mulia: jaringan").slice(0, 40)); }
  }
  if (!jual) return { galat: galat.join("; ") || "tidak terbaca" };
  return { jual: jual.v, tglJual: jual.tgl, buyback: bb ? bb.v : null, tglBuyback: bb ? bb.tgl : null, sumber, ...(galat.length ? { catatan: galat.join("; ") } : {}) };
}
async function ambilEmas(perlu) {
  perlu = perlu || { dunia: true, antam: true };
  const [d, a] = await Promise.all([perlu.dunia ? emasDunia() : null, perlu.antam ? emasAntam() : null]);
  return { t: new Date().toISOString(), dunia: d, antam: a };
}
function b64u(buf) { const b = new Uint8Array(buf); let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
function ub64u(t) { t = String(t).replace(/-/g, "+").replace(/_/g, "/"); while (t.length % 4) t += "="; const s = atob(t), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
function cat(...a) { let n = 0; a.forEach(x => n += x.length); const o = new Uint8Array(n); let p = 0; a.forEach(x => { o.set(x, p); p += x.length; }); return o; }
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}
// RFC 8291 (aes128gcm). opsi test: salt, ephJwk (kunci tetap, hanya untuk uji).
async function enkripsiPush(sub, teks, test) {
  const ua = ub64u(sub.keys.p256dh), auth = ub64u(sub.keys.auth);
  let eph;
  if (test && test.ephJwk) {
    eph = { privateKey: await crypto.subtle.importKey("jwk", test.ephJwk, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) };
    const pj = { ...test.ephJwk }; delete pj.d; pj.key_ops = []; eph.publicKey = await crypto.subtle.importKey("jwk", pj, { name: "ECDH", namedCurve: "P-256" }, true, []);
  } else eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, eph.privateKey, 256));
  const prk = await hkdf(auth, secret, cat(enc.encode("WebPush: info\0"), ua, asPub), 32);
  const salt = (test && test.salt) || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, prk, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, prk, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(enc.encode(teks), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([asPub.length]), asPub, ct);
}
async function vapidKeys(env) {
  const raw = await env.JC_SYNC.get("vapid");
  if (raw) { try { return JSON.parse(raw); } catch (e) { } }
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  const pub = b64u(await crypto.subtle.exportKey("raw", kp.publicKey));
  const o = { jwk, pub };
  await env.JC_SYNC.put("vapid", JSON.stringify(o));
  return o;
}
async function vapidJwt(v, endpoint, now) {
  const aud = new URL(endpoint).origin;
  const h = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const c = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor((now || Date.now()) / 1000) + 12 * 3600, sub: "mailto:admin@jc-finansial.invalid" })));
  const key = await crypto.subtle.importKey("jwk", v.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(h + "." + c));
  return h + "." + c + "." + b64u(sig);
}
async function kirimPush(env, v, sub, payload) {
  const body = await enkripsiPush(sub, JSON.stringify(payload));
  const jwt = await vapidJwt(v, sub.endpoint);
  const r = await fetch(sub.endpoint, { method: "POST", headers: { "Authorization": "vapid t=" + jwt + ", k=" + v.pub, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", "TTL": "86400", "Urgency": "high" }, body });
  return r.status;
}
async function ambilJson(env, k, def) { const r = await env.JC_SYNC.get(k); if (!r) return def; try { return JSON.parse(r); } catch (e) { return def; } }
function subOk(s) { return s && typeof s.endpoint === "string" && /^https:\/\//.test(s.endpoint) && s.endpoint.length < 600 && s.keys && typeof s.keys.p256dh === "string" && typeof s.keys.auth === "string"; }
function rpf(n) { return "Rp" + (n >= 1000 ? Math.round(n) : n).toLocaleString("id-ID", { maximumFractionDigits: n >= 1000 ? 0 : n >= 1 ? 4 : 8 }); }
async function push(req, env, u, cors) {
  const p = u.pathname.replace(/\/+$/, "");
  if (p === "/push/key" && req.method === "GET") { const v = await vapidKeys(env); return j({ key: v.pub }, 200, cors); }
  if (p === "/push/status" && req.method === "GET") { const s = await ambilJson(env, "push:subs", []); const a = await ambilJson(env, "push:alarms", []); const l = await ambilJson(env, "push:last", null); return j({ perangkat: s.length, alarm: a.length, terakhir: l, v: VER }, 200, cors); }
  if (p === "/push/sub") {
    if (req.method === "PUT") {
      let b; try { b = await req.json(); } catch (e) { return j({ error: "Format salah" }, 400, cors); }
      let subs = await ambilJson(env, "push:subs", []);
      if (b.sub !== undefined) {
        if (!subOk(b.sub)) return j({ error: "Langganan tidak valid" }, 400, cors);
        subs = subs.filter(s => s.endpoint !== b.sub.endpoint); subs.unshift({ endpoint: b.sub.endpoint, keys: { p256dh: b.sub.keys.p256dh, auth: b.sub.keys.auth }, t: new Date().toISOString() }); subs = subs.slice(0, 6);
        await env.JC_SYNC.put("push:subs", JSON.stringify(subs));
      }
      if (b.alarms !== undefined) {
        if (!Array.isArray(b.alarms) || b.alarms.length > 100) return j({ error: "Alarm tidak valid" }, 400, cors);
        const al = b.alarms.map(a => ({ id: String(a.id || "").slice(0, 60), s: String(a.s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12), arah: a.arah === "bawah" ? "bawah" : "atas", h: +a.h, ket: String(a.ket || "").slice(0, 40) })).filter(a => a.id && a.s && a.h > 0);
        await env.JC_SYNC.put("push:alarms", JSON.stringify(al));
      }
      return j({ ok: true, perangkat: subs.length, v: VER }, 200, cors);
    }
    if (req.method === "DELETE") {
      const e = u.searchParams.get("e") || "";
      let subs = await ambilJson(env, "push:subs", []); subs = e ? subs.filter(s => s.endpoint !== e) : [];
      await env.JC_SYNC.put("push:subs", JSON.stringify(subs));
      if (!subs.length) { await env.JC_SYNC.delete("push:fired"); }
      return j({ ok: true, perangkat: subs.length }, 200, cors);
    }
  }
  if (p === "/push/test" && req.method === "POST") {
    const v = await vapidKeys(env), subs = await ambilJson(env, "push:subs", []);
    if (!subs.length) return j({ error: "Belum ada perangkat terdaftar" }, 400, cors);
    let ok = 0; const hidup = [];
    for (const s of subs) { let st = 0; try { st = await kirimPush(env, v, s, { judul: "J^C Finansial", isi: "Notifikasi berhasil. Alarm harga akan sampai walau aplikasi ditutup.", tag: "uji", url: "./#kripto" }); } catch (e) { } if (st >= 200 && st < 300) { ok++; hidup.push(s); } else if (st !== 404 && st !== 410) hidup.push(s); }
    if (hidup.length !== subs.length) await env.JC_SYNC.put("push:subs", JSON.stringify(hidup));
    return j({ terkirim: ok, perangkat: hidup.length }, ok ? 200 : 502, cors);
  }
  return j({ error: "Metode tidak didukung" }, 405, cors);
}
async function idKoin(env, sym, cache) {
  if (CGID[sym]) return CGID[sym];
  if (cache[sym] !== undefined) return cache[sym];
  try {
    const r = await fetch("https://api.coingecko.com/api/v3/search?query=" + encodeURIComponent(sym), { headers: { "Accept": "application/json", "User-Agent": "jc-finansial" } });
    if (r.ok) { const d = await r.json(); const l = (d.coins || []).filter(x => String(x.symbol).toUpperCase() === sym).sort((a, b) => (a.market_cap_rank || 1e9) - (b.market_cap_rank || 1e9)); cache[sym] = l[0] ? l[0].id : ""; return cache[sym]; }
  } catch (e) { }
  return "";
}
async function periksaAlarm(env) {
  const al = await ambilJson(env, "push:alarms", []), subs = await ambilJson(env, "push:subs", []);
  if (!al.length || !subs.length) return { alarm: al.length, terkirim: 0 };
  const cache = await ambilJson(env, "push:idcache", {}), cache0 = JSON.stringify(cache);
  const syms = [...new Set(al.filter(a => !EMAS[a.s]).map(a => a.s))], peta = {};
  for (const s of syms) { const id = await idKoin(env, s, cache); if (id) peta[id] = s; }
  if (JSON.stringify(cache) !== cache0) await env.JC_SYNC.put("push:idcache", JSON.stringify(cache));
  const ids = Object.keys(peta); let hrg = {};
  if (ids.length) { try { const r = await fetch("https://api.coingecko.com/api/v3/simple/price?vs_currencies=idr&ids=" + ids.map(encodeURIComponent).join(","), { headers: { "Accept": "application/json", "User-Agent": "jc-finansial" } }); if (r.ok) { const d = await r.json(); ids.forEach(id => { if (d[id] && +d[id].idr > 0) hrg[peta[id]] = +d[id].idr; }); } } catch (e) { } }
  const perlu = { dunia: al.some(a => a.s === "EMASDUNIA"), antam: al.some(a => a.s === "EMASANTAM" || a.s === "EMASBUYBACK") };
  if (perlu.dunia || perlu.antam) {
    const g = await ambilEmas(perlu);
    if (g.dunia && g.dunia.perGram > 0) hrg.EMASDUNIA = g.dunia.perGram;
    if (g.antam && g.antam.jual > 0) hrg.EMASANTAM = g.antam.jual;
    if (g.antam && g.antam.buyback > 0) hrg.EMASBUYBACK = g.antam.buyback;
  }
  if (!Object.keys(hrg).length) return { alarm: al.length, terkirim: 0, galat: "harga tidak terambil" };
  const fired = await ambilJson(env, "push:fired", {}), fired0 = JSON.stringify(fired), baru = {}, kirim = [];
  for (const a of al) {
    const p = hrg[a.s]; if (!(p > 0)) { if (fired[a.id]) baru[a.id] = fired[a.id]; continue; }
    const kena = a.arah === "atas" ? p >= a.h : p <= a.h, kunci = a.arah + ":" + a.h, em = EMAS[a.s], sat = em ? "/g" : "";
    if (kena) { if (fired[a.id] === kunci) baru[a.id] = kunci; else { baru[a.id] = kunci; kirim.push({ judul: "🔔 " + (em || a.s) + (a.arah === "atas" ? " naik ke " : " turun ke ") + rpf(a.h) + sat, isi: (a.ket ? a.ket + ". " : "") + "Harga kini " + rpf(p) + sat + ".", tag: a.id, url: em ? "./#emas" : "./#kripto" }); } }
  }
  if (JSON.stringify(baru) !== fired0) await env.JC_SYNC.put("push:fired", JSON.stringify(baru));
  let terkirim = 0;
  if (kirim.length) {
    const v = await vapidKeys(env), hidup = [];
    for (const s of subs) { let adaOk = false, mati = false; for (const m of kirim.slice(0, 8)) { let st = 0; try { st = await kirimPush(env, v, s, m); } catch (e) { } if (st >= 200 && st < 300) { adaOk = true; terkirim++; } else if (st === 404 || st === 410) { mati = true; break; } } if (!mati) hidup.push(s); }
    if (hidup.length !== subs.length) await env.JC_SYNC.put("push:subs", JSON.stringify(hidup));
    await env.JC_SYNC.put("push:last", JSON.stringify({ t: new Date().toISOString(), n: kirim.length }));
  }
  return { alarm: al.length, terkirim };
}
function j(o, s, h) { return new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...h } }); }
function sama(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
export default {
  _uji: { enkripsiPush, periksaAlarm, vapidJwt, uraiKontan, uraiLogam, emasDunia, emasAntam, ambilEmas },
  async scheduled(event, env, ctx) { ctx.waitUntil(periksaAlarm(env)); },
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const allow = (env.ALLOW_ORIGIN || "").split(",").map(s => s.trim()).filter(Boolean);
    const okOrigin = allow.length === 0 ? "*" : (allow.includes(origin) ? origin : null);
    const cors = { "Access-Control-Allow-Origin": okOrigin || allow[0] || "null", "Access-Control-Allow-Headers": "Content-Type, X-JC-Token", "Access-Control-Allow-Methods": "GET, PUT, POST, DELETE, OPTIONS", "Vary": "Origin" };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (okOrigin === null) return j({ error: "Alamat aplikasi tidak diizinkan" }, 403, cors);
    const tok = req.headers.get("X-JC-Token") || "";
    if (!env.SYNC_TOKEN || !sama(tok, env.SYNC_TOKEN)) return j({ error: "Token salah" }, 401, cors);
    const u = new URL(req.url);
    if (u.pathname.replace(/\/+$/, "") === "/emas" && req.method === "GET") return j(await ambilEmas({ dunia: true, antam: true }), 200, cors);
    if (!env.JC_SYNC) return j({ error: "KV JC_SYNC belum dipasang di Worker" }, 500, cors);
    if (u.pathname.replace(/\/+$/, "") === "/backup") return backup(req, env, u, cors);
    if (u.pathname.indexOf("/push/") === 0) return push(req, env, u, cors);
    let cur = { rev: 0, blob: null, updated: null };
    const raw = await env.JC_SYNC.get("state");
    if (raw) { try { cur = JSON.parse(raw); } catch (e) { } }
    if (req.method === "GET") {
      if (new URL(req.url).searchParams.get("meta")) return j({ rev: cur.rev, updated: cur.updated }, 200, cors);
      return j(cur, 200, cors);
    }
    if (req.method === "PUT") {
      if (Number(req.headers.get("Content-Length") || 0) > MAX + 1000) return j({ error: "Data terlalu besar" }, 413, cors);
      let b; try { b = await req.json(); } catch (e) { return j({ error: "Format salah" }, 400, cors); }
      if (typeof b.blob !== "string" || b.blob.length < 20 || b.blob.length > MAX || !Number.isInteger(b.rev)) return j({ error: "Data tidak valid" }, 400, cors);
      if (b.rev !== cur.rev) return j({ error: "Konflik: server sudah berubah", rev: cur.rev, updated: cur.updated }, 409, cors);
      const n = { rev: cur.rev + 1, blob: b.blob, updated: new Date().toISOString() };
      await env.JC_SYNC.put("state", JSON.stringify(n));
      return j({ rev: n.rev, updated: n.updated }, 200, cors);
    }
    return j({ error: "Metode tidak didukung" }, 405, cors);
  }
};
