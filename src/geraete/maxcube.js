// eQ-3 / ELV MAX! Cube: Suche per UDP-Rundruf (Port 23272), Lesen über TCP 62910.
// Der Cube nimmt nur eine TCP-Verbindung gleichzeitig an. Solange openHAB ihn benutzt, wird hier nur gesucht;
// das Lesen von Räumen und Geräten passiert nur auf ausdrücklichen Knopfdruck und trennt sofort wieder.
const dgram = require("dgram");
const net = require("net");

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
    const typ = b[p++];
    const rf = b.slice(p, p + 3).toString("hex").toUpperCase(); p += 3;
    const seriennummer = b.slice(p, p + 10).toString("latin1"); p += 10;
    const len = b[p++];
    const name = b.slice(p, p + len).toString("latin1"); p += len;
    const raum = b[p++];
    geraete.push({ rf, typ: GERAETETYP[typ] || `Typ ${typ}`, seriennummer, name, raum: raeume.find((r) => r.id === raum)?.name || "" });
  }
  return { raeume, geraete };
}

// Einmal verbinden, H: und M: lesen, sofort wieder trennen.
function lesen(adresse, ms = 5000) {
  return new Promise((resolve) => {
    let puffer = "";
    let fertig = false;
    const teile = [];
    const sock = net.connect(PORT_TCP, adresse);
    const ende = (ergebnis) => {
      if (fertig) return;
      fertig = true;
      try { sock.write("q:\r\n"); } catch {}
      sock.destroy();
      resolve(ergebnis);
    };
    const timer = setTimeout(() => ende({ frei: false, grund: puffer ? "unvollständige Antwort" : "keine Antwort – vermutlich hält openHAB die Verbindung" }), ms);
    sock.on("error", (e) => { clearTimeout(timer); ende({ frei: false, grund: e.code === "ECONNREFUSED" ? "Verbindung abgelehnt – belegt" : e.message }); });
    sock.on("close", () => { clearTimeout(timer); ende({ frei: false, grund: "Cube hat die Verbindung getrennt – vermutlich belegt" }); });
    sock.on("data", (d) => {
      puffer += d.toString("latin1");
      for (const zeile of puffer.split("\r\n").slice(0, -1)) {
        if (zeile.startsWith("M:")) {
          const [nr, gesamt, b64] = zeile.slice(2).split(",");
          teile[parseInt(nr, 16)] = b64;
          if (teile.filter(Boolean).length === parseInt(gesamt, 16)) {
            clearTimeout(timer);
            try { ende({ frei: true, ...metadaten(teile.join("")) }); } catch (e) { ende({ frei: true, raeume: [], geraete: [], grund: e.message }); }
          }
        }
      }
      puffer = puffer.slice(puffer.lastIndexOf("\r\n") + 2);
    });
  });
}

module.exports = { suchen, lesen };
