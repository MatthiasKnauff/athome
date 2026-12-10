// Shelly: Suche per mDNS und per Abfrage des eigenen Netzes, Status und Schalten über die lokale HTTP-Schnittstelle.
// Gen1: /shelly, /status, /relay/0?turn=on   ·   Gen2+: /shelly, /rpc/Shelly.GetStatus, /rpc/Switch.Set
const os = require("os");
const mdnsFactory = require("multicast-dns");

const TIMEOUT = 1500;

async function holen(url, ms = TIMEOUT) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (r.status === 401) return { _auth: true };
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

// Ein Gerät unter einer IP erkennen
async function pruefen(ip) {
  const info = await holen(`http://${ip}/shelly`);
  if (!info || info._auth || !(info.mac || info.id)) return null;
  const gen = info.gen || 1;
  const mac = String(info.mac || "").toUpperCase();
  return {
    id: `shelly-${mac || ip}`,
    quelle: "shelly",
    adresse: ip,
    gen,
    modell: info.model || info.type || "Shelly",
    werksname: info.name || info.id || info.type,
    passwort: gen === 1 ? !!info.auth : !!info.auth_en,
  };
}

function eigeneNetze() {
  const netze = [];
  for (const liste of Object.values(os.networkInterfaces())) {
    for (const a of liste || []) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (a.address.startsWith("172.17.") || a.address.startsWith("169.254.")) continue; // Docker-Brücke, Link-local
      netze.push(a.address.split(".").slice(0, 3).join("."));
    }
  }
  return [...new Set(netze)];
}

// mDNS: Shellys melden sich als shelly…/Shelly… (_http._tcp, Gen2+ zusätzlich _shelly._tcp)
function mdnsSuche(dauer = 3000) {
  return new Promise((resolve) => {
    const ips = new Set();
    let m;
    try {
      m = mdnsFactory();
    } catch {
      return resolve([]);
    }
    m.on("response", (antwort) => {
      const alle = [...antwort.answers, ...antwort.additionals];
      if (!alle.some((r) => /shelly/i.test(r.name))) return;
      for (const r of alle) if (r.type === "A") ips.add(r.data);
    });
    m.query({ questions: [{ name: "_shelly._tcp.local", type: "PTR" }, { name: "_http._tcp.local", type: "PTR" }] });
    setTimeout(() => {
      try { m.destroy(); } catch {}
      resolve([...ips]);
    }, dauer);
  });
}

async function suchen() {
  const kandidaten = new Set(await mdnsSuche());
  for (const netz of eigeneNetze()) for (let i = 1; i < 255; i++) kandidaten.add(`${netz}.${i}`);
  const liste = [...kandidaten];
  const gefunden = [];
  let i = 0;
  async function arbeiter() {
    while (i < liste.length) {
      const ip = liste[i++];
      const g = await pruefen(ip);
      if (g) gefunden.push(g);
    }
  }
  await Promise.all(Array.from({ length: 64 }, arbeiter));
  return { geraete: gefunden, netze: eigeneNetze() };
}

// Status in eine einheitliche Form bringen: kanaele = [{ nr, art: schalter|licht|rollo, an, leistung, position }]
async function status(g) {
  if (g.gen >= 2) {
    const s = await holen(`http://${g.adresse}/rpc/Shelly.GetStatus`);
    if (!s || s._auth) return { erreichbar: false, passwort: !!s?._auth };
    const kanaele = [];
    const sensoren = {};
    for (const [k, v] of Object.entries(s)) {
      const [art, nr] = k.split(":");
      if (art === "switch") kanaele.push({ nr: +nr, art: "schalter", an: !!v.output, leistung: v.apower });
      if (art === "light") kanaele.push({ nr: +nr, art: "licht", an: !!v.output, helligkeit: v.brightness });
      if (art === "cover") kanaele.push({ nr: +nr, art: "rollo", zustand: v.state, position: v.current_pos });
      // temperature:0 ist bei Schalt-Shellys die Gerätetemperatur; echte Fühler: H&T (ohne Kanäle) oder Add-on (ab 100)
      if (art === "temperature" && v.tC != null && (+nr >= 100 || !hatKanaele(s))) sensoren.temperatur = v.tC;
      if (art === "humidity" && v.rh != null) sensoren.feuchte = v.rh;
    }
    return { erreichbar: true, kanaele, sensoren };
  }
  const s = await holen(`http://${g.adresse}/status`);
  if (!s || s._auth) return { erreichbar: false, passwort: !!s?._auth };
  const kanaele = [];
  (s.relays || []).forEach((r, nr) => kanaele.push({ nr, art: "schalter", an: !!r.ison, leistung: s.meters?.[nr]?.power }));
  (s.lights || []).forEach((l, nr) => kanaele.push({ nr, art: "licht", an: !!l.ison, helligkeit: l.brightness }));
  (s.rollers || []).forEach((r, nr) => kanaele.push({ nr, art: "rollo", zustand: r.state, position: r.current_pos }));
  const sensoren = {};
  if (s.tmp?.value != null) sensoren.temperatur = s.tmp.value;
  if (s.hum?.value != null) sensoren.feuchte = s.hum.value;
  return { erreichbar: true, kanaele, sensoren };
}

const hatKanaele = (s) => Object.keys(s).some((k) => /^(switch|light|cover):/.test(k));

// befehl: { nr, art, aktion: an|aus|auf|zu|stopp }
async function schalten(g, { nr = 0, art = "schalter", aktion }) {
  const a = g.adresse;
  let url;
  if (g.gen >= 2) {
    if (art === "rollo") url = `http://${a}/rpc/Cover.${{ auf: "Open", zu: "Close", stopp: "Stop" }[aktion]}?id=${nr}`;
    else url = `http://${a}/rpc/${art === "licht" ? "Light" : "Switch"}.Set?id=${nr}&on=${aktion === "an"}`;
  } else {
    if (art === "rollo") url = `http://${a}/roller/${nr}?go=${{ auf: "open", zu: "close", stopp: "stop" }[aktion]}`;
    else url = `http://${a}/${art === "licht" ? "light" : "relay"}/${nr}?turn=${aktion === "an" ? "on" : "off"}`;
  }
  const r = await holen(url, 3000);
  if (!r) throw new Error("Shelly antwortet nicht");
  if (r._auth) throw new Error("Shelly ist mit Passwort geschützt");
}

module.exports = { suchen, status, schalten };
