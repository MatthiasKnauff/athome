// athome – eigene Hausautomation. Sucht Geräte im Netz, baut mit KI aus der Beschreibung ein Wohnungsmodell
// und sagt dem Bewohner, was er an den Geräten tun muss.
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const { laden, speichern } = require("./store");
const shelly = require("./geraete/shelly");
const maxcube = require("./geraete/maxcube");
const zigbee = require("./geraete/zigbee");
const ki = require("./ki");
const { aufgaben } = require("./aufgaben");

const PORT = +process.env.PORT || 8000;
const VERSION = process.env.APP_VERSION || "dev";
const APP_ENV = process.env.APP_ENV || "dev";

const app = express();
app.use(express.json({ limit: "1mb" }));

// ------------------------------------------------------------------ Anmeldung
const sitzungen = new Map(); // token -> name

function hash(kennwort, salz = crypto.randomBytes(16).toString("hex")) {
  return { salz, hash: crypto.scryptSync(kennwort, salz, 64).toString("hex") };
}
function stimmt(b, kennwort) {
  const h = crypto.scryptSync(kennwort, b.salz, 64);
  return crypto.timingSafeEqual(h, Buffer.from(b.hash, "hex"));
}
function cookie(req) {
  const m = /(?:^|;\s*)athome=([a-f0-9]+)/.exec(req.headers.cookie || "");
  return m && m[1];
}
function anmelden(res, name) {
  const t = crypto.randomBytes(32).toString("hex");
  sitzungen.set(t, name);
  res.setHeader("Set-Cookie", `athome=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 90}`);
}
function benutzer(req) {
  const name = sitzungen.get(cookie(req));
  return name && laden().benutzer.find((b) => b.name === name);
}

// Notfallzugang aus der Deploy-Automatik („Zugang setzen“)
(function notfall() {
  const n = process.env.NOTFALL_ANMELDENAME, k = process.env.NOTFALL_KENNWORT;
  if (!n || !k) return;
  const d = laden();
  let b = d.benutzer.find((x) => x.name === n);
  if (!b) d.benutzer.push((b = { name: n }));
  Object.assign(b, hash(k), { rolle: "admin" });
  speichern();
  console.log(`Notfallzugang gesetzt für ${n}`);
})();

app.get("/api/sitzung", (req, res) => {
  const b = benutzer(req);
  res.json({ version: VERSION, umgebung: APP_ENV, ersteinrichtung: !laden().benutzer.length, benutzer: b ? { name: b.name, rolle: b.rolle } : null });
});

app.post("/api/ersteinrichtung", (req, res) => {
  const d = laden();
  if (d.benutzer.length) return res.status(409).json({ fehler: "Schon eingerichtet" });
  const { name, kennwort } = req.body || {};
  if (!name || !kennwort || kennwort.length < 8) return res.status(400).json({ fehler: "Name und Kennwort (mind. 8 Zeichen) angeben" });
  d.benutzer.push({ name, rolle: "admin", ...hash(kennwort) });
  speichern();
  anmelden(res, name);
  res.json({ ok: true });
});

app.post("/api/anmelden", (req, res) => {
  const { name, kennwort } = req.body || {};
  const b = laden().benutzer.find((x) => x.name === name);
  if (!b || !stimmt(b, kennwort || "")) return res.status(401).json({ fehler: "Name oder Kennwort falsch" });
  anmelden(res, name);
  res.json({ ok: true });
});

app.post("/api/abmelden", (req, res) => {
  sitzungen.delete(cookie(req));
  res.setHeader("Set-Cookie", "athome=; Path=/; Max-Age=0");
  res.json({ ok: true });
});

app.get("/health", (req, res) => res.json({ status: "ok", version: VERSION, umgebung: APP_ENV }));

// ab hier nur angemeldet
app.use("/api", (req, res, next) => {
  const b = benutzer(req);
  if (!b) return res.status(401).json({ fehler: "Nicht angemeldet" });
  req.benutzer = b;
  next();
});
const nurAdmin = (req, res, next) => (req.benutzer.rolle === "admin" ? next() : res.status(403).json({ fehler: "Nur für Admins" }));

// ------------------------------------------------------------------ Geräte suchen
let suche = { laeuft: false, zeit: null, netze: [], zigbee: [] };

async function suchen() {
  if (suche.laeuft) return;
  suche.laeuft = true;
  try {
    const [s, c] = await Promise.all([shelly.suchen(), maxcube.suchen()]);
    const d = laden();
    const gesehen = new Set();
    for (const g of [...s.geraete, ...c]) {
      gesehen.add(g.id);
      const alt = d.geraete[g.id] || {};
      d.geraete[g.id] = { ...alt, ...g, name: alt.name || "", raumId: alt.raumId || "", offline: false, zuletzt: Date.now() };
    }
    for (const g of Object.values(d.geraete)) if (g.quelle === "shelly" && !gesehen.has(g.id)) g.offline = true;
    suche = { laeuft: false, zeit: Date.now(), netze: s.netze, zigbee: zigbee.suchen() };
    speichern();
    await statusAlle();
  } finally {
    suche.laeuft = false;
  }
}

// Shelly-Zustände regelmäßig holen (nur im Speicher)
const zustand = {};
async function statusAlle() {
  const d = laden();
  await Promise.all(Object.values(d.geraete).filter((g) => g.quelle === "shelly").map(async (g) => {
    const s = await shelly.status(g);
    zustand[g.id] = s;
    if (s.kanaele) g.kanaele = s.kanaele.map(({ nr, art }) => ({ nr, art }));
  }));
}
setInterval(() => statusAlle().catch(() => {}), 10000);

app.post("/api/suchen", nurAdmin, async (req, res) => {
  await suchen();
  res.json({ ok: true });
});

app.get("/api/stand", (req, res) => {
  const d = laden();
  res.json({
    wohnung: d.wohnung,
    geraete: Object.values(d.geraete).map((g) => ({ ...g, zustand: zustand[g.id] || null })),
    suche: { ...suche },
    aufgaben: aufgaben({ daten: d, suche, kiSchluessel: !!ki.schluessel() }),
  });
});

app.post("/api/geraete/:id", nurAdmin, (req, res) => {
  const g = laden().geraete[req.params.id];
  if (!g) return res.status(404).json({ fehler: "Gerät unbekannt" });
  if ("name" in req.body) { g.name = String(req.body.name).slice(0, 60); g.nameVonHand = true; }
  if ("raumId" in req.body) g.raumId = req.body.raumId || "";
  speichern();
  res.json({ ok: true });
});

app.post("/api/geraete/:id/schalten", async (req, res) => {
  const g = laden().geraete[req.params.id];
  if (!g || g.quelle !== "shelly") return res.status(404).json({ fehler: "Gerät unbekannt" });
  try {
    await shelly.schalten(g, req.body);
    zustand[g.id] = await shelly.status(g);
    res.json({ ok: true, zustand: zustand[g.id] });
  } catch (e) {
    res.status(502).json({ fehler: e.message });
  }
});

// MAX! Cube auf Knopfdruck kurz auslesen (Räume und Thermostate). Trennt sofort wieder.
app.post("/api/geraete/:id/lesen", nurAdmin, async (req, res) => {
  const d = laden();
  const c = d.geraete[req.params.id];
  if (!c || c.quelle !== "maxcube") return res.status(404).json({ fehler: "Kein MAX! Cube" });
  const r = await maxcube.lesen(c.adresse);
  c.geprueft = true;
  c.frei = r.frei;
  c.grund = r.grund || "";
  if (r.frei) {
    c.maxRaeume = r.raeume.map((x) => x.name);
    for (const t of r.geraete) {
      const id = `max-${t.rf}`;
      const alt = d.geraete[id] || {};
      d.geraete[id] = { ...alt, id, quelle: "max", modell: t.typ, werksname: t.name, maxRaum: t.raum, rf: t.rf,
        seriennummer: t.seriennummer, cube: c.id, name: alt.name || t.name, raumId: alt.raumId || "" };
    }
  }
  speichern();
  res.json(r);
});

// ------------------------------------------------------------------ Wohnung
const id = () => crypto.randomBytes(4).toString("hex");

app.post("/api/wohnung/ki", nurAdmin, async (req, res) => {
  const d = laden();
  const beschreibung = String(req.body.beschreibung || "").trim();
  if (!beschreibung) return res.status(400).json({ fehler: "Bitte die Wohnung beschreiben." });
  try {
    const m = await ki.wohnungsmodell(beschreibung, Object.values(d.geraete).filter((g) => g.quelle !== "maxcube"));
    // Räume übernehmen; vorhandene Räume mit gleichem Namen behalten ihre ID
    const alt = new Map(d.wohnung.raeume.map((r) => [r.name.toLowerCase(), r]));
    d.wohnung.raeume = (m.raeume || []).map((r) => ({ id: alt.get(r.name.toLowerCase())?.id || id(), name: r.name, typ: r.typ || "sonstiges" }));
    d.wohnung.beschreibung = beschreibung;
    const nachName = new Map(d.wohnung.raeume.map((r) => [r.name.toLowerCase(), r.id]));
    for (const z of m.zuordnung || []) {
      const g = d.geraete[z.geraetId];
      if (!g) continue;
      if (z.name && !g.nameVonHand) g.name = z.name;
      if (z.raum && nachName.has(z.raum.toLowerCase())) g.raumId = nachName.get(z.raum.toLowerCase());
      g.unsicher = z.sicher === false;
    }
    d.kiHinweise = (m.hinweise || []).slice(0, 6);
    speichern();
    res.json({ ok: true });
  } catch (e) {
    res.status(502).json({ fehler: e.message });
  }
});

app.post("/api/wohnung/raeume", nurAdmin, (req, res) => {
  const d = laden();
  const raeume = (req.body.raeume || []).map((r) => ({ id: r.id || id(), name: String(r.name).slice(0, 40), typ: r.typ || "sonstiges" }));
  const ids = new Set(raeume.map((r) => r.id));
  for (const g of Object.values(d.geraete)) if (g.raumId && !ids.has(g.raumId)) g.raumId = "";
  d.wohnung.raeume = raeume;
  speichern();
  res.json({ ok: true });
});

// ------------------------------------------------------------------ Einstellungen
app.get("/api/einstellungen", nurAdmin, (req, res) => {
  const e = laden().einstellungen;
  res.json({ kiModell: e.kiModell || "", kiSchluessel: ki.schluessel() ? "••••" + ki.schluessel().slice(-4) : "" });
});
app.post("/api/einstellungen", nurAdmin, (req, res) => {
  const e = laden().einstellungen;
  if (req.body.kiSchluessel) e.kiSchluessel = String(req.body.kiSchluessel).trim();
  if ("kiModell" in req.body) e.kiModell = String(req.body.kiModell).trim();
  speichern();
  res.json({ ok: true });
});

// ------------------------------------------------------------------ Oberfläche
app.use(express.static(path.join(__dirname, "..", "public")));

app.listen(PORT, () => {
  console.log(`athome ${VERSION} (${APP_ENV}) läuft auf Port ${PORT}`);
  if (laden().benutzer.length) suchen().catch((e) => console.error("Suche:", e.message));
});
