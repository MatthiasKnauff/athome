// eQ-3 / ELV MAX! Cube: Suche per UDP-Rundruf (Port 23272), Lesen und Steuern über TCP 62910.
// Der Cube nimmt nur eine TCP-Verbindung gleichzeitig an. Solange openHAB ihn benutzt, liest athome nur auf Knopfdruck
// (verbinden, lesen, sofort trennen). Erst nach „Übernehmen“ hält athome die Verbindung dauerhaft und kann schalten.
const dgram = require("dgram");
const net = require("net");
const { EventEmitter } = require("events");

const PORT_SUCHE = 23272;
const PORT_TCP = 62910;

function suchen(dauer = 2500) {
  return new Promise((resolve) => {
    const cubes = new Map();
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    sock.on("error", () => { try { sock.close(); } catch {} resolve([]); });
    sock.on("message", (msg, rinfo) => {
      const text = msg.toString("latin1");
      if (!text.startsWith("eQ3MaxAp")) return; // nur Antworten des Cubes, nicht der eigene Suchruf
      const seriennummer = text.slice(8, 18).trim();
      cubes.set(rinfo.address, {
        id: `maxcube-${seriennummer || rinfo.address}`,
        quelle: "maxcube",
        adresse: rinfo.address,
        seriennummer,
        modell: "MAX! Cube",
        werksname: `MAX! Cube ${seriennummer}`,
      });
    });
    sock.bind(PORT_SUCHE, () => {
      try {
        sock.setBroadcast(true);
        sock.send(Buffer.from("eQ3Max*\0**********I", "latin1"), PORT_SUCHE, "255.255.255.255");
      } catch {}
    });
    setTimeout(() => { try { sock.close(); } catch {} resolve([...cubes.values()]); }, dauer);
  });
}

const GERAETETYP = { 1: "Heizkörperthermostat", 2: "Heizkörperthermostat+", 3: "Wandthermostat", 4: "Fensterkontakt", 5: "Eco-Taster" };
const MODUS = ["auto", "manuell", "urlaub", "boost"];

// M:-Nachricht (Base64, ggf. in Teilen) → Räume und Geräte
function metadaten(b64) {
  const b = Buffer.from(b64, "base64");
  let p = 2;
  const raeume = [];
  const anzahlRaeume = b[p++];
  for (let i = 0; i < anzahlRaeume; i++) {
    const id = b[p++];
    const len = b[p++];
    const name = b.slice(p, p + len).toString("latin1"); p += len;
    p += 3;
    raeume.push({ id, name });
  }
  const geraete = [];
  const anzahl = b[p++];
  for (let i = 0; i < anzahl; i++) {
    const typNr = b[p++];
    const rf = b.slice(p, p + 3).toString("hex").toUpperCase(); p += 3;
    const seriennummer = b.slice(p, p + 10).toString("latin1"); p += 10;
    const len = b[p++];
    const name = b.slice(p, p + len).toString("latin1"); p += len;
    const raumNr = b[p++];
    geraete.push({ rf, typNr, typ: GERAETETYP[typNr] || `Typ ${typNr}`, seriennummer, name, raumNr,
      raum: raeume.find((r) => r.id === raumNr)?.name || "" });
  }
  return { raeume, geraete };
}

// L:-Nachricht → Live-Werte je Gerät (Soll, Ist, Ventil, Modus, Batterie, Fenster)
// typen: rf -> typNr (aus M:), weil Thermostat und Wandthermostat die Ist-Temperatur verschieden ablegen
function liveDaten(b64, typen = {}) {
  const b = Buffer.from(b64, "base64");
  const werte = {};
  let p = 0;
  while (p < b.length) {
    const len = b[p];
    const d = b.slice(p + 1, p + 1 + len);
    p += len + 1;
    if (d.length < 6) continue;
    const rf = d.slice(0, 3).toString("hex").toUpperCase();
    const f2 = d[5];
    const w = { modus: MODUS[f2 & 3], batterieLeer: !!(f2 & 0x80), funkFehler: !!(f2 & 0x40) };
    if (typen[rf] === 4) w.fensterOffen = !!(f2 & 0x02);
    if (d.length >= 8) {
      w.ventil = d[6];
      w.soll = (d[7] & 0x7f) / 2;
      let ist = 0;
      if (typen[rf] === 3 && d.length >= 12) ist = (((d[7] & 0x80) << 1) | d[11]) / 10;
      else if (d.length >= 10 && w.modus !== "urlaub") ist = (((d[8] & 0x01) << 8) | d[9]) / 10;
      if (ist > 0) w.ist = ist;
    }
    werte[rf] = w;
  }
  return werte;
}

// s:-Befehl: Temperatur/Modus für ein Gerät setzen
function setzBefehl(rf, raumNr, { modus = "manuell", soll = 0 }) {
  const m = { auto: 0, manuell: 1, urlaub: 2, boost: 3 }[modus] ?? 1;
  const t = Math.max(0, Math.min(61, Math.round((modus === "auto" ? 0 : soll) * 2)));
  const hex = "000440000000" + rf + raumNr.toString(16).padStart(2, "0") + ((m << 6) | t).toString(16).padStart(2, "0");
  return "s:" + Buffer.from(hex, "hex").toString("base64") + "\r\n";
}

// Eine TCP-Verbindung zum Cube mit Zeilenpuffer. dauerhaft=false: nach dem ersten vollständigen Stand wieder trennen.
class Verbindung extends EventEmitter {
  constructor(adresse) {
    super();
    this.adresse = adresse;
    this.offen = false;
    this.meta = null;
    this.live = {};
    this.teile = [];
    this.warteS = [];
  }

  verbinden(ms = 5000) {
    return new Promise((resolve, reject) => {
      let puffer = "";
      const sock = (this.sock = net.connect(PORT_TCP, this.adresse));
      const timer = setTimeout(() => { sock.destroy(); reject(new Error("keine Antwort – vermutlich hält openHAB die Verbindung")); }, ms);
      sock.on("error", (e) => { clearTimeout(timer); reject(new Error(e.code === "ECONNREFUSED" ? "Verbindung abgelehnt – belegt" : e.message)); });
      sock.on("close", () => {
        clearTimeout(timer);
        const war = this.offen;
        this.offen = false;
        if (!war) reject(new Error("Cube hat die Verbindung getrennt – vermutlich belegt"));
        else this.emit("getrennt");
      });
      sock.on("data", (d) => {
        puffer += d.toString("latin1");
        const zeilen = puffer.split("\r\n");
        puffer = zeilen.pop();
        for (const z of zeilen) this.zeile(z);
        if (!this.offen && this.meta && "L" in this.empfangen) {
          clearTimeout(timer);
          this.offen = true;
          resolve(this);
        }
      });
      this.empfangen = {};
    });
  }

  zeile(z) {
    const art = z[0];
    if (art === "H") this.empfangen.H = true;
    if (art === "M") {
      const [nr, gesamt, b64] = z.slice(2).split(",");
      this.teile[parseInt(nr, 16)] = b64;
      if (this.teile.filter(Boolean).length === parseInt(gesamt, 16)) {
        try { this.meta = metadaten(this.teile.join("")); } catch { this.meta = { raeume: [], geraete: [] }; }
        this.teile = [];
      }
    }
    if (art === "L") {
      this.empfangen.L = true;
      const typen = Object.fromEntries((this.meta?.geraete || []).map((g) => [g.rf, g.typNr]));
      Object.assign(this.live, liveDaten(z.slice(2), typen));
      this.emit("live", this.live);
    }
    if (art === "S") {
      const [, verworfen] = z.slice(2).split(",");
      const w = this.warteS.shift();
      if (w) w(verworfen === "1" ? new Error("Cube hat den Befehl verworfen (Funk-Kontingent erschöpft?)") : null);
    }
  }

  senden(text) {
    if (!this.offen) throw new Error("Keine Verbindung zum Cube");
    this.sock.write(text);
  }

  // Temperatur setzen und auf die Bestätigung (S:) warten
  setzen(rf, raumNr, wunsch) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.warteS.shift(); reject(new Error("Cube bestätigt nicht")); }, 8000);
      this.warteS.push((err) => { clearTimeout(t); err ? reject(err) : resolve(); });
      this.senden(setzBefehl(rf, raumNr, wunsch));
    }).then(() => this.senden("l:\r\n"));
  }

  trennen() {
    if (!this.sock) return;
    try { this.sock.write("q:\r\n"); } catch {}
    this.offen = false;
    this.sock.destroy();
  }
}

// Einmal verbinden, Räume/Geräte/Live-Werte lesen, sofort wieder trennen (openHAB-schonend).
async function lesen(adresse) {
  const v = new Verbindung(adresse);
  try {
    await v.verbinden();
    return { frei: true, ...v.meta, live: v.live };
  } catch (e) {
    return { frei: false, grund: e.message };
  } finally {
    v.trennen();
  }
}

module.exports = { suchen, lesen, Verbindung, metadaten, liveDaten, setzBefehl };
