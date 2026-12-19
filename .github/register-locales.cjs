// Подключает словари всех языков из extension/locales/<код>/messages.js в manifest.json (content_scripts),
// importScripts фонового скрипта и обе HTML-страницы. Запускать после добавления или удаления языка:
//   node .github/register-locales.cjs
// Порядок в списке языков — ORDER, остальные коды — по алфавиту в конце.
const fs = require("node:fs");
const path = require("node:path");

const EXT = path.resolve(__dirname, "../extension");
const ORDER = ["ru", "en", "es", "pt", "de", "fr", "uk", "be", "ja", "it", "tr", "pl", "zh-TW", "ko", "id", "ar"];

const codes = fs.readdirSync(path.join(EXT, "locales"))
  .filter((c) => fs.existsSync(path.join(EXT, "locales", c, "messages.js")))
  .sort((a, b) => (ORDER.indexOf(a) + 1 || 999) - (ORDER.indexOf(b) + 1 || 999) || a.localeCompare(b));
const files = codes.map((c) => `locales/${c}/messages.js`);
const isLocale = (f) => /^locales\/[^/]+\/messages\.js$/.test(f);

// manifest.json: словари между common.js и i18n.js
const manifestFile = path.join(EXT, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
for (const cs of manifest.content_scripts) {
  if (!cs.js.includes("i18n.js")) continue;
  const rest = cs.js.filter((f) => !isLocale(f));
  rest.splice(rest.indexOf("i18n.js"), 0, ...files);
  cs.js = rest;
}
fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");

// background.js: importScripts("common.js", <словари>, "i18n.js", …)
const bgFile = path.join(EXT, "background.js");
let bg = fs.readFileSync(bgFile, "utf8");
bg = bg.replace(/importScripts\(([^)]*)\)/, (all, args) => {
  const list = [...args.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((f) => !isLocale(f));
  list.splice(list.indexOf("i18n.js"), 0, ...files);
  return "importScripts(" + list.map((f) => JSON.stringify(f)).join(", ") + ")";
});
fs.writeFileSync(bgFile, bg);

// страницы: <script src="locales/…"> перед i18n.js
for (const page of ["downloader.html", "popup.html"]) {
  const file = path.join(EXT, page);
  let html = fs.readFileSync(file, "utf8").replace(/^[ \t]*<script src="locales\/[^"]+\/messages\.js"><\/script>\r?\n/gm, "");
  html = html.replace(/^([ \t]*)<script src="i18n\.js"><\/script>/m, (line, indent) =>
    files.map((f) => `${indent}<script src="${f}"></script>\n`).join("") + line);
  fs.writeFileSync(file, html);
}
console.log("Языки:", codes.join(", "));
