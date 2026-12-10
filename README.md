# athome

Eigene Hausautomation – eine Oberfläche für alles. Sucht Geräte im Heimnetz, legt mit KI aus deiner Beschreibung
die Wohnung an und sagt dir, was du an den Geräten tun musst.

**Stand v0.1.0**
- Shelly (Gen1 und Gen2+): Suche per mDNS und Netz-Abfrage, Schalten, Licht, Rollo, Leistung, H&T-Fühler
- MAX! Cube: Suche per Rundruf; Räume und Thermostate auf Knopfdruck lesen (trennt sofort wieder – openHAB läuft parallel)
- ConBee III: Erkennung, ob der Stick im Container sichtbar ist (Übernahme von openHAB später)
- Einrichten: Wohnung beschreiben (Mikrofon im Browser), KI (Claude) legt Räume an und ordnet Geräte zu
- „Was du tun musst“: konkrete Handgriffe aus dem Suchstand
- Anmeldung (Admin bei der Ersteinrichtung), Notfallzugang über die Deploy-Automatik

**Betrieb**: Host-Netzwerk (`deploy/compose.template.yml`), die App lauscht direkt auf `HOST_PORT`.
Daten in `/data/athome.json` (Named Volume). KI-Schlüssel in den Einstellungen oder als `ANTHROPIC_API_KEY`.
Test: Docker 1 · Produktiv: Docker 3.
