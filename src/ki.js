// KI: aus der Beschreibung der Wohnung und den gefundenen Geräten ein Wohnungsmodell machen (Claude über die Anthropic-API).
const { laden } = require("./store");

function schluessel() {
  return laden().einstellungen.kiSchluessel || process.env.ANTHROPIC_API_KEY || "";
}
function modell() {
  return laden().einstellungen.kiModell || process.env.KI_MODELL || "claude-sonnet-5-5";
}

const ANWEISUNG = `Du richtest eine Smart-Home-App für eine Wohnung ein. Du bekommst die Beschreibung der Wohnung in den Worten
des Bewohners (oft gesprochen, mit Füllwörtern) und die Liste der Geräte, die die App im Netz gefunden hat.

Antworte NUR mit JSON in genau dieser Form:
{
  "raeume": [ { "name": "Wohnzimmer", "typ": "wohnen|schlafen|kueche|bad|flur|arbeiten|kind|essen|abstell|aussen|sonstiges" } ],
  "zuordnung": [ { "geraetId": "…", "raum": "Wohnzimmer", "name": "Deckenlampe", "sicher": true } ],
  "hinweise": [ "kurzer, konkreter Satz, was der Bewohner tun sollte" ]
}

Regeln:
- Räume in der Reihenfolge, wie man durch die Wohnung geht. Namen so, wie der Bewohner sie nennt.
- Ordne ein Gerät nur zu, wenn Gerätename, MAX!-Raumname oder Beschreibung einen Anhaltspunkt geben; sonst "sicher": false und raum leer.
- "name" ist ein sprechender Name für das Gerät (z. B. "Stehlampe", "Heizung Fenster"), nicht die Modellbezeichnung.
- Hinweise: z. B. wenn der Bewohner ein Gerät erwähnt, das nicht gefunden wurde (dann sagen, was er tun muss, etwa
  Shelly mit dem WLAN verbinden oder Zigbee-Gerät in den Koppelmodus bringen), oder wenn ein Gerät keinem Raum zuzuordnen ist.
  Höchstens 6 Hinweise. Deutsch, Du-Form.`;

async function wohnungsmodell(beschreibung, geraete) {
  const key = schluessel();
  if (!key) throw new Error("Kein KI-Schlüssel eingetragen (Einstellungen).");
  const liste = geraete.map((g) => ({
    geraetId: g.id, quelle: g.quelle, modell: g.modell, name: g.name || g.werksname,
    maxRaum: g.maxRaum || undefined, kanaele: g.kanaele?.map((k) => k.art),
  }));
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: modell(),
      max_tokens: 4000,
      system: ANWEISUNG,
      messages: [{ role: "user", content: `Beschreibung der Wohnung:\n${beschreibung}\n\nGefundene Geräte:\n${JSON.stringify(liste, null, 1)}` }],
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || `KI-Fehler ${r.status}`);
  const text = (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(json);
}

module.exports = { wohnungsmodell, schluessel };
