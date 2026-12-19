const $ = (id) => document.getElementById(id);

const { t, bind, collect, text } = PBD.i18n;
PBD.i18n.initPage();
let tab = null;
let lastStatus;
PBD.i18n.onChange(() => {
  render(lastStatus);
  showUpdate();
});

// что открыто во вкладке: "pin", "board" или null
function pageKind(url) {
  try {
    if (!PBD.isPinterestHost(new URL(url).hostname)) return null;
  } catch {
    return null; // не ссылка
  }
  const p = PBD.pathParts(url);
  if (!p) return null;
  if (p[0] === "pin" && p[1]) return "pin";
  return PBD.isBoardPath(p) ? "board" : null;
}

let statusTimer;
function render(status) {
  lastStatus = status;
  clearTimeout(statusTimer);
  status = status || {};
  // У этапа details поле done — число, у прежнего статуса завершения — true.
  let busy = !status.error && (status.phase === PBD.PHASE.COLLECT || (!!status.text && !status.done));
  if (busy) {
    const left = (status.at || 0) + PBD.COLLECT_TIMEOUT_MS - Date.now();
    if (left <= 0) {
      status = { error: PBD.message("popup.timeout") };
      busy = false;
    } else statusTimer = setTimeout(() => render(status), left);
  }
  $("collecting").textContent = busy ? collect(status) : status.code || status.text ? text(status) : "";
  $("error").textContent = status.error ? text(status.error) : "";
  $("go").disabled = busy;
  $("paste").disabled = busy;
}

async function load() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const kind = tab && pageKind(tab.url);
  if (kind) {
    $("go").hidden = false;
    bind($("go"), PBD.message(kind === "pin" ? "action.pin" : "popup.board"));
  } else {
    bind($("hint"), PBD.message("popup.hint"));
  }
  const { status } = await chrome.storage.local.get("status");
  // старое сообщение о завершении не показываем
  render(status && (status.done === true || status.error) ? null : status);
  if (!kind) $("url").focus();
}

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.status) render(ch.status.newValue);
});

function start(url) {
  render({ phase: PBD.PHASE.COLLECT, stage: "start", at: Date.now() });
  chrome.runtime.sendMessage({ type: "download", url, tabId: tab && tab.id });
}

$("go").addEventListener("click", () => start(tab.url));
$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  const url = $("url").value.trim();
  if (!url) {
    render({ error: PBD.message("error.emptyLink") });
    return;
  }
  start(url);
  $("url").value = "";
});
$("open").addEventListener("click", () => chrome.runtime.sendMessage({ type: "open" }));
// вкладка загрузок (открытая или новая) переключится на «Настройки»
$("settings").addEventListener("click", async () => {
  await chrome.storage.local.set({ showTab: { tab: "settings", at: Date.now() } });
  chrome.runtime.sendMessage({ type: "open" });
});
PBD.watchTheme();
$("ver").textContent = "v" + currentVersion();
$("repo").href = UPDATE_REPO_URL;

// плашка о новой версии — по нажатию открывается вкладка загрузок с кнопкой «Обновить»
async function showUpdate() {
  const { update: u } = await chrome.storage.local.get("update");
  const on = u && u.version && compareVersions(u.version, currentVersion()) > 0;
  $("upd").hidden = !on;
  if (on) {
    $("upd").textContent = t("popup.update", u);
    const small = document.createElement("small");
    small.textContent = t("popup.updateHint");
    $("upd").append(small);
  }
}
$("upd").addEventListener("click", () => chrome.runtime.sendMessage({ type: "open" }));
showUpdate();

load();
