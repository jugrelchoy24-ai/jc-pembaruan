// J^C Finansial – penyimpanan sinkron (Cloudflare Worker + KV).
// Menyimpan SATU berkas terenkripsi milik Anda. Server tidak pernah melihat isi data (sudah dienkripsi di perangkat).
// Persiapan di Cloudflare:
//   1) Workers & Pages > KV > Create namespace (nama bebas, mis. jc-sync)
//   2) Worker ini > Settings > Bindings > Add > KV namespace: Variable name = JC_SYNC, pilih namespace tadi
//   3) Settings > Variables and Secrets:
//        SYNC_TOKEN    (Secret) kata kunci panjang buatan Anda
//        ALLOW_ORIGIN  (Text)   alamat aplikasi, mis. https://jcfinansial.pages.dev
const MAX = 5_000_000;
function j(o, s, h) { return new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...h } }); }
function sama(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const allow = (env.ALLOW_ORIGIN || "").split(",").map(s => s.trim()).filter(Boolean);
    const okOrigin = allow.length === 0 ? "*" : (allow.includes(origin) ? origin : null);
    const cors = { "Access-Control-Allow-Origin": okOrigin || allow[0] || "null", "Access-Control-Allow-Headers": "Content-Type, X-JC-Token", "Access-Control-Allow-Methods": "GET, PUT, OPTIONS", "Vary": "Origin" };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (okOrigin === null) return j({ error: "Alamat aplikasi tidak diizinkan" }, 403, cors);
    const tok = req.headers.get("X-JC-Token") || "";
    if (!env.SYNC_TOKEN || !sama(tok, env.SYNC_TOKEN)) return j({ error: "Token salah" }, 401, cors);
    if (!env.JC_SYNC) return j({ error: "KV JC_SYNC belum dipasang di Worker" }, 500, cors);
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
