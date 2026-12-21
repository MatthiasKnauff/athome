"use strict";
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function api(pfad, daten) {
  const r = await fetch("/api/" + pfad, daten === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(daten) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && pfad !== "anmelden") { start(); throw new Error("Nicht angemeldet"); }
  if (!r.ok) throw new Error(j.fehler || "Fehler " + r.status);
  return j;
}
function melden(text) {
  const m = $("#meldung");
  m.textContent = text; m.hidden = false;
  clearTimeout(melden.t); melden.t = setTimeout(() => (m.hidden = true), 3500);
}

let sitzung = null;
let stand = { wohnung: { raeume: [] }, geraete: [], aufgaben: [], suche: {} };
const TYPEN = { wohnen: "Wohnen", schlafen: "Schlafen", kueche: "Küche", bad: "Bad", flur: "Flur", arbeiten: "Arbeiten", kind: "Kinderzimmer", essen: "Essen", abstell: "Abstellraum", aussen: "Außen", sonstiges: "Sonstiges" };
const QUELLE = { shelly: "Shelly", maxcube: "MAX! Cube", max: "MAX! Heizung", zigbee: "Zigbee" };

// ------------------------------------------------------------------ Start, Anmeldung
async function start() {
  sitzung = await api("sitzung");
  if (sitzung.umgebung === "test") { $("#banner").textContent = `Testserver – wird ${sitzung.version}`; $("#banner").hidden = false; }
  if (!sitzung.benutzer) {
    $("#app").hidden = true; $("#tor").hidden = false;
    $("#torText").textContent = sitzung.ersteinrichtung ? "Willkommen! Lege dein Admin-Konto an." : "Bitte anmelden.";
    $("#torKnopf").textContent = sitzung.ersteinrichtung ? "Konto anlegen" : "Anmelden";
    return;
  }
  $("#tor").hidden = true; $("#app").hidden = false;
  $("#versionText").textContent = `athome ${sitzung.version} · angemeldet als ${sitzung.benutzer.name}`;
  zeigeSeite();
  await neuLaden();
  if (!stand.suche.zeit && sitzung.benutzer.rolle === "admin") suchen();
}

$("#torForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  try {
    await api(sitzung.ersteinrichtung ? "ersteinrichtung" : "anmelden", f);
    $("#torFehler").textContent = "";
    start();
  } catch (err) { $("#torFehler").textContent = err.message; }
});
$("#abmelden").onclick = async () => { await api("abmelden", {}); start(); };

// ------------------------------------------------------------------ Seiten
function zeigeSeite() {
  const seite = location.hash.slice(1) || "wohnung";
  document.querySelectorAll("main > section").forEach((s) => s.classList.toggle("aktiv", s.dataset.seite === seite));
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("aktiv", a.dataset.seite === seite));
  if (seite === "einstellungen") einstellungenLaden();
}
addEventListener("hashchange", zeigeSeite);

async function neuLaden() {
  stand = await api("stand");
  zeichnen();
}
setInterval(() => { if (sitzung?.benutzer && !document.hidden) neuLaden().catch(() => {}); }, 5000);

function zeichnen() {
  wohnungZeichnen();
  geraeteZeichnen();
  aufgabenZeichnen();
  uebernahmeZeichnen();
  if (!raumEditorOffen) raumEditorZeichnen();
}

// ------------------------------------------------------------------ Wohnung
function elementHtml(g) {
  const z = g.zustand || {};
  const name = esc(g.name || g.werksname);
  if (g.quelle === "max") return maxHtml(g, name);
  if (g.quelle === "zigbee") return zigbeeHtml(g, name);
  if (!z.erreichbar) return `<div class="element"><div class="name">${name}<small>${z.passwort ? "Passwort geschützt" : "nicht erreichbar"}</small></div></div>`;
  const teile = (z.kanaele || []).map((k) => {
    const label = z.kanaele.length > 1 ? `${name} ${k.nr + 1}` : name;
    if (k.art === "rollo") {
      return `<div class="element"><div class="name">${label}<small>${k.position != null ? k.position + " % offen" : esc(k.zustand || "")}</small></div>
        <div class="rollo">${["auf", "stopp", "zu"].map((a) => `<button data-schalten="${g.id}" data-nr="${k.nr}" data-art="rollo" data-aktion="${a}">${{ auf: "▲", stopp: "■", zu: "▼" }[a]}</button>`).join("")}</div></div>`;
    }
    const info = k.leistung != null ? `${Math.round(k.leistung)} W` : k.art === "licht" ? "Licht" : "Schalter";
    return `<div class="element"><div class="name">${label}<small>${info}</small></div>
      <button class="schalter ${k.an ? "an" : ""}" aria-label="${label} ${k.an ? "aus" : "an"}schalten" data-schalten="${g.id}" data-nr="${k.nr}" data-art="${k.art}" data-aktion="${k.an ? "aus" : "an"}"></button></div>`;
  });
  const s = z.sensoren || {};
  if (s.temperatur != null || s.feuchte != null) {
    teile.push(`<div class="element"><div class="name">${name}<small>Sensor</small></div><b>${s.temperatur != null ? s.temperatur.toFixed(1) + " °C" : ""} ${s.feuchte != null ? Math.round(s.feuchte) + " %" : ""}</b></div>`);
  }
  return teile.join("") || `<div class="element"><div class="name">${name}<small>${esc(g.modell)}</small></div></div>`;
}

const grad = (t) => (t == null ? "–" : t.toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " °C");
const MODUSNAME = { auto: "Wochenprogramm", manuell: "von Hand", urlaub: "Urlaub", boost: "Boost" };

function maxHtml(g, name) {
  if (g.typNr === 5) return ""; // Eco-Taster: nichts zu bedienen
  const live = g.zustand;
  const w = live || g.momentaufnahme;
  if (g.typNr === 4) {
    return `<div class="element"><div class="name">${name}<small>Fensterkontakt</small></div><b>${w?.fensterOffen == null ? "–" : w.fensterOffen ? "offen" : "zu"}</b></div>`;
  }
  const info = [w?.ist != null ? "ist " + grad(w.ist) : "", w?.modus ? MODUSNAME[w.modus] : "", w?.ventil != null && g.typNr !== 3 ? `Ventil ${w.ventil} %` : "", w?.batterieLeer ? "⚠ Batterie" : ""].filter(Boolean).join(" · ");
  if (!live || !stand.heizung?.verbunden) {
    const alt = g.momentaufnahme ? ` · Stand ${new Date(g.momentaufnahme.zeit).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}` : "";
    return `<div class="element"><div class="name">${name}<small>${info || esc(g.modell)}${alt}</small></div><b>${grad(w?.soll)}</b></div>`;
  }
  return `<div class="element"><div class="name">${name}<small>${info}</small></div>
    <div class="regler">
      <button data-heizung="${g.id}" data-soll="${Math.max(4.5, w.soll - 0.5)}" aria-label="kälter">−</button>
      <b>${grad(w.soll)}</b>
      <button data-heizung="${g.id}" data-soll="${Math.min(30.5, w.soll + 0.5)}" aria-label="wärmer">+</button>
      ${w.modus !== "auto" ? `<button data-heizung="${g.id}" data-modus="auto" title="zurück zum Wochenprogramm">Auto</button>` : ""}
    </div></div>`;
}

function zigbeeHtml(g, name) {
  const z = g.zustand || {};
  const kann = new Set(g.kann || []);
  if (g.interview && g.interview !== "SUCCESSFUL") return `<div class="element"><div class="name">${name}<small>wird eingerichtet …</small></div></div>`;
  const zeilen = [];
  if (kann.has("an")) {
    zeilen.push(`<div class="element"><div class="name">${name}<small>${kann.has("helligkeit") ? "Licht" : "Schalter"}${z.leistung != null ? " · " + Math.round(z.leistung) + " W" : ""}</small></div>
      <button class="schalter ${z.an ? "an" : ""}" aria-label="${name} ${z.an ? "aus" : "an"}schalten" data-zigbee="${g.id}" data-key="state" data-wert="${z.an ? "OFF" : "ON"}"></button></div>`);
    if (kann.has("helligkeit")) {
      zeilen.push(`<div class="element"><div class="name"><small>Helligkeit</small></div><input type="range" min="1" max="254" value="${z.helligkeit ?? 254}" data-zigbee-regler="${g.id}" data-key="brightness" aria-label="Helligkeit ${name}"></div>`);
    }
  }
  if (kann.has("soll")) {
    const s = z.soll ?? 20;
    zeilen.push(`<div class="element"><div class="name">${name}<small>ist ${grad(z.ist)}</small></div><div class="regler">
      <button data-zigbee="${g.id}" data-key="occupied_heating_setpoint" data-wert="${s - 0.5}" aria-label="kälter">−</button><b>${grad(s)}</b>
      <button data-zigbee="${g.id}" data-key="occupied_heating_setpoint" data-wert="${s + 0.5}" aria-label="wärmer">+</button></div></div>`);
  }
  const werte = [
    z.temperatur != null && grad(z.temperatur), z.feuchte != null && Math.round(z.feuchte) + " %",
    z.geschlossen != null && (z.geschlossen ? "zu" : "offen"), z.bewegung != null && (z.bewegung ? "Bewegung" : "ruhig"),
    z.wasser && "⚠ Wasser",
  ].filter(Boolean);
  if (werte.length || !zeilen.length) {
    zeilen.push(`<div class="element"><div class="name">${name}<small>${esc(g.modell)}${z.batterie != null ? " · Batterie " + z.batterie + " %" : ""}</small></div><b>${werte.join(" · ")}</b></div>`);
  }
  return zeilen.join("");
}

function wohnungZeichnen() {
  const el = $("#raeume");
  const raeume = stand.wohnung.raeume;
  const steuerbar = stand.geraete.filter((g) => g.quelle !== "maxcube");
  if (!raeume.length) {
    el.innerHTML = `<div class="karte leerhinweis" style="grid-column:1/-1">Noch keine Räume.<br>Unter <a href="#einrichten">Einrichten</a> deine Wohnung beschreiben – ${steuerbar.length} Gerät(e) sind schon gefunden.</div>`;
    return;
  }
  const ohne = steuerbar.filter((g) => !g.raumId);
  el.innerHTML = [...raeume, ...(ohne.length ? [{ id: "", name: "Ohne Raum", typ: "" }] : [])].map((r) => {
    const gs = steuerbar.filter((g) => (g.raumId || "") === r.id);
    return `<div class="raum"><h3>${esc(r.name)}<span>${TYPEN[r.typ] || ""}</span></h3>${gs.map(elementHtml).join("") || `<p class="leise">Keine Geräte</p>`}</div>`;
  }).join("");
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-schalten],[data-heizung],[data-zigbee]");
  if (!b) return;
  const d = b.dataset;
  b.disabled = true;
  try {
    if (d.schalten) await api(`geraete/${encodeURIComponent(d.schalten)}/schalten`, { nr: +d.nr, art: d.art, aktion: d.aktion });
    if (d.heizung) await api(`geraete/${encodeURIComponent(d.heizung)}/heizung`, d.modus === "auto" ? { modus: "auto" } : { modus: "manuell", soll: +d.soll });
    if (d.zigbee) await api(`geraete/${encodeURIComponent(d.zigbee)}/zigbee`, { key: d.key, wert: isNaN(+d.wert) ? d.wert : +d.wert });
    await neuLaden();
  } catch (err) { melden(err.message); } finally { b.disabled = false; }
});
document.addEventListener("change", async (e) => {
  const r = e.target.closest("[data-zigbee-regler]");
  if (!r) return;
  try { await api(`geraete/${encodeURIComponent(r.dataset.zigbeeRegler)}/zigbee`, { key: r.dataset.key, wert: +r.value }); await neuLaden(); }
  catch (err) { melden(err.message); }
});

// ------------------------------------------------------------------ Geräte
async function suchen() {
  const k = $("#suchKnopf");
  k.disabled = true; k.textContent = "Suche läuft …";
  try { await api("suchen", {}); await neuLaden(); melden("Suche fertig"); }
  catch (err) { melden(err.message); }
  finally { k.disabled = false; k.textContent = "Geräte suchen"; }
}
$("#suchKnopf").onclick = suchen;

function geraeteZeichnen() {
  const s = stand.suche;
  $("#suchStand").textContent = s.laeuft ? "Suche läuft …" : s.zeit ? `Zuletzt gesucht ${new Date(s.zeit).toLocaleString("de-DE")} · Netz ${(s.netze || []).map((n) => n + ".x").join(", ")}` : "Noch nicht gesucht.";
  const raumOpt = (g) => `<option value="">– kein Raum –</option>` + stand.wohnung.raeume.map((r) => `<option value="${r.id}" ${g.raumId === r.id ? "selected" : ""}>${esc(r.name)}</option>`).join("");
  const gruppen = {};
  for (const g of stand.geraete) (gruppen[g.quelle] ||= []).push(g);
  let html = koppelHtml();
  for (const [q, liste] of Object.entries(gruppen)) {
    html += `<div class="gruppe">${QUELLE[q] || q} · ${liste.length}</div>`;
    for (const g of liste) {
      const marker = [
        g.offline ? `<span class="marker rot">offline</span>` : "",
        g.passwort ? `<span class="marker warn">Passwort</span>` : "",
        g.unsicher ? `<span class="marker warn">Raum prüfen</span>` : "",
        g.quelle === "maxcube" ? (g.geprueft ? (g.frei ? `<span class="marker">frei</span>` : `<span class="marker warn">belegt</span>`) : "") : "",
      ].join("");
      if (g.quelle === "maxcube") {
        html += `<div class="geraet"><div class="kopf"><b>${esc(g.werksname)}</b>${stand.heizung?.verbunden ? `<span class="marker">übernommen</span>` : marker}</div>
          ${stand.heizung?.verbunden ? "<span></span>" : `<button class="zweit" data-lesen="${g.id}">Räume lesen</button>`}
          <div class="meta">${esc(g.adresse)} · ${g.geprueft && !g.frei ? esc(g.grund) : "Liest Räume und Thermostate einmal aus und trennt sofort wieder."}${g.maxRaeume ? " · Räume: " + g.maxRaeume.map(esc).join(", ") : ""}</div></div>`;
        continue;
      }
      html += `<div class="geraet"><div class="kopf"><input value="${esc(g.name || g.werksname)}" data-name="${g.id}" aria-label="Name">${marker}</div>
        <select data-raum="${g.id}" aria-label="Raum">${raumOpt(g)}</select>
        <div class="meta">${esc(g.modell)}${g.adresse ? " · " + esc(g.adresse) : ""}${g.maxRaum ? " · MAX!-Raum " + esc(g.maxRaum) : ""}${g.gen ? " · Gen " + g.gen : ""}${g.quelle === "zigbee" && !g.bekannt ? " · Gerät noch unbekannt – nur Grundfunktionen" : ""}${g.quelle === "zigbee" ? ` · <a href="#" data-entfernen="${g.id}">aus dem Netz entfernen</a>` : ""}</div></div>`;
    }
  }
  const liste = $("#geraeteListe");
  if (liste.contains(document.activeElement)) return; // nicht beim Tippen neu zeichnen
  liste.innerHTML = html || `<div class="karte leerhinweis">Noch keine Geräte gefunden.</div>`;
}

$("#geraeteListe").addEventListener("change", async (e) => {
  const t = e.target;
  try {
    if (t.dataset.name) await api(`geraete/${encodeURIComponent(t.dataset.name)}`, { name: t.value });
    if (t.dataset.raum) await api(`geraete/${encodeURIComponent(t.dataset.raum)}`, { raumId: t.value });
    t.blur(); await neuLaden();
  } catch (err) { melden(err.message); }
});
function koppelHtml() {
  const z = stand.zigbee || {};
  if (!z.laeuft) return "";
  const rest = Math.max(0, Math.round((z.koppelnBis - Date.now()) / 1000));
  if (!rest) {
    return `<div class="karte koppeln"><div><b>Zigbee</b><p class="leise">Neues Gerät hinzufügen: Koppeln starten, dann das Gerät in den Koppelmodus bringen.</p></div>
      <button class="primaer" data-koppeln>Zigbee koppeln</button></div>`;
  }
  return `<div class="karte koppeln aktiv"><div><b>Koppeln läuft – noch ${Math.floor(rest / 60)}:${String(rest % 60).padStart(2, "0")}</b>
    <p>Jetzt das Gerät in den Koppelmodus bringen:</p>
    <ul>
      <li><b>Lampe</b> (Hue, IKEA, …): 6× aus- und einschalten, je etwa 1 Sekunde – sie blinkt, wenn es geklappt hat.</li>
      <li><b>Sensor oder Taster</b>: Knopf (oft mit Büroklammer) 5–10 Sekunden halten, bis die LED blinkt.</li>
      <li><b>Steckdose</b>: Knopf 5 Sekunden halten.</li>
      <li>Gerät dabei höchstens ein paar Meter vom Stick oder einem anderen Netzgerät entfernt halten.</li>
    </ul></div></div>`;
}

$("#geraeteListe").addEventListener("click", async (e) => {
  const k = e.target.closest("[data-koppeln]");
  if (k) {
    k.disabled = true;
    try { await api("zigbee/koppeln", {}); await neuLaden(); } catch (err) { melden(err.message); }
    return;
  }
  const w = e.target.closest("[data-entfernen]");
  if (w) {
    e.preventDefault();
    if (!confirm("Gerät aus dem Zigbee-Netz entfernen? Danach muss es neu gekoppelt werden.")) return;
    try { await api(`geraete/${encodeURIComponent(w.dataset.entfernen)}/entfernen`, {}); await neuLaden(); } catch (err) { melden(err.message); }
    return;
  }
  const b = e.target.closest("[data-lesen]");
  if (!b) return;
  b.disabled = true; b.textContent = "liest …";
  try {
    const r = await api(`geraete/${encodeURIComponent(b.dataset.lesen)}/lesen`, {});
    melden(r.frei ? `${r.geraete.length} MAX!-Geräte in ${r.raeume.length} Räumen gelesen` : "Cube ist belegt: " + r.grund);
    await neuLaden();
  } catch (err) { melden(err.message); }
});

// ------------------------------------------------------------------ Einrichten
function aufgabenZeichnen() {
  const a = stand.aufgaben;
  const jetzt = a.filter((x) => x.stufe === "jetzt").length;
  $("#aufgabenZahl").hidden = !jetzt; $("#aufgabenZahl").textContent = jetzt;
  const reihen = { jetzt: 0, info: 1, spaeter: 2 };
  const name = { jetzt: "jetzt", info: "Info", spaeter: "später" };
  $("#aufgaben").innerHTML = [...a].sort((x, y) => reihen[x.stufe] - reihen[y.stufe]).map((x) =>
    `<div class="karte aufgabe ${x.stufe}"><h3>${esc(x.titel)} <span class="marker ${x.stufe === "jetzt" ? "rot" : x.stufe === "spaeter" ? "warn" : ""}">${name[x.stufe]}</span></h3><p>${esc(x.text)}</p></div>`
  ).join("") || `<div class="karte leise">Alles erledigt.</div>`;
  const ta = $("#beschreibung");
  if (!ta.value && stand.wohnung.beschreibung && document.activeElement !== ta) ta.value = stand.wohnung.beschreibung;
}

$("#kiKnopf").onclick = async () => {
  const k = $("#kiKnopf");
  k.disabled = true; k.textContent = "KI denkt nach …"; $("#kiFehler").textContent = "";
  try {
    await api("wohnung/ki", { beschreibung: $("#beschreibung").value });
    raumEditorOffen = false;
    await neuLaden();
    melden("Wohnung angelegt");
    location.hash = "#wohnung";
  } catch (err) { $("#kiFehler").textContent = err.message; }
  finally { k.disabled = false; k.textContent = "Wohnung anlegen"; }
};

// Spracheingabe (Browser-Spracherkennung, Deutsch)
(function () {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const knopf = $("#mikro");
  if (!SR) { knopf.hidden = true; return; }
  let rec = null;
  knopf.onclick = () => {
    if (rec) { rec.stop(); return; }
    rec = new SR();
    rec.lang = "de-DE"; rec.continuous = true; rec.interimResults = false;
    const ta = $("#beschreibung");
    rec.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) ta.value += (ta.value && !ta.value.endsWith(" ") ? " " : "") + e.results[i][0].transcript.trim();
    };
    rec.onend = () => { rec = null; knopf.classList.remove("an"); knopf.textContent = "🎤 Sprechen"; };
    rec.onerror = (e) => melden("Mikrofon: " + e.error);
    rec.start();
    knopf.classList.add("an"); knopf.textContent = "■ Aufnahme beenden";
  };
})();

// Räume von Hand
let raumEditorOffen = false;
let raumEntwurf = [];
function raumEditorZeichnen() {
  raumEntwurf = stand.wohnung.raeume.map((r) => ({ ...r }));
  raumZeilen();
}
function raumZeilen() {
  $("#raumEditor").innerHTML = raumEntwurf.map((r, i) => `<div class="raumzeile">
    <input value="${esc(r.name)}" data-i="${i}" data-feld="name" aria-label="Raumname">
    <select data-i="${i}" data-feld="typ">${Object.entries(TYPEN).map(([k, v]) => `<option value="${k}" ${r.typ === k ? "selected" : ""}>${v}</option>`).join("")}</select>
    <button class="zweit" data-weg="${i}" aria-label="Raum entfernen">✕</button></div>`).join("") || `<p class="leise">Noch keine Räume – am einfachsten oben beschreiben.</p>`;
}
$("#raumEditor").addEventListener("input", (e) => { const t = e.target; if (t.dataset.i) { raumEntwurf[t.dataset.i][t.dataset.feld] = t.value; raumEditorOffen = true; } });
$("#raumEditor").addEventListener("click", (e) => { const b = e.target.closest("[data-weg]"); if (b) { raumEntwurf.splice(+b.dataset.weg, 1); raumEditorOffen = true; raumZeilen(); } });
$("#raumNeu").onclick = () => { raumEntwurf.push({ name: "", typ: "sonstiges" }); raumEditorOffen = true; raumZeilen(); };
$("#raumSpeichern").onclick = async () => {
  try {
    await api("wohnung/raeume", { raeume: raumEntwurf.filter((r) => r.name.trim()) });
    raumEditorOffen = false; await neuLaden(); melden("Räume gespeichert");
  } catch (err) { melden(err.message); }
};

// ------------------------------------------------------------------ Einstellungen
async function einstellungenLaden() {
  try {
    const e = await api("einstellungen");
    const f = $("#einstForm");
    f.kiModell.value = e.kiModell;
    f.kiSchluessel.value = "";
    $("#einstStand").textContent = e.kiSchluessel ? `Schlüssel eingetragen (${e.kiSchluessel})` : "Noch kein Schlüssel eingetragen.";
  } catch {}
}
function uebernahmeZeichnen() {
  const h = stand.heizung || {}, z = stand.zigbee || {};
  $("#maxSchalter").classList.toggle("an", !!h.uebernommen);
  $("#maxText").textContent = !h.uebernommen ? "Aus – openHAB steuert die Heizung." : h.verbunden ? "Verbunden – du steuerst die Heizung in athome." : `Keine Verbindung: ${h.fehler || "…"}`;
  $("#zigbeeSchalter").classList.toggle("an", !!z.uebernommen);
  $("#zigbeeSchalter").disabled = !!z.nurProduktiv;
  const stick = (z.sticks || []).find((s) => s.zigbee);
  $("#zigbeeText").textContent = z.nurProduktiv
    ? "Nur im Produktivsystem – der Testserver lässt den Stick in Ruhe."
    : !z.uebernommen
    ? (stick ? `Aus – Stick gefunden: ${stick.name}.` : "Aus – noch kein Zigbee-Stick gefunden.")
    : z.laeuft ? "Läuft – eigenes Zigbee-Netz von athome." : `Startet nicht: ${z.fehler || "…"}`;
}
$("#maxSchalter").onclick = async () => {
  const an = !stand.heizung?.uebernommen;
  if (an && !confirm("MAX! Cube übernehmen?\n\nVorher in openHAB die MAX!-Cube-Bridge deaktivieren – sonst bleibt der Cube belegt.")) return;
  try { await api("max/uebernehmen", { an }); await neuLaden(); } catch (err) { melden(err.message); }
};
$("#zigbeeSchalter").onclick = async () => {
  const an = !stand.zigbee?.uebernommen;
  if (an && !confirm("Zigbee übernehmen?\n\nathome gründet auf dem Stick ein eigenes Zigbee-Netz. Das bisherige Netz von openHAB ist damit weg – alle Zigbee-Geräte müssen einmal neu gekoppelt werden.\n\nVorher in openHAB das Zigbee-Thing deaktivieren.")) return;
  try { await api("zigbee/uebernehmen", { an }); await neuLaden(); } catch (err) { melden(err.message); }
};

$("#einstForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try { await api("einstellungen", Object.fromEntries(new FormData(e.target))); melden("Gespeichert"); einstellungenLaden(); neuLaden(); }
  catch (err) { melden(err.message); }
});

start();
