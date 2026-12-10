// „Was du tun musst“: aus dem Stand der Suche konkrete Handgriffe für den Bewohner ableiten.
// stufe: jetzt | spaeter | info
function aufgaben({ daten, suche, kiSchluessel }) {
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
      if (!c.geprueft) {
        a.push({ stufe: "info", titel: "MAX! Cube gefunden",
          text: `Unter ${c.adresse}. Solange openHAB ihn benutzt, liest athome ihn nur auf Knopfdruck kurz aus („Räume lesen“ unter Geräte).` });
      } else if (!c.frei) {
        a.push({ stufe: "spaeter", titel: "MAX! Cube an athome übergeben",
          text: "Der Cube ist belegt (openHAB). Wenn du umsteigst: in openHAB unter Einstellungen → Things die MAX!-Cube-Bridge deaktivieren, dann hier „Räume lesen“." });
      }
    }
    if (!suche.zigbee?.length) {
      a.push({ stufe: "spaeter", titel: "ConBee III an athome durchreichen",
        text: "Der Stick ist im Container nicht sichtbar – das ist richtig, solange openHAB ihn hat. Zum Umstieg: in openHAB das Zigbee-Thing deaktivieren, den Stick in Proxmox an den Docker-3-Container durchreichen und in athome freischalten. Die genauen Handgriffe zeigt athome dann Schritt für Schritt." });
    }
  }

  for (const h of daten.kiHinweise || []) a.push({ stufe: "info", titel: "Hinweis aus deiner Beschreibung", text: h });

  if (geraete.length && !daten.wohnung.raeume.length) {
    a.push({ stufe: "jetzt", titel: "Wohnung beschreiben",
      text: "Unter „Einrichten“ deine Wohnung beschreiben (gern per Mikrofon) – athome legt daraus die Räume an und ordnet die Geräte zu." });
  }
  const ohneRaum = geraete.filter((g) => g.quelle !== "maxcube" && !g.raumId);
  if (daten.wohnung.raeume.length && ohneRaum.length) {
    a.push({ stufe: "jetzt", titel: `${ohneRaum.length} Gerät(e) ohne Raum`, text: "Unter „Geräte“ jeweils den Raum wählen." });
  }
  return a;
}

module.exports = { aufgaben };
