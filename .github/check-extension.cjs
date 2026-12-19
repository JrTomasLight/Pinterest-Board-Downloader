// Проверяем ссылки на файлы до упаковки. В расширении пути задаются строковыми литералами.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "../extension");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

function check(from, ref, base = "") {
  const file = path.resolve(root, base, ref);
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(from + " ссылается на отсутствующий файл " + ref);
  }
}

const manifest = "manifest.json";
const m = JSON.parse(read(manifest));
check(manifest, m.background.service_worker);
check(manifest, m.action.default_popup);
for (const icons of [m.icons, m.action.default_icon]) {
  for (const ref of typeof icons === "string" ? [icons] : Object.values(icons)) check(manifest, ref);
}
for (const script of m.content_scripts) {
  for (const ref of [...script.js, ...(script.css || [])]) check(manifest, ref);
}

// Загружаем словари так же, как расширение. Проверяем также комплект файлов
// каждого языка и подстановки, чтобы перевод не терял числа и имена.
const self = {};
const locales = fs.readdirSync(path.join(root, "locales"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
for (const lang of locales) {
  const file = `locales/${lang}/messages.js`;
  vm.runInNewContext(read(file), { self }, { filename: file });
  assert.ok(self.PBD_LOCALES?.[lang]?.strings, `Не зарегистрирован словарь ${lang}`);
  for (const asset of ["flag.svg", "guide/1-folder.png", "guide/2-settings.png", "guide/3-update.png"]) {
    check(file, asset, path.dirname(file));
  }
  for (const page of ["downloader.html", "popup.html", m.background.service_worker]) {
    assert.ok(read(page).includes(`"${file}"`), `${page}: не подключён ${file}`);
  }
  assert.ok(m.content_scripts.some((s) => s.js.includes(file)), `Не подключён ${file} в content_scripts`);
}
const dictionaries = self.PBD_LOCALES;
assert.ok(dictionaries.ru && dictionaries.en, "Нужны словари ru и en");
const base = dictionaries.ru.strings;
const keys = Object.keys(base).sort();
const params = (s) => [...new Set(s.match(/\{\w+\}/g))].sort();
for (const lang of locales) {
  const strings = dictionaries[lang].strings;
  assert.deepEqual(Object.keys(strings).sort(), keys, `Ключи ${lang} и ru различаются`);
  for (const key of keys) {
    const value = strings[key];
    assert.equal(typeof value, typeof base[key], `${lang}: ${key}`);
    const forms = typeof value === "string" ? [value] : Object.values(value);
    if (typeof value !== "string") assert.ok(value.other, `${lang}: нужна форма other для ${key}`);
    for (const form of forms) {
      assert.deepEqual(params(form), params(base[key].other ?? base[key]), `${lang}: подстановки ${key}`);
    }
  }
}

for (const file of fs.readdirSync(root, { recursive: true })) {
  if (file.endsWith(".html")) {
    for (const [, key] of read(file).matchAll(/\bdata-(?:warn|i18n(?:-title|-placeholder|-aria-label)?)="([^"]+)"/g)) {
      assert.ok(Object.hasOwn(base, key), `${file}: неизвестный ключ ${key}`);
    }
    for (const [, src] of read(file).matchAll(/<script\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) {
      check(file, src, path.dirname(file));
    }
  }
  if (!file.endsWith(".js")) continue;
  const code = read(file);
  for (const [, ref] of code.matchAll(/\bruntime\.getURL\s*\(\s*["']([^"']+)["']/g)) check(file, ref);
  for (const [, args] of code.matchAll(/\bimportScripts\s*\(([^)]*)\)/g)) {
    for (const [, ref] of args.matchAll(/["']([^"']+)["']/g)) check(file, ref, path.dirname(file));
  }
  for (const [, args] of code.matchAll(/\bexecuteScript\s*\(\s*\{[\s\S]*?\bfiles\s*:\s*\[([^\]]*)\]/g)) {
    for (const [, ref] of args.matchAll(/["']([^"']+)["']/g)) check(file, ref);
  }
}
