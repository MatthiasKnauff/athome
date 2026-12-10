// Zigbee-Stick (ConBee III): vorerst nur prüfen, ob er im Container sichtbar ist.
// Solange openHAB den Stick benutzt, wird er hier nicht geöffnet. Das Ansprechen kommt mit zigbee-herdsman (Adapter „deconz“).
const fs = require("fs");

function suchen() {
  const sticks = [];
  try {
    for (const n of fs.readdirSync("/dev/serial/by-id")) {
      if (/conbee|dresden|deconz|zigbee|sonoff|skyconnect|ember/i.test(n)) {
        sticks.push({ pfad: `/dev/serial/by-id/${n}`, name: n, conbee3: /conbee_iii/i.test(n) });
      }
    }
  } catch {}
  if (!sticks.length && process.env.ZIGBEE_GERAET && fs.existsSync(process.env.ZIGBEE_GERAET)) {
    sticks.push({ pfad: process.env.ZIGBEE_GERAET, name: process.env.ZIGBEE_GERAET });
  }
  return sticks;
}

module.exports = { suchen };
