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

// сохранения идут строго по одному: иначе два быстрых переключения прочитают одно и то же
// и второе затрёт первое
let saving = Promise.resolve();
function saveSetting(name, value) {
  saving = saving.then(() => navigator.locks.request("pinboard-settings", async () => {
    if (!name) return chrome.storage.local.remove("settings");
    const { settings: saved = {} } = await chrome.storage.local.get("settings");
    const next = { ...saved, [name]: value };
    if (value === PBD.DEFAULTS[name]) delete next[name];
    await chrome.storage.local.set({ settings: next });
  })).catch((e) => alert("Не удалось сохранить настройки: " + e.message));
  return saving;
}

for (const el of setFields) {
  el.addEventListener("change", () => {
    // настройка с последствиями (data-warn): сначала спрашиваем, при отказе возвращаем как было
    // data-warn-when — спрашивать только при переходе на это значение
    const now = el.type === "checkbox" ? String(el.checked) : el.value;
    const warn = el.dataset.warn && (!el.dataset.warnWhen || el.dataset.warnWhen === now);
    if (warn && !confirm(el.dataset.warn)) {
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
  await saving;
  const s = await PBD.getSettings();
  const renumber = s.order !== PBD.DEFAULTS.order
    ? "\n\nПорядок номеров тоже вернётся к «От старых к новым»: все уже скачанные доски перенумеруются при следующем скачивании или обновлении."
    : "";
  if (!confirm("Вернуть все настройки к значениям по умолчанию?" + renumber)) return;
  await saveSetting();
});

PBD.getSettings().then(paintSettings);
// настройки могли поменять в другой вкладке загрузок
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.settings) paintSettings(PBD.withDefaults(ch.settings.newValue));
});
