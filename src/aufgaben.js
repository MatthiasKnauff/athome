// „Was du tun musst“: aus dem Stand der Suche konkrete Handgriffe für den Bewohner ableiten.
// stufe: jetzt | spaeter | info
function aufgaben({ daten, suche, kiSchluessel, heizung = {}, zigbee = {} }) {
  const a = [];
  const geraete = Object.values(daten.geraete);
  const shellys = geraete.filter((g) => g.quelle === "shelly");
  const cubes = geraete.filter((g) => g.quelle === "maxcube");

  if (!kiSchluessel) {
    a.push({ stufe: "jetzt", titel: "KI-Schlüssel eintragen",
      text: "Damit athome deine Beschreibung der Wohnung versteht, unter Einstellungen einen Claude-API-Schlüssel eintragen (console.anthropic.com → API Keys)." });
  }

  if (!suche?.zeit) {
    a.push({ stufe: "jetzt", titel: "Geräte suchen", text: "Auf „Geräte suchen“ tippen. Das dauert etwa 20 Sekunden." });
  } else {
    if (!shellys.length) {
      a.push({ stufe: "jetzt", titel: "Keine Shellys gefunden",
        text: `Gesucht wurde im Netz ${(suche.netze || []).map((n) => n + ".x").join(", ") || "(keins)"}. Sind die Shellys mit dem WLAN verbunden? Neue Shellys erst über ihr eigenes WLAN (shelly…) unter 192.168.33.1 mit deinem WLAN verbinden.` });
    }
    for (const g of shellys.filter((g) => g.passwort)) {
      a.push({ stufe: "jetzt", titel: `${g.name || g.werksname}: Passwort`,
        text: `Der Shelly unter ${g.adresse} ist mit Passwort geschützt. athome kann ihn so noch nicht schalten – bitte in der Weboberfläche des Shelly (http://${g.adresse}) unter Settings → Authentication den Schutz abschalten.` });
    }
    for (const g of shellys.filter((g) => g.offline)) {
      a.push({ stufe: "jetzt", titel: `${g.name || g.werksname} antwortet nicht`,
        text: `Zuletzt unter ${g.adresse} gesehen. Strom da? Hat er im Router eine neue Adresse bekommen? Dann einfach neu suchen.` });
    }
    if (!cubes.length) {
      a.push({ stufe: "jetzt", titel: "MAX! Cube nicht gefunden",
        text: "Der Cube antwortet nicht auf die Suche. Ist er eingeschaltet (LED) und per Netzwerkkabel im selben Netz wie Docker 3?" });
    }
    for (const c of cubes) {
      if (heizung.uebernommen) {
        if (!heizung.verbunden) {
          a.push({ stufe: "jetzt", titel: "MAX! Cube nicht verbunden",
            text: `${heizung.fehler || "Keine Verbindung"}. Hält openHAB ihn noch? In openHAB unter Einstellungen → Things die MAX!-Cube-Bridge deaktivieren – athome verbindet sich dann innerhalb einer halben Minute von selbst.` });
        }
      } else if (!c.geprueft) {
        a.push({ stufe: "info", titel: "MAX! Cube gefunden",
          text: `Unter ${c.adresse}. Solange openHAB ihn benutzt, liest athome ihn nur auf Knopfdruck kurz aus („Räume lesen“ unter Geräte).` });
      } else {
        a.push({ stufe: "spaeter", titel: "Heizung an athome übergeben",
          text: "1. In openHAB unter Einstellungen → Things die MAX!-Cube-Bridge deaktivieren. 2. In athome unter Einstellungen → Geräte übernehmen den MAX! Cube einschalten. Danach steuerst du die Heizung hier; die Wochenprogramme in den Thermostaten bleiben erhalten." });
      }
    }
    const sticks = zigbee.sticks || suche.zigbee || [];
    if (zigbee.uebernommen) {
      if (!zigbee.laeuft) {
        a.push({ stufe: "jetzt", titel: "Zigbee startet nicht", text: `${zigbee.fehler || "Unbekannter Fehler"}. Ist deCONZ auf Docker 1 gestoppt (nicht nur pausiert) und in der Deploy-Automatik beim Produktivserver ZIGBEE_GERAET=/dev/ttyUSB0 eingetragen?` });
      } else if (!geraete.some((g) => g.quelle === "zigbee")) {
        a.push({ stufe: "jetzt", titel: "Zigbee-Geräte koppeln",
          text: "Unter Geräte auf „Zigbee koppeln“ tippen und dann ein Gerät nach dem anderen in den Koppelmodus bringen. athome zeigt jedes neue Gerät sofort an." });
      }
    } else if (!sticks.length) {
      a.push({ stufe: "spaeter", titel: "ConBee III an athome übergeben",
        text: "Der Stick ist im Container noch nicht sichtbar. Zum Umstieg: 1. auf Docker 1 deCONZ stoppen und den automatischen Neustart abschalten (pausieren reicht nicht), 2. in der Deploy-Automatik bei athome für den Produktivserver die Variable ZIGBEE_GERAET=/dev/ttyUSB0 eintragen, 3. in athome unter Einstellungen übernehmen. athome gründet ein eigenes Zigbee-Netz – deine Zigbee-Geräte koppelst du danach einmal neu, athome führt dich durch." });
    } else {
      a.push({ stufe: "info", titel: "ConBee III ist sichtbar",
        text: "Wenn du so weit bist: deCONZ auf Docker 1 gestoppt lassen und in athome unter Einstellungen → Geräte übernehmen Zigbee einschalten." });
    }
  }

  for (const h of daten.kiHinweise || []) a.push({ stufe: "info", titel: "Hinweis aus deiner Beschreibung", text: h });

  if (geraete.length && !daten.wohnung.raeume.length) {
    a.push({ stufe: "jetzt", titel: "Wohnung beschreiben",
      text: "Unter „Einrichten“ deine Wohnung beschreiben (gern per Mikrofon) – athome legt daraus die Räume an und ordnet die Geräte zu." });
  }
  const ohneRaum = geraete.filter((g) => g.quelle !== "maxcube" && g.typNr !== 5 && !g.raumId);
  if (daten.wohnung.raeume.length && ohneRaum.length) {
    a.push({ stufe: "jetzt", titel: `${ohneRaum.length} Gerät(e) ohne Raum`, text: "Unter „Geräte“ jeweils den Raum wählen." });
  }
  return a;
}

module.exports = { aufgaben };
