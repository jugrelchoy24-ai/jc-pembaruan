// J^C Finansial – penyimpanan sinkron (Cloudflare Worker + KV).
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
function j(o, s, h) { return new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...h } }); }
function sama(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const allow = (env.ALLOW_ORIGIN || "").split(",").map(s => s.trim()).filter(Boolean);
    const okOrigin = allow.length === 0 ? "*" : (allow.includes(origin) ? origin : null);
    const cors = { "Access-Control-Allow-Origin": okOrigin || allow[0] || "null", "Access-Control-Allow-Headers": "Content-Type, X-JC-Token", "Access-Control-Allow-Methods": "GET, PUT, DELETE, OPTIONS", "Vary": "Origin" };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (okOrigin === null) return j({ error: "Alamat aplikasi tidak diizinkan" }, 403, cors);
    const tok = req.headers.get("X-JC-Token") || "";
    if (!env.SYNC_TOKEN || !sama(tok, env.SYNC_TOKEN)) return j({ error: "Token salah" }, 401, cors);
    if (!env.JC_SYNC) return j({ error: "KV JC_SYNC belum dipasang di Worker" }, 500, cors);
    const u = new URL(req.url);
    if (u.pathname.replace(/\/+$/, "") === "/backup") return backup(req, env, u, cors);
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
