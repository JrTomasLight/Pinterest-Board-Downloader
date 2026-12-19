// Чтобы добавить язык, положите messages.js, flag.svg и guide/ в locales/<код>/.
// Подключите словарь перед i18n.js в content_scripts, importScripts фонового скрипта
// и на обеих HTML-страницах. Меню и поиск прежних имён используют все словари.
self.PBD.i18n ||= (() => {
  const locales = self.PBD_LOCALES;
  const languages = Object.keys(locales);
  // "auto" и неизвестный код — язык браузера: точное совпадение (zh-TW), затем по основе (es-MX → es,
  // pt-BR → pt, zh-CN → любой китайский), иначе английский.
  function browserLanguage() {
    const ui = chrome.i18n.getUILanguage().toLowerCase();
    const base = ui.split("-")[0];
    return languages.find((l) => l.toLowerCase() === ui) || languages.find((l) => l.toLowerCase().split("-")[0] === base) || "en";
  }
  const resolve = (code) => languages.includes(code) ? code : browserLanguage();
  // языки, которые пишутся справа налево
  const RTL = new Set(["ar", "fa", "he", "ur"]);
  const dirOf = (lang) => RTL.has(lang.split("-")[0]) ? "rtl" : "ltr";
  const names = (key) => [...new Set(languages.map((lang) => locales[lang].strings[key]))];
  const formats = new Map();
  function forLanguage(code) {
    const lang = resolve(code);
    if (formats.has(lang)) return formats.get(lang);
    const plural = new Intl.PluralRules(lang);
    const number = new Intl.NumberFormat(lang).format;
    const date = (value, options) => new Intl.DateTimeFormat(lang, options).format(value);
    const template = (key) => locales[lang].strings[key] ?? locales.en.strings[key] ?? key;
    function t(key, params = {}) {
      let value = template(key);
      if (typeof value === "object") value = value[plural.select(params.count)] ?? value.other;
      return value.replace(/\{(\w+)\}/g, (_, name) => {
        const v = params[name];
        if (typeof v === "number") return number(v);
        return v && typeof v === "object" ? text(v) : v ?? "";
      });
    }
    const text = (v) => typeof v === "string" ? v : v?.code ? t(v.code, v.params) : v?.text || t("error");
    const format = { lang, dir: dirOf(lang), t, text, template, number, date, compare: new Intl.Collator(lang).compare };
    formats.set(lang, format);
    return format;
  }

  let current = forLanguage("auto");
  const t = (key, params) => current.t(key, params);
  const text = (v) => current.text(v);
  const listeners = new Set();
  const onChange = (fn) => listeners.add(fn);
  let changed = false;
  function select(code) {
    const next = forLanguage(code);
    if (next === current) return;
    current = next;
    for (const fn of listeners) fn();
  }
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local" || !ch.settings) return;
    changed = true;
    select(ch.settings.newValue?.language);
  });
  const ready = PBD.getSettings().then((s) => { if (!changed) select(s.language); });

  function collect(s, short = false) {
    if (s.text) return s.text;
    const label = s.id ? t("pin.id", s) : s.section != null ? t("collect.section", s)
      : s.sections ? t("collect.sections") : t("board");
    const prefix = short ? "" : label + ": ";
    switch (s.stage) {
      case "board": return t(short ? "collect.boardShort" : "collect.board", s);
      case "section":
      case "pin": return label + "…";
      case "found": return prefix + t("collect.found", s) + (s.more ? "…" : "");
      case "retry": return prefix + t("collect.retry", s);
      case "details": return prefix + t("collect.details", s);
      default: return t("collect.start");
    }
  }

  // Узел хранит описание последнего сообщения, поэтому смена языка не сбрасывает
  // прогресс, введённые ссылки, выделение досок или раскрытые подробности.
  function bind(el, value) {
    delete el.dataset.i18n;
    el.dataset.i18nDynamic = "";
    el.pbdMessage = value;
    el.textContent = Array.isArray(value) ? value.map(text).join(", ") : text(value);
  }
  function translatePage(root = document) {
    if (root === document) {
      document.documentElement.lang = current.lang;
      document.documentElement.dir = current.dir;
    }
    for (const attr of ["", "title", "placeholder", "aria-label"]) {
      const key = attr ? "data-i18n-" + attr : "data-i18n";
      for (const el of root.querySelectorAll("[" + key + "]")) {
        const value = t(el.getAttribute(key));
        if (attr) el.setAttribute(attr, value);
        else el.textContent = value;
      }
    }
    for (const el of root.querySelectorAll("[data-i18n-dynamic]")) bind(el, el.pbdMessage);
  }

  function confirmLanguage(code) {
    const next = forLanguage(code);
    if (current === next) return true;
    const folders = (f) => ["pins", "gallery", "removed", "single"].map((k) => f.t("dir." + k)).join(", ");
    return confirm(next.t("language.confirm", { from: folders(current), to: folders(next) }));
  }

  function initPage() {
    const box = document.getElementById("language");
    const toggle = box.querySelector("button");
    const menu = box.querySelector("div");
    const flag = (code) => "locales/" + code + "/flag.svg";
    function open(show) {
      menu.hidden = !show;
      toggle.setAttribute("aria-expanded", String(show));
    }
    for (const code of languages) {
      const option = document.createElement("button");
      option.type = "button";
      option.lang = "en";
      option.dataset.code = code;
      const img = document.createElement("img");
      img.alt = "";
      img.src = flag(code);
      option.append(img, locales[code].name);
      option.addEventListener("click", async () => {
        open(false);
        toggle.focus();
        if (!confirmLanguage(code)) return;
        try { await PBD.saveSetting("language", code); }
        catch (e) { alert(t("settings.failed", { error: e.message })); }
      });
      menu.append(option);
    }
    function render() {
      translatePage();
      toggle.querySelector("img").src = flag(current.lang);
      for (const option of menu.children) option.setAttribute("aria-pressed", String(option.dataset.code === current.lang));
    }
    toggle.addEventListener("click", () => open(menu.hidden));
    document.addEventListener("click", (e) => { if (!box.contains(e.target)) open(false); });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || menu.hidden) return;
      e.preventDefault();
      open(false);
      toggle.focus();
    });
    onChange(render);
    render();
  }

  return { t, text, collect, bind, translatePage, initPage, onChange, ready, names, forLanguage,
    confirmLanguage, get current() { return current; } };
})();
