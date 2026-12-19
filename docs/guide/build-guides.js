// Генератор схем-подсказок «Как пользоваться» на всех языках.
//
//   node docs/guide/build-guides.js          — все языки из docs/guide/texts/
//   node docs/guide/build-guides.js en es    — только указанные
//
// Шаблоны — docs/guide/templates/*.svg, текст в них русский. Перевод — docs/guide/texts/<язык>.json:
//   { "language": "English", "strings": { "<русская строка из шаблона>": "<перевод>", … } }
// Название языка (по-английски) и флаг из extension/locales/<язык>/flag.svg попадают в правый
// верхний угол схемы. Готовые картинки пишутся в extension/locales/<язык>/guide/*.png
// (рисует их установленный Edge или Chrome; свой путь — в переменной окружения BROWSER).
//
// Чтобы добавить язык: скопировать texts/en.json в texts/<код>.json, перевести значения,
// положить флаг в extension/locales/<код>/flag.svg (30×20) и запустить скрипт.
// После смены картинок поднять GUIDE_VERSION в расширении.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const TEMPLATES = path.join(__dirname, "templates");
const TEXTS = path.join(__dirname, "texts");
const LOCALES = path.join(ROOT, "extension", "locales");

const unescape = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const CYRILLIC = /[А-Яа-яЁё]/;

function browser() {
  const list = [
    process.env.BROWSER,
    path.join(process.env["ProgramFiles(x86)"] || "", "Microsoft/Edge/Application/msedge.exe"),
    path.join(process.env.ProgramFiles || "", "Microsoft/Edge/Application/msedge.exe"),
    path.join(process.env.ProgramFiles || "", "Google/Chrome/Application/chrome.exe"),
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ];
  return list.find((p) => p && fs.existsSync(p));
}

// Плашка «флаг + название языка» в правом верхнем углу красной шапки.
function badge(lang, language) {
  const file = path.join(LOCALES, lang, "flag.svg");
  if (!fs.existsSync(file)) {
    console.warn(`  ! нет флага ${path.relative(ROOT, file)} — схема без флага`);
    return "";
  }
  const inner = fs.readFileSync(file, "utf8").match(/<svg[^>]*>([\s\S]*)<\/svg>/)[1];
  const w = 30 + 24 + 10 + Math.round(language.length * 9.2) + 14;
  return `<g id="lang-badge" transform="translate(${1224 - w} 30)"><rect width="${w}" height="36" rx="18" fill="#fff"/>` +
    `<svg x="14" y="8" width="30" height="20" viewBox="0 0 30 20">${inner}</svg>` +
    `<rect x="14" y="8" width="30" height="20" fill="none" stroke="#0003" stroke-width="1"/>` +
    `<text x="54" y="24" font-size="16" font-weight="700" fill="#1f2328" font-family="Segoe UI, system-ui, sans-serif">${escape(language)}</text></g>`;
}

function translate(svg, strings, lang, name) {
  const used = new Set();
  const out = svg.replace(/>([^<>]*)</g, (all, text) => {
    const src = unescape(text);
    if (!CYRILLIC.test(src) || lang === "ru") return all;
    const t = strings[src];
    if (t === undefined) {
      console.warn(`  ! ${name}: нет перевода для «${src}»`);
      return all;
    }
    used.add(src);
    if (t.length > src.length * 1.3 && t.length - src.length > 6) {
      console.warn(`  ? ${name}: перевод заметно длиннее — проверьте, что влезает: «${t}»`);
    }
    return ">" + escape(t) + "<";
  });
  return { out, used };
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Edge на Windows может дописать картинку уже после выхода процесса — ждём файл до 20 секунд.
// Языки, которые пишутся справа налево: надписи получают direction:rtl, а чтобы они начинались
// там же, где в шаблоне, левый край остаётся на месте (text-anchor:end при rtl — это левый край).
const RTL = new Set(["ar", "fa", "he", "ur"]);
const RTL_CHARS = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
function rightToLeft(svg) {
  return svg.replace(/<text\b([^>]*)>([\s\S]*?)<\/text>/g, (all, attrs, body) => {
    if (!RTL_CHARS.test(body.replace(/<[^>]+>/g, ""))) return all;
    if (/text-anchor="middle"|class="(lbl|new|n)"/.test(attrs)) return `<text${attrs} direction="rtl">${body}</text>`;
    const style = /style="([^"]*)"/.exec(attrs);
    const rtl = "direction:rtl;text-anchor:end";
    const next = style ? attrs.replace(style[0], `style="${style[1]};${rtl}"`) : `${attrs} style="${rtl}"`;
    return `<text${next}>${body}</text>`;
  });
}

function render(exe, svgFile, pngFile, width, height) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "guides-"));
  fs.rmSync(pngFile, { force: true });
  spawnSync(exe, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${profile}`,
    `--screenshot=${pngFile}`, `--window-size=${width},${height}`, "file:///" + svgFile.replace(/\\/g, "/")], { stdio: "ignore" });
  let size = -1;
  for (let i = 0; i < 80; i++) {
    const now = fs.existsSync(pngFile) ? fs.statSync(pngFile).size : -1;
    if (now > 0 && now === size) break; // размер перестал меняться — файл дописан
    size = now;
    sleep(250);
  }
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Edge ещё держит профиль */ }
  if (!(size > 0)) throw new Error("не удалось нарисовать " + pngFile);
}

function main() {
  const args = process.argv.slice(2);
  // --svg <папка> — сохранить и готовые SVG (для проверки, что надписи влезают: test-stand/guide-fit.js)
  const svgAt = args.indexOf("--svg");
  const keep = svgAt >= 0 ? path.resolve(args.splice(svgAt, 2)[1]) : null;
  const langs = args.length ? args
    : fs.readdirSync(TEXTS).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
  const exe = browser();
  if (!exe) console.warn("Edge/Chrome не найден — будут только SVG (укажите путь в BROWSER).");
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "guides-svg-"));
  const templates = fs.readdirSync(TEMPLATES).filter((f) => f.endsWith(".svg")).sort();

  for (const lang of langs) {
    const { language, strings = {} } = JSON.parse(fs.readFileSync(path.join(TEXTS, lang + ".json"), "utf8"));
    console.log(`${lang} — ${language}`);
    const outDir = path.join(LOCALES, lang, "guide");
    fs.mkdirSync(outDir, { recursive: true });
    const used = new Set();
    for (const t of templates) {
      const name = t.slice(0, -4);
      let svg = fs.readFileSync(path.join(TEMPLATES, t), "utf8");
      const r = translate(svg, strings, lang, name);
      r.used.forEach((s) => used.add(s));
      svg = r.out.replace(/<\/svg>\s*$/, badge(lang, language) + "\n</svg>\n");
      if (RTL.has(lang.split("-")[0])) svg = rightToLeft(svg);
      if (lang !== "en" && lang !== "ru") svg = svg.replace(/lang="ru"/, `lang="${lang}"`);
      const svgFile = path.join(work, `${lang}-${t}`);
      fs.writeFileSync(svgFile, svg);
      if (keep) { fs.mkdirSync(path.join(keep, lang), { recursive: true }); fs.writeFileSync(path.join(keep, lang, t), svg); }
      const [, w, h] = svg.match(/width="(\d+)" height="(\d+)"/);
      if (exe) {
        render(exe, svgFile, path.join(outDir, name + ".png"), w, h);
        console.log(`  ${path.relative(ROOT, path.join(outDir, name + ".png"))}`);
      } else {
        fs.copyFileSync(svgFile, path.join(outDir, t));
      }
    }
    for (const s of Object.keys(strings)) if (!used.has(s)) console.warn(`  - лишняя строка (нет в шаблонах): «${s}»`);
  }
  fs.rmSync(work, { recursive: true, force: true });
}

main();
