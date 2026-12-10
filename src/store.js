// Datenhaltung: eine JSON-Datei im Daten-Volume (/data). Klein, lesbar, leicht zu sichern.
const fs = require("fs");
const path = require("path");

const DATA_DIR = process.env.DATA_DIR || "/data";
const FILE = path.join(DATA_DIR, "athome.json");

const LEER = {
  benutzer: [],            // { name, rolle: "admin" | "benutzer", hash, salz }
  einstellungen: {},       // { kiSchluessel, kiModell }
  wohnung: { beschreibung: "", raeume: [] },   // raeume: { id, name, typ }
  geraete: {},             // id -> { id, quelle, name, typ, adresse, raumId, kanaele, ... }
  kiHinweise: [],
};

let daten = null;

function laden() {
  if (daten) return daten;
  try {
    daten = { ...structuredClone(LEER), ...JSON.parse(fs.readFileSync(FILE, "utf8")) };
  } catch {
    daten = structuredClone(LEER);
  }
  return daten;
}

let timer = null;
function speichern() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(daten, null, 2));
    fs.renameSync(tmp, FILE);
  }, 200);
}

module.exports = { laden, speichern, DATA_DIR };
