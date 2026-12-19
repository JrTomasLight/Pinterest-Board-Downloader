// Вкладка «Настройки» страницы загрузок. Каждое поле с data-set="<имя>" — одна настройка из PBD.DEFAULTS.
// В chrome.storage.local ("settings") хранятся только значения, отличные от значений по умолчанию:
// так новые значения по умолчанию в следующих версиях дойдут и до тех, кто настройки не трогал.

const setFields = [...document.querySelectorAll("[data-set]")];

function paintSettings(s) {
  for (const el of setFields) {
    const v = s[el.dataset.set];
    if (el.type === "checkbox") el.checked = !!v;
    else el.value = String(v);
    el.dataset.prev = el.type === "checkbox" ? String(el.checked) : el.value;
  }
}

const saveSetting = (...args) => PBD.saveSetting(...args).catch((e) => alert(t("settings.failed", { error: e.message })));

for (const el of setFields) {
  el.addEventListener("change", () => {
    // настройка с последствиями (data-warn): сначала спрашиваем, при отказе возвращаем как было
    // data-warn-when — спрашивать только при переходе на это значение
    const now = el.type === "checkbox" ? String(el.checked) : el.value;
    const warn = el.dataset.warn && (!el.dataset.warnWhen || el.dataset.warnWhen === now);
    if (warn && !confirm(t(el.dataset.warn))) {
      if (el.type === "checkbox") el.checked = el.dataset.prev === "true";
      else el.value = el.dataset.prev;
      return;
    }
    el.dataset.prev = el.type === "checkbox" ? String(el.checked) : el.value;
    const name = el.dataset.set;
    const def = PBD.DEFAULTS[name];
    const value = el.type === "checkbox" ? el.checked : typeof def === "number" ? Number(el.value) : el.value;
    saveSetting(name, value);
  });
}

$("setReset").addEventListener("click", async () => {
  await navigator.locks.request("pinboard-settings", () => {});
  const s = await PBD.getSettings();
  const renumber = s.order !== PBD.DEFAULTS.order
    ? "\n\n" + t("settings.renumber") : "";
  if (!confirm(t("settings.confirmReset") + renumber)) return;
  if (!I18N.confirmLanguage("auto")) return;
  await saveSetting();
});

PBD.getSettings().then(paintSettings);
// настройки могли поменять в другой вкладке загрузок
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.settings) paintSettings(PBD.withDefaults(ch.settings.newValue));
});
