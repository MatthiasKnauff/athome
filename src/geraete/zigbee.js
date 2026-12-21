// Zigbee über den ConBee III (zigbee-herdsman, Adapter „deconz“) – Gerätewissen aus zigbee-herdsman-converters.
// Der Stick wird erst geöffnet, wenn er in athome übernommen ist. athome gründet dabei ein eigenes Netz;
// die Netzparameter liegen im Daten-Volume, damit das Netz bei jedem Neustart dasselbe bleibt.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { EventEmitter } = require("events");

// Zigbee-Sticks selbst finden: die Compose-Vorlage blendet /dev des Hosts unter /hostdev ein.
// Erkannt wird über Hersteller/Modell aus /sys (USB-Kennung), nicht über den Gerätenamen – ttyUSB0 kann wechseln.
const HOSTDEV = process.env.HOSTDEV || "/hostdev";
const ZIGBEE_USB = /dresden|conbee|deconz|zigbee|sonoff|skyconnect|home assistant connect|slzb|ember|texas instruments/i;

function lies(datei) {
  try { return fs.readFileSync(datei, "utf8").trim(); } catch { return ""; }
}

function suchen() {
  const sticks = [];
  for (const dir of [HOSTDEV, "/dev"]) {
    let namen = [];
    try { namen = fs.readdirSync(dir).filter((n) => /^tty(USB|ACM)\d+$/.test(n)); } catch {}
    for (const n of namen) {
      if (sticks.some((s) => s.tty === n)) continue;
      // /sys/class/tty/ttyUSB0/device → Schnittstelle; zwei Ebenen höher liegt das USB-Gerät
      const usb = [path.join("/sys/class/tty", n, "device", ".."), path.join("/sys/class/tty", n, "device", "..", "..")]
        .find((d) => lies(path.join(d, "idVendor")));
      const hersteller = usb ? lies(path.join(usb, "manufacturer")) : "";
      const produkt = usb ? lies(path.join(usb, "product")) : "";
      const text = `${hersteller} ${produkt}`;
      sticks.push({
        pfad: path.join(dir, n), tty: n, name: (produkt || n) + (hersteller ? ` (${hersteller})` : ""),
        // ohne USB-Angaben (z. B. wenn /sys im Container fehlt) gilt das Gerät als möglicher Stick
        zigbee: !usb || ZIGBEE_USB.test(text), conbee: !usb || /conbee|dresden/i.test(text),
      });
    }
  }
  // Zigbee-Sticks zuerst, ConBee ganz vorn; unbekannte serielle Geräte bleiben als Möglichkeit dahinter
  return sticks.sort((a, b) => b.conbee - a.conbee || b.zigbee - a.zigbee);
}

function netzParameter(ordner) {
  const datei = path.join(ordner, "netz.json");
  try { return JSON.parse(fs.readFileSync(datei, "utf8")); } catch {}
  const n = {
    panID: 0x1000 + crypto.randomInt(0xe000),
    extendedPanID: [...crypto.randomBytes(8)],
    networkKey: [...crypto.randomBytes(16)],
    channelList: [25], // Kanal 25 liegt außerhalb der üblichen WLAN-Kanäle 1/6/11
  };
  fs.mkdirSync(ordner, { recursive: true });
  fs.writeFileSync(datei, JSON.stringify(n));
  return n;
}

// Werte aus den Konvertern in eine einfache Form: { an, helligkeit, temperatur, feuchte, batterie, kontakt, bewegung, … }
const UEBERSETZUNG = {
  state: "an", brightness: "helligkeit", temperature: "temperatur", humidity: "feuchte", battery: "batterie",
  contact: "geschlossen", occupancy: "bewegung", water_leak: "wasser", illuminance: "helligkeitLux", power: "leistung",
  local_temperature: "ist", occupied_heating_setpoint: "soll", current_heating_setpoint: "soll", position: "position",
  action: "aktion", linkquality: "funk",
};

class Netz extends EventEmitter {
  constructor({ pfad, ordner, adapter = "deconz" }) {
    super();
    this.adapter = adapter;
    this.pfad = pfad;
    this.ordner = ordner;
    this.controller = null;
    this.zustand = {};   // ieee -> Werte
    this.definitionen = {};
    this.koppelnBis = 0;
    this.fehler = "";
  }

  async starten() {
    const { Controller } = await import("zigbee-herdsman");
    this.zhc = await import("zigbee-herdsman-converters");
    fs.mkdirSync(this.ordner, { recursive: true });
    this.controller = new Controller({
      network: netzParameter(this.ordner),
      transport: { path: this.pfad, adapter: this.adapter, baudRate: 115200 },
      databasePath: path.join(this.ordner, "database.db"),
      databaseBackupPath: path.join(this.ordner, "database.db.backup"),
      backupPath: path.join(this.ordner, "coordinator_backup.json"),
      adapter: { disableLED: false },
      acceptJoiningDeviceHandler: async () => true,
    });
    this.controller.on("message", (m) => this.nachricht(m).catch(() => {}));
    this.controller.on("deviceInterview", (e) => this.interview(e).catch(() => {}));
    this.controller.on("deviceJoined", (e) => this.emit("neu", e.device.ieeeAddr));
    this.controller.on("deviceLeave", (e) => { delete this.zustand[e.ieeeAddr]; this.emit("weg", e.ieeeAddr); });
    this.controller.on("permitJoinChanged", (e) => { this.koppelnBis = e.permitted ? Date.now() + (e.time || 0) * 1000 : 0; });
    this.controller.on("adapterDisconnected", () => { this.fehler = "Stick getrennt"; this.emit("getrennt"); });
    await this.controller.start();
    for (const dev of this.geraeteRoh()) await this.definition(dev);
  }

  geraeteRoh() {
    return this.controller ? this.controller.getDevices().filter((d) => d.type !== "Coordinator") : [];
  }

  async definition(dev) {
    if (!this.definitionen[dev.ieeeAddr]) {
      try { this.definitionen[dev.ieeeAddr] = await this.zhc.findByDevice(dev); } catch {}
    }
    return this.definitionen[dev.ieeeAddr];
  }

  async interview({ status, device }) {
    this.emit("interview", { ieee: device.ieeeAddr, status });
    if (status !== "successful") return;
    delete this.definitionen[device.ieeeAddr];
    const def = await this.definition(device);
    if (def?.configure) {
      try { await def.configure(device, this.controller.getDevicesByType("Coordinator")[0].getEndpoint(1), def); } catch {}
    }
    this.emit("bereit", device.ieeeAddr);
  }

  async nachricht(m) {
    const dev = m.device;
    const def = await this.definition(dev);
    if (!def) return;
    const werte = {};
    const z = this.zustand[dev.ieeeAddr] || (this.zustand[dev.ieeeAddr] = {});
    for (const fz of def.fromZigbee || []) {
      const typen = Array.isArray(fz.type) ? fz.type : [fz.type];
      if (fz.cluster !== m.cluster || !typen.includes(m.type)) continue;
      try {
        const r = await fz.convert(def, { ...m }, () => {}, {}, { state: z, device: dev, deviceExposesChanged: () => {} });
        if (r) Object.assign(werte, r);
      } catch {}
    }
    werte.linkquality = m.linkquality;
    for (const [k, v] of Object.entries(werte)) z[UEBERSETZUNG[k] || k] = k === "state" ? v === "ON" : k === "contact" ? !!v : v;
    this.emit("werte", dev.ieeeAddr, z);
  }

  // Wert setzen, z. B. ("state", "ON"), ("brightness", 128), ("occupied_heating_setpoint", 21)
  async setzen(ieee, key, wert) {
    const dev = this.controller?.getDeviceByIeeeAddr(ieee);
    if (!dev) throw new Error("Zigbee-Gerät unbekannt");
    const def = await this.definition(dev);
    const tz = (def?.toZigbee || []).find((c) => c.key?.includes(key) && c.convertSet);
    if (!tz) throw new Error(`Das Gerät kann „${key}“ nicht`);
    const ep = def.endpoint?.(dev)?.default ? dev.getEndpoint(def.endpoint(dev).default) : dev.endpoints[0];
    const z = this.zustand[ieee] || (this.zustand[ieee] = {});
    const r = await tz.convertSet(ep, key, wert, {
      message: { [key]: wert }, device: dev, mapped: def, options: {}, state: z, endpoint_name: undefined,
      publish: () => {}, deviceExposesChanged: () => {},
    });
    if (r?.state) for (const [k, v] of Object.entries(r.state)) z[UEBERSETZUNG[k] || k] = k === "state" ? v === "ON" : v;
    return z;
  }

  async koppeln(sekunden = 180) {
    await this.controller.permitJoin(sekunden);
    this.koppelnBis = Date.now() + sekunden * 1000;
  }

  async entfernen(ieee) {
    const dev = this.controller?.getDeviceByIeeeAddr(ieee);
    if (dev) await dev.removeFromNetwork().catch(() => {});
    delete this.zustand[ieee];
  }

  // Für die Geräteliste: was ist es, was kann es
  async liste() {
    const aus = [];
    for (const dev of this.geraeteRoh()) {
      const def = await this.definition(dev);
      const kann = new Set();
      const sammeln = (e) => {
        if (e.features) e.features.forEach(sammeln);
        if (e.property) kann.add(UEBERSETZUNG[e.property] || e.property);
      };
      try { (typeof def?.exposes === "function" ? def.exposes(dev, {}) : def?.exposes || []).forEach(sammeln); } catch {}
      aus.push({
        ieee: dev.ieeeAddr,
        modell: def ? `${def.vendor} ${def.model}` : dev.modelID || "unbekanntes Gerät",
        beschreibung: def?.description || "",
        bekannt: !!def,
        interview: dev.interviewState || (dev.interviewCompleted ? "SUCCESSFUL" : "PENDING"),
        kann: [...kann],
        zustand: this.zustand[dev.ieeeAddr] || {},
      });
    }
    return aus;
  }

  async stoppen() {
    if (this.controller) await this.controller.stop().catch(() => {});
    this.controller = null;
  }
}

module.exports = { suchen, Netz };
