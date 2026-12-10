// Heizung über den MAX! Cube – nur aktiv, wenn der Cube in den Einstellungen übernommen ist.
// Hält die Verbindung, fragt jede Minute die Live-Werte ab und verbindet sich bei Abbruch neu.
const { laden, speichern } = require("./store");
const { Verbindung } = require("./geraete/maxcube");

let verbindung = null;
let fehler = "";
let wiederTimer = null;
let abfrageTimer = null;

function cube() {
  return Object.values(laden().geraete).find((g) => g.quelle === "maxcube");
}

// Räume und Thermostate aus M: in die Geräteliste übernehmen
function metaUebernehmen(c, meta) {
  const d = laden();
  c.maxRaeume = meta.raeume.map((r) => r.name);
  for (const t of meta.geraete) {
    const id = `max-${t.rf}`;
    const alt = d.geraete[id] || {};
    d.geraete[id] = { ...alt, id, quelle: "max", modell: t.typ, typNr: t.typNr, werksname: t.name, maxRaum: t.raum, raumNr: t.raumNr,
      rf: t.rf, seriennummer: t.seriennummer, cube: c.id, name: alt.name || t.name, raumId: alt.raumId || "" };
  }
  speichern();
}

async function starten() {
  stoppen();
  const c = cube();
  if (!laden().einstellungen.maxUebernommen || !c) return;
  const v = new Verbindung(c.adresse);
  try {
    await v.verbinden();
    verbindung = v;
    fehler = "";
    c.frei = true; c.geprueft = true; c.grund = "";
    metaUebernehmen(c, v.meta);
    v.on("getrennt", () => { verbindung = null; fehler = "Verbindung zum Cube getrennt"; planen(); });
    abfrageTimer = setInterval(() => { try { v.senden("l:\r\n"); } catch {} }, 60000);
  } catch (e) {
    fehler = e.message;
    c.frei = false; c.geprueft = true; c.grund = e.message;
    speichern();
    planen();
  }
}

function planen() {
  clearInterval(abfrageTimer);
  clearTimeout(wiederTimer);
  if (laden().einstellungen.maxUebernommen) wiederTimer = setTimeout(() => starten().catch(() => {}), 30000);
}

function stoppen() {
  clearInterval(abfrageTimer);
  clearTimeout(wiederTimer);
  if (verbindung) verbindung.trennen();
  verbindung = null;
}

function status() {
  return { uebernommen: !!laden().einstellungen.maxUebernommen, verbunden: !!verbindung, fehler };
}

function live(g) {
  return verbindung?.live[g.rf] || null;
}

async function setzen(g, wunsch) {
  if (!verbindung) throw new Error(fehler || "Der MAX! Cube ist nicht übernommen.");
  await verbindung.setzen(g.rf, g.raumNr ?? 0, wunsch);
}

module.exports = { starten, stoppen, status, live, setzen, metaUebernehmen };
