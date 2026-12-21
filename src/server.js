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
const heizung = require("./heizung");
const { DATA_DIR } = require("./store");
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
    if (d.einstellungen.maxUebernommen && !heizung.status().verbunden) heizung.starten().catch(() => {});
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

app.get("/api/stand", async (req, res) => {
  const d = laden();
  await zigbeeAbgleich();
  const zb = zigbeeStatus();
  res.json({
    wohnung: d.wohnung,
    geraete: Object.values(d.geraete).map((g) => ({
      ...g,
      zustand: g.quelle === "max" ? heizung.live(g) : g.quelle === "zigbee" ? netz?.zustand[g.ieee] || null : zustand[g.id] || null,
    })),
    suche: { ...suche },
    heizung: heizung.status(),
    zigbee: zb,
    aufgaben: aufgaben({ daten: d, suche, kiSchluessel: !!ki.schluessel(), heizung: heizung.status(), zigbee: zb }),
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
  if (heizung.status().verbunden) return res.json({ frei: true, raeume: [], geraete: [], uebernommen: true });
  const r = await maxcube.lesen(c.adresse);
  c.geprueft = true;
  c.frei = r.frei;
  c.grund = r.grund || "";
  if (r.frei) {
    heizung.metaUebernehmen(c, r);
    // einmalige Momentaufnahme der Temperaturen (ohne Übernahme keine laufenden Werte)
    for (const [rf, w] of Object.entries(r.live || {})) if (d.geraete[`max-${rf}`]) d.geraete[`max-${rf}`].momentaufnahme = { ...w, zeit: Date.now() };
  }
  speichern();
  res.json(r);
});

// Heizung: Soll-Temperatur oder Modus setzen (nur nach Übernahme des Cubes)
app.post("/api/geraete/:id/heizung", async (req, res) => {
  const g = laden().geraete[req.params.id];
  if (!g || g.quelle !== "max") return res.status(404).json({ fehler: "Kein MAX!-Gerät" });
  const { modus = "manuell", soll } = req.body || {};
  if (modus === "manuell" && !(soll >= 4.5 && soll <= 30.5)) return res.status(400).json({ fehler: "Temperatur zwischen 4,5 und 30,5 °C" });
  try {
    await heizung.setzen(g, { modus, soll });
    res.json({ ok: true });
  } catch (e) {
    res.status(502).json({ fehler: e.message });
  }
});

app.post("/api/max/uebernehmen", nurAdmin, async (req, res) => {
  const d = laden();
  d.einstellungen.maxUebernommen = !!req.body.an;
  speichern();
  if (d.einstellungen.maxUebernommen) await heizung.starten();
  else heizung.stoppen();
  res.json(heizung.status());
});

// ------------------------------------------------------------------ Zigbee
let netz = null;
let zigbeeFehler = "";
// Der Stick ist an Test (Docker 1) und Produktiv (Docker 3) durchgereicht, darf aber nur von einem benutzt werden:
// der Testserver öffnet ihn nie.
const NUR_PRODUKTIV_ZIGBEE = APP_ENV === "test";

let zigbeeStartet = false;
// Stick nachträglich eingesteckt oder deCONZ erst später gestoppt: alle 30 Sekunden neu versuchen
setInterval(() => { if (!netz && !zigbeeStartet && laden().einstellungen.zigbeeUebernommen) zigbeeStarten().catch(() => {}); }, 30000);

async function zigbeeStarten() {
  if (zigbeeStartet) return;
  zigbeeStartet = true;
  try { await zigbeeStartenIntern(); } finally { zigbeeStartet = false; }
}

async function zigbeeStartenIntern() {
  const e = laden().einstellungen;
  if (!e.zigbeeUebernommen || NUR_PRODUKTIV_ZIGBEE) return;
  // Stick selbst suchen: erkannter Zigbee-Stick zuerst; der zuletzt benutzte, falls er noch da ist
  const sticks = zigbee.suchen();
  const stick = sticks.find((s) => s.tty === e.zigbeeTty && s.zigbee) || sticks.find((s) => s.zigbee);
  if (!stick) {
    zigbeeFehler = sticks.length ? `Kein Zigbee-Stick erkannt (gefunden: ${sticks.map((s) => s.name).join(", ")})` : "Kein Zigbee-Stick am Docker-Host gefunden – steckt er und ist er in Proxmox an Docker 3 durchgereicht?";
    return;
  }
  e.zigbeeTty = stick.tty;
  speichern();
  const n = new zigbee.Netz({ pfad: stick.pfad, adapter: stick.conbee ? "deconz" : "zstack", ordner: path.join(DATA_DIR, "zigbee") });
  try {
    await n.starten();
    netz = n;
    zigbeeFehler = "";
    n.on("getrennt", () => { zigbeeFehler = "Stick getrennt"; netz = null; });
    await zigbeeAbgleich();
  } catch (err) {
    zigbeeFehler = /lock|busy|temporarily/i.test(err.message) ? "Stick ist belegt – vermutlich hat openHAB ihn noch" : err.message;
    await n.stoppen();
  }
}

// Zigbee-Geräte in die gemeinsame Geräteliste übernehmen
async function zigbeeAbgleich() {
  if (!netz) return;
  const d = laden();
  const vorher = JSON.stringify(Object.values(d.geraete).filter((g) => g.quelle === "zigbee"));
  const da = new Set();
  for (const z of await netz.liste()) {
    const id = `zigbee-${z.ieee}`;
    da.add(id);
    const alt = d.geraete[id] || {};
    d.geraete[id] = { ...alt, id, quelle: "zigbee", ieee: z.ieee, modell: z.modell, werksname: z.beschreibung || z.modell,
      bekannt: z.bekannt, interview: z.interview, kann: z.kann, name: alt.name || "", raumId: alt.raumId || "" };
  }
  for (const g of Object.values(d.geraete)) if (g.quelle === "zigbee" && !da.has(g.id)) delete d.geraete[g.id];
  if (JSON.stringify(Object.values(d.geraete).filter((g) => g.quelle === "zigbee")) !== vorher) speichern();
}

function zigbeeStatus() {
  const e = laden().einstellungen;
  return {
    uebernommen: !!e.zigbeeUebernommen,
    nurProduktiv: NUR_PRODUKTIV_ZIGBEE,
    laeuft: !!netz,
    fehler: zigbeeFehler,
    koppelnBis: netz?.koppelnBis > Date.now() ? netz.koppelnBis : 0,
    sticks: zigbee.suchen(),
  };
}

app.post("/api/zigbee/uebernehmen", nurAdmin, async (req, res) => {
  const d = laden();
  if (NUR_PRODUKTIV_ZIGBEE) return res.status(409).json({ fehler: "Zigbee läuft nur im Produktivsystem – der Testserver lässt den Stick in Ruhe." });
  d.einstellungen.zigbeeUebernommen = !!req.body.an;
  speichern();
  if (netz) { await netz.stoppen(); netz = null; }
  if (d.einstellungen.zigbeeUebernommen) await zigbeeStarten();
  res.json(zigbeeStatus());
});

app.post("/api/zigbee/koppeln", nurAdmin, async (req, res) => {
  if (!netz) return res.status(409).json({ fehler: zigbeeFehler || "Zigbee ist nicht übernommen" });
  await netz.koppeln(180);
  res.json(zigbeeStatus());
});

app.post("/api/geraete/:id/zigbee", async (req, res) => {
  const g = laden().geraete[req.params.id];
  if (!g || g.quelle !== "zigbee" || !netz) return res.status(404).json({ fehler: "Zigbee-Gerät nicht erreichbar" });
  try {
    res.json({ ok: true, zustand: await netz.setzen(g.ieee, req.body.key, req.body.wert) });
  } catch (e) {
    res.status(502).json({ fehler: e.message });
  }
});

app.post("/api/geraete/:id/entfernen", nurAdmin, async (req, res) => {
  const d = laden();
  const g = d.geraete[req.params.id];
  if (!g) return res.status(404).json({ fehler: "Gerät unbekannt" });
  if (g.quelle === "zigbee" && netz) await netz.entfernen(g.ieee);
  delete d.geraete[g.id];
  speichern();
  res.json({ ok: true });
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
  heizung.starten().catch(() => {});
  zigbeeStarten().catch((e) => console.error("Zigbee:", e.message));
});

for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, async () => {
    heizung.stoppen();
    if (netz) await netz.stoppen();
    process.exit(0);
  });
}
