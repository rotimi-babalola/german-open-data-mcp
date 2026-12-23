import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import siteConfig from "../site.config.json" with { type: "json" };

const scriptDir = dirname(fileURLToPath(import.meta.url));
const publicDir = resolve(scriptDir, "../public");
const mcpEndpointUrl = `${siteConfig.origin}/mcp`;

function escapeXml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildOgCardSvg({
  badge,
  headlineLine1,
  headlineLine2,
  subtitle,
  endpointLabel,
  cardTitle,
  cardTag,
  packs,
  footerNote,
}) {
  const packRows = packs
    .map((pack, index) => {
      const y = 214 + index * 66;
      const divider =
        index < packs.length - 1
          ? `<line x1="758" y1="${y + 24}" x2="1116" y2="${y + 24}" stroke="#d9d6cf" stroke-width="1"/>`
          : "";
      return `
        <text x="758" y="${y}" font-family="Menlo, Monaco, Consolas, monospace" font-size="17" font-weight="600" fill="#17171c">${escapeXml(pack.name)}</text>
        <text x="866" y="${y}" font-family="Helvetica Neue, Arial, sans-serif" font-size="16.5" fill="#4a4a50">${escapeXml(pack.summary)}</text>
        ${divider}
      `;
    })
    .join("\n");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#003c33"/>
  <rect x="24" y="24" width="1152" height="582" rx="26" fill="none" stroke="#1e5b50" stroke-width="1.5"/>

  <!-- Brand & badge -->
  <rect x="64" y="64" width="38" height="38" rx="9" fill="#072a24" stroke="#1e5b50" stroke-width="1.5"/>
  <text x="71" y="90" font-family="Helvetica Neue, Arial, sans-serif" font-size="16" font-weight="700" fill="#ffffff">DE</text>
  <circle cx="96" cy="72" r="4" fill="#ff7759"/>
  <text x="116" y="91" font-family="Helvetica Neue, Arial, sans-serif" font-size="24" font-weight="600" letter-spacing="-0.4" fill="#ffffff">opende-mcp</text>

  <rect x="292" y="67" width="142" height="32" rx="16" fill="#072a24" stroke="#1e5b50" stroke-width="1"/>
  <text x="363" y="88" text-anchor="middle" font-family="Menlo, Monaco, Consolas, monospace" font-size="14" fill="#ffad9b">${escapeXml(badge)}</text>

  <!-- Main editorial headline -->
  <text x="64" y="218" font-family="Helvetica Neue, Arial, sans-serif" font-size="52" font-weight="500" letter-spacing="-1.5" fill="#ffffff">${escapeXml(headlineLine1)}</text>
  <text x="64" y="280" font-family="Helvetica Neue, Arial, sans-serif" font-size="52" font-weight="500" letter-spacing="-1.5" fill="#ffffff">${escapeXml(headlineLine2)}</text>

  <!-- Subtitle -->
  <text x="64" y="344" font-family="Helvetica Neue, Arial, sans-serif" font-size="22" fill="#d0ddd8">${escapeXml(subtitle)}</text>

  <!-- Recessed MCP endpoint box -->
  <rect x="64" y="400" width="608" height="106" rx="16" fill="#072a24" stroke="#1e5b50" stroke-width="1.5"/>
  <text x="92" y="438" font-family="Helvetica Neue, Arial, sans-serif" font-size="16" fill="#d0ddd8">${escapeXml(endpointLabel)}</text>
  <text x="92" y="479" font-family="Menlo, Monaco, Consolas, monospace" font-size="28" font-weight="600" fill="#ffffff">${escapeXml(mcpEndpointUrl)}</text>

  <!-- Bottom note -->
  <circle cx="72" cy="554" r="5" fill="#ff7759"/>
  <text x="88" y="560" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" fill="#d0ddd8">${escapeXml(footerNote)}</text>

  <!-- Right-hand Warm Mineral Oat card -->
  <rect x="726" y="64" width="420" height="502" rx="22" fill="#f0eee9"/>
  <text x="758" y="114" font-family="Helvetica Neue, Arial, sans-serif" font-size="22" font-weight="600" letter-spacing="-0.3" fill="#17171c">${escapeXml(cardTitle)}</text>
  <text x="758" y="144" font-family="Helvetica Neue, Arial, sans-serif" font-size="16" font-weight="600" fill="#a8341c">${escapeXml(cardTag)}</text>
  <line x1="758" y1="168" x2="1116" y2="168" stroke="#d9d6cf" stroke-width="1.5"/>
  ${packRows}
</svg>`;
}

function buildIcoFromPngs(pngBuffers) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;
  for (const { size, buffer } of pngBuffers) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size === 256 ? 0 : size, 0);
    entry.writeUInt8(size === 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(buffer.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += buffer.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngBuffers.map((item) => item.buffer)]);
}

async function main() {
  const enSvg = buildOgCardSvg({
    badge: "Streamable HTTP",
    headlineLine1: "Open German data",
    headlineLine2: "for MCP clients.",
    subtitle: "Zero-install remote MCP server for German & EU public APIs.",
    endpointLabel: "Live MCP endpoint",
    cardTitle: "Default data packs",
    cardTag: "16 zero-key tools · No API key",
    footerNote: "Stateless Cloudflare Workers · Free & open source",
    packs: [
      { name: "geo", summary: "OpenPLZ, Photon, holidays" },
      { name: "weather", summary: "DWD, NINA, rivers, UBA air" },
      { name: "mobility", summary: "Autobahn traffic, SMARD grid" },
      { name: "business", summary: "ECB FX rates, EU VIES VAT" },
      { name: "civic", summary: "Tagesschau, Bundestag votes" },
    ],
  });

  const deSvg = buildOgCardSvg({
    badge: "Streamable HTTP",
    headlineLine1: "Offene deutsche Daten",
    headlineLine2: "für MCP-Clients.",
    subtitle: "Installationsfreier Remote-MCP-Server für DE- & EU-APIs.",
    endpointLabel: "Live-MCP-Endpunkt",
    cardTitle: "Standard-Datenpakete",
    cardTag: "16 Tools ohne API-Key · 5 Pakete",
    footerNote: "Stateless Cloudflare Workers · Frei & Open Source",
    packs: [
      { name: "geo", summary: "OpenPLZ, Photon, Feiertage" },
      { name: "weather", summary: "DWD, NINA, Pegel, Luftqualität" },
      { name: "mobility", summary: "Autobahn-Daten, SMARD-Netz" },
      { name: "business", summary: "EZB-Kurse, EU-VIES USt-IdNr." },
      { name: "civic", summary: "Tagesschau, Bundestag-Voten" },
    ],
  });

  await sharp(Buffer.from(enSvg))
    .resize(1200, 630)
    .png({ compressionLevel: 9 })
    .toFile(resolve(publicDir, "og-en.png"));

  await sharp(Buffer.from(deSvg))
    .resize(1200, 630)
    .png({ compressionLevel: 9 })
    .toFile(resolve(publicDir, "og-de.png"));

  const faviconSvg = readFileSync(resolve(publicDir, "favicon.svg"));

  await sharp(faviconSvg)
    .resize(180, 180)
    .png({ compressionLevel: 9 })
    .toFile(resolve(publicDir, "apple-touch-icon.png"));

  const png16 = await sharp(faviconSvg).resize(16, 16).png().toBuffer();
  const png32 = await sharp(faviconSvg).resize(32, 32).png().toBuffer();
  const icoBuffer = buildIcoFromPngs([
    { size: 16, buffer: png16 },
    { size: 32, buffer: png32 },
  ]);
  writeFileSync(resolve(publicDir, "favicon.ico"), icoBuffer);

  console.log("Generated og-en.png, og-de.png, apple-touch-icon.png, favicon.ico");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
