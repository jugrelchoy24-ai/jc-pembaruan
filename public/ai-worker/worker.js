// J^C Finansial – perantara AI (Cloudflare Worker).
// Kunci API Anthropic disimpan sebagai SECRET di Cloudflare, tidak pernah ada di aplikasi.
// Variabel yang perlu diisi di Cloudflare (Settings > Variables and Secrets):
//   ANTHROPIC_KEY  (Secret)  kunci API Anthropic Anda
//   APP_TOKEN      (Secret)  kata kunci panjang buatan Anda; sama dengan yang diisi di aplikasi
//   ALLOW_ORIGIN   (Text)    alamat aplikasi, mis. https://jcfinansial.pages.dev  (boleh lebih dari satu, pisah koma)
// Opsional: MODEL_QUICK, MODEL_DEFAULT, MODEL_COMPLEX untuk mengganti model.
const MAX_BODY = 4_000_000, MAX_TOKENS = 1500;
function j(o, s, h) { return new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", ...h } }); }
function sama(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const allow = (env.ALLOW_ORIGIN || "").split(",").map(s => s.trim()).filter(Boolean);
    const okOrigin = allow.length === 0 ? "*" : (allow.includes(origin) ? origin : null);
    const cors = { "Access-Control-Allow-Origin": okOrigin || allow[0] || "null", "Access-Control-Allow-Headers": "Content-Type, X-JC-Token", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return j({ error: "Metode tidak didukung" }, 405, cors);
    if (okOrigin === null) return j({ error: "Alamat aplikasi tidak diizinkan" }, 403, cors);
    const tok = req.headers.get("X-JC-Token") || "";
    if (!env.APP_TOKEN || !sama(tok, env.APP_TOKEN)) return j({ error: "Token salah" }, 401, cors);
    if (!env.ANTHROPIC_KEY) return j({ error: "Kunci API belum diisi di Worker" }, 500, cors);
    if (Number(req.headers.get("Content-Length") || 0) > MAX_BODY) return j({ error: "Data terlalu besar" }, 413, cors);
    let b; try { b = await req.json(); } catch (e) { return j({ error: "Format salah" }, 400, cors); }
    if (!Array.isArray(b.messages) || b.messages.length < 1 || b.messages.length > 6) return j({ error: "Pesan tidak valid" }, 400, cors);
    const models = { quick: env.MODEL_QUICK || "claude-haiku-5-5", default: env.MODEL_DEFAULT || "claude-sonnet-5-5", complex: env.MODEL_COMPLEX || "claude-sonnet-5-5" };
    const model = models[b.tier] || models.default;
    let r;
    try {
      r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, max_tokens: Math.min(Number(b.max_tokens) || 1000, MAX_TOKENS), messages: b.messages })
      });
    } catch (e) { return j({ error: "Layanan AI tidak terjangkau" }, 502, cors); }
    let d = null; try { d = await r.json(); } catch (e) { }
    if (!r.ok) return j({ error: (d && d.error && d.error.message) || ("Kesalahan " + r.status) }, r.status === 429 ? 429 : r.status === 401 ? 502 : 502, cors);
    const text = (d.content || []).filter(x => x.type === "text").map(x => x.text).join("");
    return j({ text, truncated: d.stop_reason === "max_tokens" }, 200, cors);
  }
};
