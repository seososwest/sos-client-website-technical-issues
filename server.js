/**
 * Triage dashboard server.
 *
 * Serves the dashboard and proxies the two things the browser cannot do itself,
 * because they need credentials: reading Semrush Site Audit and creating Asana
 * tasks. The tokens live here, in environment variables, and never reach the page.
 *
 * No dependencies. Node 20 or later (uses global fetch).
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 8080;
const AUTH_USER = process.env.AUTH_USER || "sos";
const AUTH_PASS = process.env.AUTH_PASS || "";
const SEMRUSH_KEY = process.env.SEMRUSH_API_KEY || "";
const ASANA_TOKEN = process.env.ASANA_TOKEN || "";

if (!AUTH_PASS) {
  console.error("FATAL: AUTH_PASS is not set.");
  console.error("This dashboard holds client data and will not start unprotected.");
  process.exit(1);
}
if (!SEMRUSH_KEY) console.warn("WARNING: SEMRUSH_API_KEY not set. Refresh from Semrush will fail.");
if (!ASANA_TOKEN) console.warn("WARNING: ASANA_TOKEN not set. Create in Asana will fail.");

const INDEX = fs.readFileSync(path.join(__dirname, "index.html"));

/* Constant-time compare, so the password cannot be guessed by timing. */
function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function authed(req) {
  const h = req.headers.authorization || "";
  if (!h.startsWith("Basic ")) return false;
  let decoded;
  try {
    decoded = Buffer.from(h.slice(6), "base64").toString("utf8");
  } catch (e) {
    return false;
  }
  const i = decoded.indexOf(":");
  if (i === -1) return false;
  return safeEqual(decoded.slice(0, i), AUTH_USER) && safeEqual(decoded.slice(i + 1), AUTH_PASS);
}

function send(res, code, body, type) {
  res.writeHead(code, {
    "Content-Type": type || "application/json; charset=utf-8",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store, max-age=0"
  });
  res.end(body);
}

function fail(res, code, message, detail) {
  send(res, code, JSON.stringify({ error: message, detail: detail || null }));
}

/* Semrush Site Audit, Reports group.
   Base: https://api.semrush.com/reports/v1/projects/{ID}/siteaudit  */
const SEM_BASE = "https://api.semrush.com/reports/v1/projects";

async function semrush(pathSuffix) {
  if (!SEMRUSH_KEY) throw Object.assign(new Error("SEMRUSH_API_KEY is not configured"), { status: 503 });
  const url = `${SEM_BASE}/${pathSuffix}${pathSuffix.includes("?") ? "&" : "?"}key=${encodeURIComponent(SEMRUSH_KEY)}`;
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  const text = await r.text();
  if (!r.ok) {
    // Semrush returns {code, message} on failure. 132 means the unit balance is empty.
    throw Object.assign(new Error("Semrush returned " + r.status), { status: 502, detail: text.slice(0, 400) });
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw Object.assign(new Error("Semrush returned a non-JSON body"), { status: 502, detail: text.slice(0, 200) });
  }
}

/* Semrush returns issue counts in errors, warnings and notices, and the health score as
   {value, delta}. The page reads one defects list and a plain number, so add those. */
function normalizeSnapshot(d) {
  if (!d || typeof d !== "object") return d;
  const out = { ...d };
  if (!Array.isArray(out.defects)) {
    out.defects = [].concat(d.errors || [], d.warnings || [], d.notices || []);
  }
  if (out.quality && typeof out.quality === "object") out.quality = out.quality.value;
  return out;
}

function readBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks = [];
    req.on("data", (c) => {
      n += c.length;
      if (n > limit) {
        reject(Object.assign(new Error("Request body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");

  // Railway's health check must not need credentials.
  if (u.pathname === "/healthz") return send(res, 200, JSON.stringify({ ok: true }));

  if (!authed(req)) {
    res.writeHead(401, {
      "WWW-Authenticate": 'Basic realm="Triage dashboard", charset="UTF-8"',
      "Content-Type": "text/plain"
    });
    return res.end("Authentication required.");
  }

  // Tells the page a backend is present, so it can enable the two buttons.
  if (u.pathname === "/api/health") {
    return send(res, 200, JSON.stringify({
      ok: true,
      semrush: Boolean(SEMRUSH_KEY),
      asana: Boolean(ASANA_TOKEN)
    }));
  }

  try {
    if (u.pathname === "/api/semrush/snapshots") {
      const p = u.searchParams.get("project");
      if (!/^\d+$/.test(p || "")) return fail(res, 400, "project must be a numeric id");
      return send(res, 200, JSON.stringify(await semrush(`${p}/siteaudit/snapshots`)));
    }

    if (u.pathname === "/api/semrush/snapshot") {
      const p = u.searchParams.get("project");
      const s = u.searchParams.get("snapshot");
      if (!/^\d+$/.test(p || "")) return fail(res, 400, "project must be a numeric id");
      if (!/^[A-Za-z0-9]+$/.test(s || "")) return fail(res, 400, "snapshot must be an id");
      return send(res, 200, JSON.stringify(
        normalizeSnapshot(await semrush(`${p}/siteaudit/snapshot?snapshot_id=${s}`))));
    }

    // Cheap per-issue count: the response carries a total without a full snapshot fetch.
    if (u.pathname === "/api/semrush/issue") {
      const p = u.searchParams.get("project");
      const s = u.searchParams.get("snapshot");
      const i = u.searchParams.get("issue");
      if (!/^\d+$/.test(p || "")) return fail(res, 400, "project must be a numeric id");
      if (!/^[A-Za-z0-9]+$/.test(s || "")) return fail(res, 400, "snapshot must be an id");
      if (!/^\d+$/.test(i || "")) return fail(res, 400, "issue must be a numeric id");
      return send(res, 200, JSON.stringify(
        await semrush(`${p}/siteaudit/snapshot/${s}/issue/${i}?limit=1`)));
    }

    if (u.pathname === "/api/asana/tasks" && req.method === "POST") {
      if (!ASANA_TOKEN) return fail(res, 503, "ASANA_TOKEN is not configured");
      const raw = await readBody(req);
      let body;
      try { body = JSON.parse(raw); } catch (e) { return fail(res, 400, "body is not valid JSON"); }
      if (!body || !body.data || !body.data.name) return fail(res, 400, "expected {data:{name,...}}");

      const r = await fetch("https://app.asana.com/api/1.0/tasks", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + ASANA_TOKEN,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify(body)
      });
      const text = await r.text();
      if (!r.ok) return fail(res, 502, "Asana returned " + r.status, text.slice(0, 400));
      return send(res, 200, text);
    }

    if (u.pathname === "/" || u.pathname === "/index.html") {
      return send(res, 200, INDEX, "text/html; charset=utf-8");
    }

    return fail(res, 404, "not found");
  } catch (err) {
    console.error(req.method, u.pathname, err && err.message);
    return fail(res, err.status || 500, err.message || "server error", err.detail || null);
  }
});

server.listen(PORT, () => {
  console.log(`triage dashboard listening on ${PORT}`);
  console.log(`  semrush: ${SEMRUSH_KEY ? "configured" : "MISSING"}`);
  console.log(`  asana:   ${ASANA_TOKEN ? "configured" : "MISSING"}`);
});