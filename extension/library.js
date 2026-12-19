// Вкладка загрузок, вторая часть: поле ссылок «Скачать следующие пины и доски»
// и список «Мои доски» — скачанные доски в выбранной папке с кнопками «Обновить».
// Использует общие функции страницы загрузок и файловые операции из files.js.

const { isActive, boardKey: boardKeyOf, safeName: folderNameOf } = PBD;
const openedAt = Date.now();

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// ------------------------------------------------------------ работа с Pinterest — по одной
// Списки досок профилей идут через одну вкладку Pinterest: не запускаем их одновременно.
let chain = Promise.resolve();
function serial(fn) {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}

// Ставит доски и пины в очередь сразу все — строками, которые можно двигать и убирать.
// Пины у каждой собираются, когда до неё доходит черёд.
async function queueLinks(items) {
  try {
    const r = await chrome.runtime.sendMessage({ type: "queueLinks", items });
    if (r && Number.isInteger(r.added) && r.added + r.skipped === items.length) return r;
  } catch { /* фоновый скрипт мог перезапуститься */ }
  return { error: msg("library.queueError") };
}

const listBoards = (user) => serial(() => chrome.runtime.sendMessage({ type: "listBoards", user }));

// Что показывать о доске по её состоянию (как на кнопке «Скачать доску»)
function jobLabel(s) {
  if (!s) return null;
  switch (s.phase) {
    case PHASE.COLLECT: return { text: I18N.collect(s) };
    case PHASE.QUEUED: return { text: t("queued") };
    case PHASE.FOLDER: return { text: t("library.wait") };
    case PHASE.SYNC: return { text: s.code || s.text ? messageText(s) : t("sync") };
    case PHASE.DOWNLOAD: return { text: t("library.progress", s) + (s.failed ? ", " + t("failedCount", s) : "") };
    case PHASE.DONE:
      if (s.failed) return { text: t(s.partial ? "library.incomplete" : "library.failed", s), tone: "warn" };
      if (s.partial) return { text: t("library.partial", s), tone: "warn" };
      return { text: s.fresh ? t("library.new", s) : t("none"), tone: "ok" };
    case PHASE.CANCELLED: return { text: t("cancelled"), tone: "warn" };
    case PHASE.REMOVED: return { text: t("removed"), tone: "warn" };
    case PHASE.FAILED:
    case PHASE.ERROR: return { text: messageText(s), tone: "warn" };
  }
  return null;
}

// ------------------------------------------------------------ вкладки «Загрузки» / «Мои доски» / «Настройки»
const TABS = ["loads", "library", "settings"];
function showTab(name) {
  if (!TABS.includes(name)) name = "loads";
  for (const b of document.querySelectorAll(".tabs button")) b.classList.toggle("on", b.dataset.tab === name);
  for (const t of TABS) $("tab-" + t).hidden = name !== t;
  try { localStorage.setItem("tab", name); } catch { /* без запоминания */ }
  if (name === "library") openLibrary();
}
for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => showTab(b.dataset.tab));

// «Настройки» в окне расширения: открывает эту вкладку на нужном разделе (и уже открытую тоже)
const takeTabRequest = (v) => v && Date.now() - (v.at || 0) < 10000 && TABS.includes(v.tab) && showTab(v.tab);
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.showTab) takeTabRequest(ch.showTab.newValue);
});

// ------------------------------------------------------------ поле ссылок
const linksBox = $("links");

function addLinkRow(value = "") {
  const row = el("div", "lrow");
  row.innerHTML = `<div class="lline"><input type="text" spellcheck="false" autocomplete="off"
    data-i18n-placeholder="links.placeholder"><span class="lkind" hidden></span>
    <button class="lx" type="button" data-i18n-title="remove" data-i18n-aria-label="remove">×</button></div>
    <p class="lmsg" hidden></p><div class="lpick" hidden></div>`;
  I18N.translatePage(row);
  row.info = null;
  row.seq = 0;
  const input = row.querySelector("input");
  input.value = value;
  let timer = null;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    inspectRow(row, true);
    timer = setTimeout(() => inspectRow(row), 500);
    row.classList.toggle("filled", !!input.value.trim());
    ensureEmptyRow();
  });
  // несколько ссылок за раз (через пробел или с новой строки) — каждая в свою строку
  input.addEventListener("paste", (e) => {
    const many = (e.clipboardData.getData("text") || "").split(/\s+/).filter(Boolean);
    if (many.length < 2) return;
    e.preventDefault();
    clearTimeout(timer);
    input.value = many[0];
    row.classList.add("filled");
    inspectRow(row);
    let after = row;
    for (const v of many.slice(1)) {
      const r = addLinkRow(v);
      after.after(r);
      after = r;
      inspectRow(r);
    }
    ensureEmptyRow();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      clearTimeout(timer);
      inspectRow(row);
    }
  });
  row.querySelector(".lx").addEventListener("click", () => {
    row.remove();
    ensureEmptyRow();
    updateSend();
  });
  row.classList.toggle("filled", !!value);
  linksBox.append(row);
  return row;
}

// внизу всегда есть пустая строка для следующей ссылки
function ensureEmptyRow() {
  const rows = [...linksBox.children];
  const last = rows[rows.length - 1];
  if (!last || last.querySelector("input").value.trim()) addLinkRow();
}

async function inspectRow(row, resetOnly = false) {
  const v = row.querySelector("input").value.trim();
  const seq = ++row.seq;
  const kind = row.querySelector(".lkind");
  const note = row.querySelector(".lmsg");
  const pick = row.querySelector(".lpick");
  row.info = null;
  kind.hidden = !v;
  bind(kind, "…");
  kind.className = "lkind";
  note.hidden = true;
  pick.hidden = true;
  pick.textContent = "";
  updateSend();
  if (!v || resetOnly) return;
  const info = await chrome.runtime.sendMessage({ type: "inspect", url: v }).catch((e) => ({ error: String(e.message || e) }));
  if (seq !== row.seq) return; // ссылку успели поменять
  if (info.error) {
    bind(kind, msg("links.invalid"));
    kind.className = "lkind bad";
    bind(note, info.error);
    note.hidden = false;
    return;
  }
  row.info = info;
  bind(kind, msg(info.kind));
  updateSend();
  if (info.kind === "profile") loadProfile(row, info.user, seq);
}

async function loadProfile(row, user, seq) {
  const note = row.querySelector(".lmsg");
  const pick = row.querySelector(".lpick");
  bind(note, msg("links.search", { user }));
  note.hidden = false;
  const r = await listBoards(user).catch((e) => ({ error: String(e.message || e) }));
  if (seq !== row.seq) return;
  if (!r || r.error || !r.boards) {
    bind(note, msg("links.failed", { reason: r?.error || msg("links.noReply") }));
    return;
  }
  if (!r.boards.length) {
    bind(note, msg("links.empty"));
    return;
  }
  note.hidden = true;
  pick.hidden = false;
  const head = el("label", "lall");
  const all = document.createElement("input");
  all.type = "checkbox";
  all.checked = true;
  const caption = el("span");
  bind(caption, msg("links.all", { count: r.boards.length }));
  head.append(all, caption);
  const list = el("div", "lopts");
  const boxes = r.boards.map((b) => {
    const opt = el("label", "lopt");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    cb.dataset.url = b.url;
    cb.dataset.title = b.name;
    cb.addEventListener("change", () => {
      row.seq++;
      all.checked = boxes.every((x) => x.checked);
      all.indeterminate = !all.checked && boxes.some((x) => x.checked);
      updateSend();
    });
    const name = el("span", "lname", b.name);
    const meta = el("small");
    bind(meta, msg("links.pinInfo", { pins: msg("count.pin", { count: b.pins }), secret: b.secret ? msg("links.secret") : "" }));
    opt.append(cb, name, meta);
    list.append(opt);
    return cb;
  });
  all.addEventListener("change", () => {
    row.seq++;
    boxes.forEach((x) => { x.checked = all.checked; });
    all.indeterminate = false;
    updateSend();
  });
  pick.append(head, list);
  updateSend();
}

// что уйдёт в очередь по кнопке «Скачать»
function collectLinks() {
  const out = new Map(); // адрес -> ключ задачи
  for (const row of linksBox.children) {
    const info = row.info;
    if (!info) continue;
    if (info.kind === "board") {
      out.set(info.url, { job: info.job, title: decodeURIComponent(new URL(info.url).pathname).replace(/^\/|\/$/g, "") });
    } else if (info.kind === "pin") {
      out.set(row.querySelector("input").value.trim(), { job: null, title: msg("pin.id", { id: info.id }) });
    } else if (info.kind === "profile") {
      for (const cb of row.querySelectorAll(".lopt input:checked")) {
        out.set(cb.dataset.url, { job: boardKeyOf(cb.dataset.url), title: cb.dataset.title });
      }
    }
  }
  return [...out].map(([url, v]) => ({ url, ...v }));
}

let sending = false;
function updateSend() {
  const n = collectLinks().length;
  $("sendLinks").disabled = sending || !n;
  $("sendLinks").textContent = n > 1 ? t("links.send", { count: n }) : t("download");
}

$("sendLinks").addEventListener("click", async () => {
  const items = collectLinks().map((it, i) => ({ ...it, job: it.job || `link:${Date.now()}-${i}` }));
  if (!items.length || sending) return;
  const rows = [...linksBox.children].filter((row) => row.info &&
    (row.info.kind !== "profile" || row.querySelector(".lopt input:checked"))).map((row) => [row, row.seq]);
  sending = true;
  updateSend();
  const r = await queueLinks(items);
  sending = false;
  if (!r.error) {
    for (const [row, seq] of rows) if (row.seq === seq) row.remove();
    ensureEmptyRow();
  }
  updateSend();
  if (r.error) {
    bind($("linksNote"), r.error);
    return;
  }
  bind($("linksNote"), r.added ? msg("links.result", {
    added: msg("links.added", r), skipped: r.skipped ? msg("links.skipped", r) : "",
  }) : msg("links.queued"));
});

addLinkRow();
updateSend();

// ------------------------------------------------------------ «Мои доски»
let library = null;     // [{ dir, title, user, url, files, updatedAt, key }]
let libLoading = null;
let libGeneration = 0;
let resolveTried = false;

function fmtDate(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const opts = { day: "numeric", month: "long" };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  return I18N.current.date(d, opts);
}

// Доски — это подпапки выбранной папки, в которых есть _галерея/pins.json.
async function scanLibrary(dir) {
  const out = [];
  for await (const [name, h] of dir.entries()) {
    if (h.kind !== "directory" || I18N.names("dir.single").includes(name) || name.startsWith("_")) continue;
    let gallery, info;
    const candidates = await serviceDirs(h, "dir.gallery").catch(() => []);
    for (const candidate of candidates) {
      info = await readJson(candidate, BOARD_INFO);
      if (info) { gallery = candidate; break; }
      if (!gallery && await fileIfPresent(candidate, "pins.json")) gallery = candidate;
    }
    if (!gallery) continue;
    if (info && info.sections && info.sections.length) {
      for (const s of info.sections) out.push({ ...s, dir: name, gallery, key: boardKeyOf(s.url) });
      continue;
    }
    let files = info && info.files, updatedAt = info && info.updatedAt;
    if (!info) {
      try {
        const f = await (await gallery.getFileHandle("pins.json")).getFile();
        updatedAt = f.lastModified;
        const pins = JSON.parse(await f.text());
        files = pins.reduce((n, p) => n + ((p.files && p.files.length) || 0), 0);
      } catch { continue; } // это не папка доски
    }
    const m = name.match(/^(.+?) - (.+)$/);
    out.push({
      dir: name,
      gallery,
      title: (info && info.title) || (m ? m[2] : name),
      user: (info && info.user) || (m ? m[1] : ""),
      url: info && info.url,
      section: info && info.section,
      files: files || 0, failed: info && info.failed,
      updatedAt,
      key: info && info.url ? boardKeyOf(info.url) : null,
    });
  }
  out.sort((a, b) => I18N.current.compare(a.title, b.title));
  return out;
}

async function loadLibrary() {
  if (libLoading) return libLoading;
  const dir = root, generation = libGeneration;
  const current = () => generation === libGeneration && dir === root;
  libLoading = (async () => {
    try {
      if (!dir || !(await hasPermission(dir, false))) {
        if (!current()) return;
        library = null;
        return renderLibrary(msg("library.access"));
      }
      if (!current()) return;
      const boards = await scanLibrary(dir);
      if (!current()) return;
      library = boards;
    } catch (e) {
      if (!current()) return;
      library = null;
      return renderLibrary(msg("library.readError", { error: errorState(e) }));
    }
    await renderLibrary();
  })().finally(() => {
    if (generation === libGeneration) libLoading = null;
  });
  return libLoading;
}

// Старое сканирование не должно заменить новый список или сбросить его libLoading.
function invalidateScan() {
  libGeneration++;
  libLoading = null;
  resolveTried = false;
}

function libraryReset() {
  invalidateScan();
  library = null;
  renderLibrary(msg("library.reading"));
  if (!$("tab-library").hidden) openLibrary();
  else loadLibrary();
}

// Один раз после серии досок, даже если при открытии страницы ещё шло чтение.
async function libraryChanged() {
  invalidateScan();
  await loadLibrary();
  if (!$("tab-library").hidden) resolveMissing();
}

async function openLibrary() {
  if (!library) {
    if (!(await ensureRoot())) {
      renderLibrary(msg("library.access"));
      return;
    }
    renderLibrary(msg("library.reading"));
    await loadLibrary();
  }
  resolveMissing();
}

const rowsByKey = new Map(); // ключ доски -> функция, обновляющая её строку

let libraryRender = 0;
async function renderLibrary(message) {
  const render = ++libraryRender;
  const list = $("libList");
  list.textContent = "";
  rowsByKey.clear();
  const count = library ? library.length : 0;
  $("libCount").textContent = library ? I18N.current.number(count) : "";
  $("libSub").textContent = library
    ? (count ? t("library.summary", { boards: t("count.board", { count }), name: root.name })
      : t("library.empty", { name: root.name }))
    : "";
  $("updateAll").disabled = !library || !library.some((b) => b.url);
  if (message) {
    const p = el("p", "lib-empty");
    bind(p, message);
    list.append(p);
    return;
  }
  if (!library || !count) return;
  const boards = library;
  const keys = boards.filter((b) => b.key).map((b) => PBD.jobKey(b.key));
  const states = keys.length ? await chrome.storage.local.get(keys) : {};
  if (boards !== library || render !== libraryRender) return;
  for (const b of boards) list.append(libraryRow(b, b.key && states[PBD.jobKey(b.key)]));
}

function libraryRow(b, state) {
  const row = el("div", "lib-row");
  const main = el("div", "lib-main");
  main.append(el("b", null, b.title + (b.section ? " / " + b.section : "")));
  const meta = [b.user, t("count.file", { count: b.files })];
  if (b.failed) meta.push(t("library.missing", b));
  if (b.updatedAt) meta.push(t("updated", { date: fmtDate(b.updatedAt) }));
  main.append(el("small", null, meta.filter(Boolean).join(" · ")));
  const st = el("small", "lib-st");
  main.append(st);
  row.append(main);

  if (b.url) {
    const a = el("a", "lib-open", "Pinterest");
    a.href = b.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.title = t("library.open");
    row.append(a);
  }
  const btn = el("button", null, t(b.url ? "update" : "library.link"));
  btn.type = "button";
  row.append(btn);

  const paint = (s) => {
    const fresh = s && (isActive(s) || (!PBD.ACTIVE.has(s.phase) && (s.at || 0) >= openedAt));
    const label = fresh ? jobLabel(s) : null;
    if (!b.url) {
      st.textContent = b.resolving ? t("library.search")
        : b.unresolved ? t("library.unresolved") : "";
      st.className = "lib-st" + (b.unresolved ? " warn" : "");
      btn.disabled = !!b.resolving;
      return;
    }
    st.textContent = label ? label.text : "";
    st.className = "lib-st" + (label && label.tone ? " " + label.tone : "");
    btn.disabled = isActive(s);
  };
  paint(state);
  if (b.key) rowsByKey.set(b.key, paint);

  btn.addEventListener("click", async () => {
    if (!b.url) return askLink(b);
    btn.disabled = true;
    const r = await queueLinks([{ url: b.url, job: b.key, title: b.title }]);
    if (r.error) {
      btn.disabled = false;
      bind($("libNote"), r.error);
    }
  });
  return row;
}

// Доски, скачанные до версии со списком, — без board.json: ищем их в профиле автора по названию папки.
async function resolveMissing() {
  if (resolveTried || !library) return;
  const generation = libGeneration;
  const missing = library.filter((b) => !b.url && b.user);
  if (!missing.length) return;
  resolveTried = true;
  missing.forEach((b) => { b.resolving = true; });
  await renderLibrary();
  const byUser = new Map();
  for (const b of missing) {
    const u = b.user.toLowerCase();
    if (!byUser.has(u)) byUser.set(u, []);
    byUser.get(u).push(b);
  }
  for (const [user, items] of byUser) {
    if (generation !== libGeneration) return;
    const r = await listBoards(user).catch(() => null);
    if (generation !== libGeneration) return;
    const boards = (r && r.boards) || [];
    for (const b of items) {
      if (generation !== libGeneration) return;
      b.resolving = false;
      // имя папки могло получиться с «_» или с похожими символами (настройка «Спецсимволы в именах»)
      const dir = b.dir.toLowerCase();
      const hit = boards.find((x) => [false, true].some((pretty) =>
        folderNameOf(`${b.user} - ${x.name}`, 80, pretty).toLowerCase() === dir));
      if (hit) await remember(b, { url: hit.url, id: hit.id, title: hit.name });
      else b.unresolved = true;
    }
    if (generation !== libGeneration) return;
    await renderLibrary();
  }
}

// записывает ссылку в _галерея/board.json — дальше доска обновляется как обычно
async function remember(b, { url, id, title }) {
  b.url = url;
  b.key = boardKeyOf(url);
  b.title = title || b.title;
  b.unresolved = false;
  try {
    await writeText(b.gallery, BOARD_INFO, JSON.stringify({
      url, id: id || null, title: b.title, user: b.user, section: null, files: b.files, updatedAt: b.updatedAt || Date.now(),
    }, null, 1));
  } catch { /* ссылка останется до перезагрузки вкладки */ }
}

async function askLink(b) {
  const v = prompt(t("library.prompt", b));
  if (!v) return;
  const info = await chrome.runtime.sendMessage({ type: "inspect", url: v.trim() }).catch(() => null);
  if (!info || info.kind !== "board") {
    alert(info && info.error ? messageText(info.error) : t("library.invalid"));
    return;
  }
  await remember(b, { url: info.url });
  await renderLibrary();
}

$("updateAll").addEventListener("click", async () => {
  if (!library) return;
  const items = library.filter((b) => b.url).map((b) => ({ url: b.url, job: b.key, title: b.title }));
  if (!items.length) return;
  const r = await queueLinks(items);
  if (r.error) {
    bind($("libNote"), r.error);
    return;
  }
  bind($("libNote"), msg("library.result", {
    added: msg(r.added ? "library.added" : "library.queued", r),
    skipped: r.added && r.skipped ? msg("links.skipped", r) : "",
    hint: msg("library.manage"),
  }));
});

I18N.onChange(() => {
  updateSend();
  if (!library) return;
  library.sort((a, b) => I18N.current.compare(a.title, b.title));
  renderLibrary();
});

chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== "local") return;
  for (const [k, v] of Object.entries(ch)) {
    if (!k.startsWith(PBD.JOB_PREFIX)) continue;
    const paint = rowsByKey.get(k.slice(PBD.JOB_PREFIX.length));
    if (paint) paint(v.newValue);
  }
});

(async () => {
  let tab = "loads";
  try { tab = localStorage.getItem("tab") || "loads"; } catch { /* по умолчанию «Загрузки» */ }
  // число досок на вкладке «Мои доски» — сразу, если доступ к папке уже есть
  const saved = await loadRoot().catch(() => null);
  if (saved && (await hasPermission(saved, false))) {
    root = root || saved;
    await loadLibrary();
  }
  showTab(tab);
  const { showTab: req } = await chrome.storage.local.get("showTab");
  takeTabRequest(req);
})();
