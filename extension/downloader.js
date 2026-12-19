// Страница загрузки: пишет файлы досок прямо в выбранную папку
// (без окна «Сохранить как» на каждый файл).

const { PHASE } = PBD;
I18N.initPage();

const $ = (id) => document.getElementById(id);

// Настройки со вкладки «Настройки». Доска берёт их, когда начинает качаться.
let settings = { ...PBD.DEFAULTS };
PBD.getSettings().then((s) => { settings = s; });
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.settings) settings = PBD.withDefaults(ch.settings.newValue);
});
PBD.watchTheme();

// ------------------------------------------------------------ версия и ссылки
const BOOSTY = "https://boosty.to/jrtomaslight";
const VERSION = currentVersion();
if ($("ver")) {
  $("ver").textContent = VERSION ? "v" + VERSION : "";
  bind($("verFoot"), VERSION ? msg("version", { version: VERSION }) : "");
  $("repo").href = UPDATE_REPO_URL;
  $("boosty").href = BOOSTY;
  $("issues").href = UPDATE_REPO_URL + "/issues";
}

// заголовок «Загрузки» над очередью и досками — только когда там что-то есть
function updateEmpty() {
  $("loadsTitle").hidden = $("boards").children.length === 0 && $("queue").hidden;
}

function showNeed(text) {
  $("need").hidden = !text;
  bind($("needText"), text || "");
}

async function pickFolder() {
  try {
    const h = await window.showDirectoryPicker({ id: "pinboard-dl", mode: "readwrite", startIn: "downloads" });
    await saveRoot(h);
    root = h;
    guidesChecked = false; // новая папка — положить в неё схемы
    bind($("folderName"), h.name);
    showNeed("");
    if (typeof libraryReset === "function") libraryReset();
    run();
  } catch (e) {
    if (e.name !== "AbortError") alert(t("folder.error", { error: e.message }));
  }
}

async function ensureRoot() {
  if (root && (await hasPermission(root, false))) return true;
  const saved = await loadRoot().catch(() => null);
  if (saved) {
    bind($("folderName"), saved.name);
    if (await hasPermission(saved, false)) {
      root = saved;
      return true;
    }
    showNeed(msg("folder.grant", { name: saved.name }));
    $("grant").onclick = async () => {
      if (await hasPermission(saved, true)) {
        root = saved;
        showNeed("");
        if (typeof libraryReset === "function") libraryReset();
        run();
      }
    };
    bind($("grant"), msg("continue"));
  } else {
    showNeed(msg("folder.hint"));
    $("grant").onclick = pickFolder;
    bind($("grant"), msg("folder.pick"));
  }
  return false;
}

// ------------------------------------------------------------ интерфейс доски
function boardView(board, onCancel) {
  const el = document.createElement("section");
  el.className = "card board";
  el.innerHTML = `<div class="head"><h2></h2><span class="kind"></span><button class="cancel" type="button"></button></div>` +
    `<div class="bar"><i></i></div><div class="row"><span class="st"></span><span class="er"></span></div>`;
  bind(el.querySelector("h2"), board.title);
  const single = board.folders[0] && board.folders[0].single;
  const sections = board.folders.length - 1;
  bind(el.querySelector(".kind"), single ? msg(board.found > 1 ? "pins" : "pin")
    : sections > 0 ? msg("board.sections", { sections }) : msg("board"));
  const cancelBtn = el.querySelector(".cancel");
  bind(cancelBtn, msg("cancel"));
  cancelBtn.addEventListener("click", () => {
    cancelBtn.disabled = true;
    bind(cancelBtn, msg("cancelling"));
    onCancel();
  });
  if (board.expected && board.found < board.expected * PBD.PARTIAL_SHARE) {
    const w = document.createElement("p");
    w.className = "warn";
    bind(w, msg("board.warning", {
      found: board.found, expected: board.expected, reason: msg(board.gated ? "board.gated" : "board.vpn"),
      dir: msg("dir.removed"),
    }));
    el.append(w);
  }
  const noteEl = document.createElement("p");
  noteEl.className = "note";
  el.append(noteEl);
  const details = document.createElement("details");
  details.hidden = true;
  const summary = document.createElement("summary");
  bind(summary, msg("board.failures"));
  details.append(summary);
  const hint = document.createElement("p");
  hint.className = "note";
  bind(hint, msg("board.hint"));
  details.append(hint);
  el.append(details);
  $("boards").prepend(el);
  updateEmpty();
  const st = el.querySelector(".st");
  return {
    status(text) {
      bind(st, text);
    },
    note(text) {
      bind(noteEl, text);
    },
    update(done, total, failed) {
      el.querySelector(".bar i").style.width = (total ? ((done + failed) / total) * 100 : 100) + "%";
      bind(st, msg("board.download", { done, total }));
      bind(el.querySelector(".er"), failed ? msg("failedCount", { failed }) : "");
    },
    finish(text, cls) {
      cancelBtn.remove();
      bind(st, text);
      st.className = "st " + cls;
      el.classList.add("is-" + cls);
    },
    error(text) {
      details.hidden = false;
      const row = document.createElement("div");
      bind(row, text);
      details.append(row);
    },
  };
}

async function downloadBoard(board, view) {
  const s = settings;
  board = applySettings(board, s);
  const signal = activeSignal || new AbortController().signal;
  view.status(msg("sync"));
  dirCache.clear(); // папки разделов могли переименоваться
  const stats = { total: 0, done: 0, renamed: 0, removed: 0, dupes: 0, kept: 0 };
  // Pinterest отдал заметно меньше пинов, чем на доске (не вошли в аккаунт, мешал VPN, сбой сайта)
  if (!board.folders[0].single) await prepareRoot(board);
  const incomplete = board.folders.flatMap((f) => f.pins).filter((p) => p.incomplete);
  const partial = incomplete.length > 0 || !!(board.expected && board.found < board.expected * PBD.PARTIAL_SHARE);
  // сверка большой доски может идти долго — показываем каждый шаг, а не одну надпись
  let lastStep = 0;
  const step = (text) => {
    checkCancel();
    const now = Date.now();
    if (now - lastStep < 250) return;
    lastStep = now;
    view.status(text);
  };
  if (board.renameFrom) {
    if (partial) changeRoot(board, board.renameFrom);
    else await moveDir(boardRoot, board.renameFrom, board.root);
  }
  dirCache.clear();
  if (!partial) await renumberSections(board.folders[0], step);
  checkCancel();
  const jobs = await syncBoard(board, stats, step, partial);
  const total = stats.total;
  let done = stats.done, failed = 0, fresh = 0;
  const notes = [];
  if (partial) notes.push(msg("board.partial"));
  if (incomplete.length) notes.push(msg("board.incomplete", { count: incomplete.length }));
  if (board.noCover) notes.push(msg("board.noCover", { count: board.noCover }));
  for (const p of incomplete) view.error(msg("board.pinError", { link: p.link }));
  const removedDir = I18N.forLanguage(board.language).t("dir.removed");
  for (const key of ["done", "renamed", "removed", "dupes", "kept"]) {
    if (stats[key]) notes.push(msg("board." + key, { count: stats[key], dir: removedDir }));
  }
  if (jobs.length) notes.push(msg("board.pending", { count: jobs.length }));
  view.note(notes);
  view.update(done, total, failed);

  await pool(jobs, s.parallel, async (j) => {
    try {
      const name = await saveMedia(j.dir, j.m);
      j.pin.files[j.k] = name;
      done++;
      if (name !== j.m.existingCover) fresh++;
    } catch (e) {
      if (signal.aborted) throw new Cancelled();
      failed++;
      view.error(msg("error.detail", { link: j.pin.link, error: errorState(e) }));
    }
    view.update(done, total, failed);
  }, signal);
  checkCancel();
  const result = { done, total, failed, fresh, partial, removedDir, skipped: !total && !!board.folders[0].single };
  if (partial) return result;
  view.status(msg("sync.gallery"));

  for (const path of board.leftovers || []) {
    try { await removeLeftover(path); } catch { /* остаётся как есть */ }
  }
  await writeGalleries(board, s);
  await saveBoardInfo(board, result);
  return result;
}

// ------------------------------------------------------------ состояние для кнопки на странице доски
// Кнопка «Скачать доску» на Pinterest читает job:<адрес доски> и показывает этап и прогресс.
const reportJob = (job, state) => PBD.setJob(job, state).catch(() => {});

// оборачивает вид доски: всё, что показывается здесь, коротко уходит и на кнопку (не чаще 3 раз в секунду)
function reportingView(view, job) {
  if (!job) return view;
  let last = 0, timer = null, latest = null;
  const flush = () => {
    timer = null;
    last = Date.now();
    reportJob(job, latest);
  };
  const push = (state, now) => {
    latest = state;
    if (now) {
      clearTimeout(timer);
      flush();
    } else if (!timer) {
      timer = setTimeout(flush, Math.max(0, 300 - (Date.now() - last)));
    }
  };
  return {
    ...view,
    status(text) {
      view.status(text);
      push({ phase: PHASE.SYNC, ...text }, true);
    },
    update(done, total, failed) {
      view.update(done, total, failed);
      push({ phase: PHASE.DOWNLOAD, done, total, failed }, done + failed >= total);
    },
    final(state) {
      clearTimeout(timer);
      timer = null;
      reportJob(job, state);
    },
  };
}

// ------------------------------------------------------------ уведомления
// Если вкладка загрузок в фоне, о конце каждой доски или пина сообщаем системным уведомлением.
const NOTE_ID = "pinboard-done";
function notify(title, message) {
  if (!settings.notify || !document.hidden || !chrome.notifications) return;
  try { // уведомление — не главное: если не вышло, загрузка всё равно считается удачной
    chrome.notifications.clear(NOTE_ID); // новое заменяет прежнее, а не копится стопкой
    chrome.notifications.create(NOTE_ID, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/128.png"),
      title,
      message,
      contextMessage: "Pinterest Board Downloader",
    }, () => void chrome.runtime.lastError);
  } catch { /* без уведомления */ }
}

// Итоги досок копятся, пока идёт серия (очередь и сбор пинов по ссылкам или «Обновить все»),
// а уведомление одно — когда всё закончилось.
const finished = []; // { data, r } или { data, error }
function flushNotify() {
  if (!finished.length || running) return;
  const items = finished.splice(0);
  if (items.some((x) => x.r && !x.r.partial && !x.data.single) && typeof libraryChanged === "function") {
    libraryChanged();
  }
  if (items.length === 1) {
    const [x] = items;
    if (x.error) notify(t("notify.error", x.data), messageText(x.error));
    else notifyResult(x.data, x.r);
    return;
  }
  const ok = items.filter((x) => x.r);
  const bad = items.filter((x) => x.error || x.r.failed || x.r.partial).length;
  const fresh = ok.reduce((n, x) => n + x.r.fresh, 0);
  const nothing = ok.filter((x) => !x.r.fresh && !x.r.failed).length;
  const parts = [t("notify.fresh", { fresh })];
  if (nothing) parts.push(t("notify.none", { count: nothing }));
  if (bad) parts.push(t("notify.errors", { bad }));
  notify(t(bad ? "notify.failed" : "notify.done", { bad, total: items.length }), parts.join(" "));
}

function notifyResult(data, r) {
  const title = messageText(data.title);
  if (r.skipped) return notify(title, t("notify.skip"));
  if (r.partial) return notify(title, t("notify.partial", r));
  const name = data.single ? title : t("notify.board", { title });
  if (r.failed) notify(t("notify.warning", { name }), t("notify.warningHint", r));
  else if (!r.fresh && r.total) notify(t("notify.noPins", { name }), t("notify.already", r));
  else notify(t(data.single ? "notify.single" : "notify.success", { name }), t("notify.total", r));
}

if (chrome.notifications) {
  // нажатие на уведомление — к вкладке загрузок
  chrome.notifications.onClicked.addListener(async (id) => {
    if (id !== NOTE_ID) return;
    chrome.notifications.clear(id);
    const t = await chrome.tabs.getCurrent();
    if (t) {
      await chrome.tabs.update(t.id, { active: true });
      await chrome.windows.update(t.windowId, { focused: true });
    }
  });
}

// ------------------------------------------------------------ очередь досок
const seen = new Set();
let running = false;
let currentKey = null;
let currentCtrl = null;
let stops = 0;

// «Убрать всё» действует и на вкладку, которая держит блокировку очереди.
async function stopAll() {
  const reply = await chrome.runtime.sendMessage({ type: "stopCollecting" }).catch(() => null);
  if (!reply?.ok) alert(t("queue.stopError"));
  renderQueue();
}

// ------------------------------------------------------------ сбор пинов для досок из очереди
// Доска, добавленная ссылкой, стоит в очереди без пинов. Пины собираются, когда до неё доходит
// черёд, а у следующей — заранее, пока качается текущая.
const collecting = new Set(); // ключи строк очереди, у которых уже идёт сбор

function startCollecting(p) {
  if (collecting.has(p.key)) return;
  collecting.add(p.key);
  chrome.runtime.sendMessage({ type: "download", url: p.link, job: p.job, key: p.key }).catch(() => {});
}

// Ждёт, пока у строки очереди появятся пины. Итог: "ok", "removed" (убрали из очереди) или текст ошибки.
// Сбор сообщает о ходе хотя бы раз в пару минут; если вкладка Pinterest замолчала дольше —
// считаем это ошибкой, чтобы из-за одной доски не встала вся очередь.
function waitFilled(key, job) {
  const stateKey = PBD.jobKey(job);
  let last = Date.now();
  return new Promise((resolve) => {
    let finished = false, queueChanged = false, jobChanged = false;
    const finish = (v) => {
      if (finished) return;
      finished = true;
      chrome.storage.onChanged.removeListener(onChange);
      clearInterval(watchdog);
      collecting.delete(key);
      resolve(v);
    };
    const watchdog = setInterval(() => {
      if (Date.now() - last > PBD.COLLECT_TIMEOUT_MS) {
        finish(msg("queue.timeout"));
      }
    }, 20000);
    const checkQueue = (pending = []) => {
      const p = pending.find((x) => x.key === key);
      if (!p) finish("removed");
      else if (p.data) finish("ok");
    };
    const checkJob = (s) => {
      last = Math.max(last, s?.at || 0);
      if (s?.phase === PHASE.ERROR) finish(s.code ? msg(s.code, s.params) : { text: s.text });
    };
    const onChange = (ch, area) => {
      if (area !== "local") return;
      if (ch.pending) {
        queueChanged = true;
        checkQueue(ch.pending.newValue);
      }
      if (ch[stateKey]) {
        jobChanged = true;
        checkJob(ch[stateKey].newValue);
      }
    };
    chrome.storage.onChanged.addListener(onChange);
    // События во время первого чтения новее снимка. У каждого ключа своя проверка.
    chrome.storage.local.get(["pending", stateKey]).then((got) => {
      if (!queueChanged) checkQueue(got.pending);
      if (!jobChanged) checkJob(got[stateKey]);
    }).catch((e) => finish(e.message ? errorState(e) : msg("queue.readError")));
  });
}

// Пока качается доска, пины PREFETCH ближайших досок очереди собираются заранее. Не больше:
// сбор — это сотни запросов к Pinterest (на частые он отвечает «подождите»), а собранные
// пины всей длинной очереди заняли бы много места и успели бы устареть.
const PREFETCH = 2;
async function prefetch(pending) {
  if (!ownQueue || !currentCtrl) return; // только пока эта вкладка качает доску
  pending ??= (await chrome.storage.local.get("pending")).pending || [];
  for (const p of pending.filter((x) => !seen.has(x.key)).slice(0, PREFETCH)) {
    if (!p.data && p.link && !collecting.has(p.key)) startCollecting(p);
  }
}

// Доски и пины, которые ждут своей очереди: пронумерованы в порядке скачивания,
// порядок меняется перетаскиванием мышью, ненужное можно убрать.
let dragging = null;     // строка, которую сейчас тащат
let renderLater = false; // очередь поменялась во время перетаскивания — перерисуем после

function renumber() {
  $("queue").querySelectorAll(".qrow").forEach((row, i) => {
    row.querySelector(".qnum").textContent = I18N.current.number(i + 1);
  });
}

async function saveOrder() {
  const keys = [...$("queue").querySelectorAll(".qrow")].map((r) => r.dataset.key);
  await chrome.runtime.sendMessage({ type: "reorder", keys });
}

// у досок без пинов в строке очереди виден ход сбора: «Ищу пины… найдено 120»
function paintQueueRow(row, s) {
  const st = row.querySelector(".qst");
  if (!st) return;
  st.textContent = s && s.phase === PHASE.COLLECT ? I18N.collect(s, true) : "";
  st.title = st.textContent;
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== "local") return;
  for (const [k, v] of Object.entries(ch)) {
    if (!k.startsWith(PBD.JOB_PREFIX)) continue;
    const row = $("queue").querySelector(`.qrow[data-job="${CSS.escape(k.slice(PBD.JOB_PREFIX.length))}"]`);
    if (row) paintQueueRow(row, v.newValue);
  }
});

let queueRender = 0;
async function renderQueue(pending) {
  const render = ++queueRender;
  if (dragging) {
    renderLater = true;
    return;
  }
  pending ??= (await chrome.storage.local.get("pending")).pending || [];
  const jobKeys = pending.filter((p) => !p.data && p.job).map((p) => PBD.jobKey(p.job));
  const got = jobKeys.length ? await chrome.storage.local.get(jobKeys) : {};
  if (render !== queueRender) return;
  if (dragging) {
    renderLater = true;
    return;
  }
  // доска, у которой сейчас собираются пины, ещё видна в очереди — её тоже можно убрать
  const waiting = pending.filter((p) => !seen.has(p.key) || (p.key === currentKey && !p.data));
  const box = $("queue");
  box.innerHTML = "";
  box.hidden = !waiting.length;
  updateEmpty();
  if (!waiting.length) return;
  const h = document.createElement("h3");
  h.textContent = t("queue.count", { count: waiting.length });
  if (waiting.length > 1) {
    const tip = document.createElement("small");
    tip.textContent = t("queue.drag");
    h.append(tip);
    const all = document.createElement("button");
    all.type = "button";
    all.className = "qall";
    all.textContent = t("queue.clear");
    all.title = t("queue.clearHint");
    all.addEventListener("click", () => {
      all.disabled = true;
      stopAll();
    });
    h.append(all);
  }
  box.append(h);
  waiting.forEach((p, i) => {
    const row = document.createElement("div");
    row.className = "qrow";
    row.dataset.key = p.key;
    row.draggable = waiting.length > 1;
    row.innerHTML = `<svg class="grip" viewBox="0 0 10 16" aria-hidden="true"><g fill="currentColor">` +
      `<circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/>` +
      `<circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></g></svg>` +
      `<span class="qnum"></span><span class="qname"></span><span class="qst"></span>`;
    row.querySelector(".qnum").textContent = I18N.current.number(i + 1);
    row.querySelector(".qname").textContent = messageText(p.data ? p.data.title : p.title);
    if (p.job) row.dataset.job = p.job;
    if (p.key === currentKey) row.draggable = false; // уже идёт
    paintQueueRow(row, got[PBD.jobKey(p.job)]);
    const rm = document.createElement("button");
    rm.type = "button";
    rm.textContent = t("remove");
    rm.draggable = false;
    rm.addEventListener("click", async () => {
      rm.disabled = true;
      seen.add(p.key);
      await reportJob(p.job, { phase: PHASE.REMOVED });
      await chrome.runtime.sendMessage({ type: "taken", key: p.key, dropped: true });
      renderQueue();
    });
    row.append(rm);

    row.addEventListener("dragstart", (e) => {
      dragging = row;
      row.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", p.key);
    });
    row.addEventListener("dragover", (e) => {
      if (!dragging || dragging === row) return;
      e.preventDefault();
      const r = row.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      row.parentElement.insertBefore(dragging, after ? row.nextSibling : row);
      renumber();
    });
    row.addEventListener("drop", (e) => e.preventDefault());
    row.addEventListener("dragend", async () => {
      row.classList.remove("dragging");
      dragging = null;
      await saveOrder();
      if (renderLater) {
        renderLater = false;
        renderQueue();
      }
    });
    box.append(row);
  });
}

// ------------------------------------------------------------ схемы-подсказки в выбранной папке
// Три картинки в корне выбранной папки (не в каждой доске — чтобы не множились): что где лежит,
// что меняют настройки, что бывает при обновлении доски. Пишутся, когда папку выбрали впервые
// или сменился язык либо сами схемы (GUIDE_VERSION поднять вместе с картинками в locales/<код>/guide/).
// Если человек их удалил, до следующей смены схем они не возвращаются.
const GUIDE_VERSION = 3;
const GUIDES = [["1-folder.png", "guide.folder"], ["2-settings.png", "guide.settings"], ["3-update.png", "guide.update"]];
let guidesChecked = false;
async function writeGuides() {
  await I18N.ready;
  const dir = root;
  const { t, lang } = I18N.current;
  if (!dir || guidesChecked === lang) return;
  await navigator.locks.request("pinboard-guides", async () => {
    const marks = await idb("readonly", (s) => s.get("guides")) || [];
    const current = [];
    for (const mark of marks) {
      if (mark.version !== GUIDE_VERSION) continue;
      if (!(await dir.isSameEntry(mark.dir))) current.push(mark);
      else if (mark.lang === lang) return;
    }
    const names = new Set(GUIDES.map(([, key]) => t(key)));
    for (const [src, key] of GUIDES) {
      const response = await fetch(chrome.runtime.getURL(`locales/${lang}/guide/${src}`));
      if (!response.ok) throw failure("guide.error", { src });
      await writeText(dir, t(key), await response.blob());
    }
    for (const [, key] of GUIDES) {
      for (const name of I18N.names(key)) if (!names.has(name)) await removeGenerated(dir, name);
    }
    current.push({ dir, version: GUIDE_VERSION, lang });
    await idb("readwrite", (s) => s.put(current, "guides"));
  });
  if (root === dir && I18N.current.lang === lang) guidesChecked = lang;
}

I18N.onChange(() => {
  renderQueue();
  guidesChecked = false;
  writeGuides().catch(() => {});
});

async function run(pending) {
  if (running) return;
  running = true; // ставим сразу: пока ждём папку, могут прийти новые доски
  if (!(await ensureRoot())) {
    running = false;
    // доски ждут, пока выберут папку, — пусть кнопка на странице доски об этом скажет
    const { pending = [] } = await chrome.storage.local.get("pending");
    for (const p of pending) if (!seen.has(p.key)) await reportJob(p.job, { phase: PHASE.FOLDER });
    return;
  }
  writeGuides().catch(() => {}); // подсказки — не повод мешать загрузкам
  try {
    // пока ждать нечего, очередь не занимаем — иначе другие вкладки зря решат, что она занята
    if (await hasWork(pending)) await withQueueLock(processQueue);
  } finally {
    running = false;
    renderQueue();
    flushNotify();
  }
}

async function hasWork(pending) {
  pending ??= (await chrome.storage.local.get("pending")).pending || [];
  return pending.some((p) => !seen.has(p.key));
}

// Не отбираем блокировку у занятой вкладки: она заканчивает текущую доску
// и только потом передаёт очередь следующей ожидающей вкладке.
const QUEUE_LOCK = "pinboard-queue";
const PAGE_ID = crypto.randomUUID();
let ownQueue = false;
let yieldQueue = false;

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ownQueue && ch.queueRequest?.newValue?.owner === PAGE_ID) yieldQueue = true;
});

async function withQueueLock(fn) {
  if (ownQueue) return;
  const timer = setTimeout(() => { $("other").hidden = false; }, 1500);
  $("otherGo").onclick = () => chrome.runtime.sendMessage({ type: "open", other: true });
  $("otherTake").onclick = async () => {
    const { queueOwner } = await chrome.storage.local.get("queueOwner");
    if (queueOwner && queueOwner.id !== PAGE_ID) {
      await chrome.storage.local.set({ queueRequest: { owner: queueOwner.id, at: Date.now() } });
      bind($("otherTake"), msg("queue.next"));
    }
  };
  await navigator.locks.request(QUEUE_LOCK, async () => {
    clearTimeout(timer);
    $("other").hidden = true;
    bind($("otherTake"), msg("queue.take"));
    ownQueue = true;
    yieldQueue = false;
    try {
      await chrome.storage.local.set({ queueOwner: { id: PAGE_ID, at: Date.now() } });
      await fn();
    } finally {
      ownQueue = false;
      const { queueOwner } = await chrome.storage.local.get("queueOwner");
      if (queueOwner?.id === PAGE_ID) await chrome.storage.local.remove("queueOwner");
    }
  });
  // Если ожидавшую вкладку успели закрыть, очередь всё равно продолжится.
  if (yieldQueue) setTimeout(run, 0);
}

async function processQueue() {
  while (!yieldQueue) {
    const before = stops;
    let { pending = [] } = await chrome.storage.local.get("pending");
    if (before !== stops) continue;
    let item = pending.find((p) => !seen.has(p.key));
    if (!item) break;
    seen.add(item.key);
    if (!item.data) { // пины ещё не собраны — собираем сейчас
      currentKey = item.key;
      renderQueue(pending);
      startCollecting(item);
      const res = await waitFilled(item.key, item.job);
      currentKey = null;
      if (res === "removed") continue;
      if (res !== "ok") {
        const isPin = !!(item.job && /^(link|pin):/.test(item.job));
        const view = boardView({ title: item.title, folders: [{ single: isPin }] }, () => {});
        view.finish(msg("queue.failed"), "failed");
        view.error(msg("error.detail", { link: item.link, error: res }));
        finished.push({ data: { title: item.title }, error: res });
        await reportJob(item.job, { phase: PHASE.ERROR, ...res });
        // если сбор всё же закончится позже, его итог не нужен — иначе доска встанет в очередь второй раз
        await chrome.runtime.sendMessage({ type: "taken", key: item.key, dropped: true });
        continue;
      }
      pending = (await chrome.storage.local.get("pending")).pending || [];
      item = pending.find((p) => p.key === item.key);
      if (!item) continue;
    }
    const render = queueRender;
    const saved = await loadRoot();
    if (saved && (!root || !(await root.isSameEntry(saved)))) {
      root = null;
      if (!(await ensureRoot())) { seen.delete(item.key); break; }
      guidesChecked = false;
      writeGuides().catch(() => {});
      if (typeof libraryReset === "function") libraryReset();
    }
    if (before !== stops) continue;
    boardRoot = root;
    const data = { title: item.data.title, single: !!item.data.folders[0]?.single };
    currentKey = item.key;
    // Если за время проверки папки очередь изменилась, её уже перерисовал обработчик.
    if (render === queueRender) renderQueue(pending);
    else pending = null;

    const ctrl = new AbortController();
    currentCtrl = ctrl;
    activeSignal = ctrl.signal;
    prefetch(pending);
    const view = reportingView(boardView(item.data, () => ctrl.abort()), item.job);
    try {
      const r = await downloadBoard(item.data, view);
      view.finish(msg(r.skipped ? "queue.skip" : r.partial ? "queue.partial"
        : r.fresh || r.failed || !r.total ? "queue.done" : "queue.none", r), "done");
      if (view.final) view.final({ phase: PHASE.DONE, ...r });
      finished.push({ data, r });
    } catch (e) {
      if (ctrl.signal.aborted) {
        view.finish(msg("queue.cancelled"), "cancelled");
        if (view.final) view.final({ phase: PHASE.CANCELLED });
      } else {
        view.finish(msg("queue.saveError"), "failed");
        view.error(errorState(e));
        if (view.final) view.final({ phase: PHASE.FAILED, ...errorState(e) });
        finished.push({ data, error: errorState(e) });
      }
    } finally {
      boardRoot = null;
      activeSignal = null;
      currentKey = null;
      currentCtrl = null;
    }
    await chrome.runtime.sendMessage({ type: "taken", key: item.key });
  }
}

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.collectEpoch) {
    stops++;
    if (currentCtrl) currentCtrl.abort();
  }
  if (area === "local" && ch.pending) {
    const pending = ch.pending.newValue || [];
    const keys = new Set(pending.map((p) => p.key));
    for (const p of ch.pending.oldValue || []) {
      if (keys.has(p.key)) continue;
      seen.delete(p.key);
      collecting.delete(p.key);
    }
    renderQueue(pending);
    if (pending.length) run(pending);
    prefetch(pending); // у одной из досок собрались пины — можно начать следующую
  }
});
$("pick").addEventListener("click", pickFolder);

(async () => {
  const saved = await loadRoot().catch(() => null);
  if (saved) bind($("folderName"), saved.name);
  renderQueue();
  run();
})();

// ------------------------------------------------------------ обновление расширения
let release = null;

// Текст релиза (Markdown) — в простые абзацы, списки и жирный, без innerHTML
function renderNotes(md, box) {
  box.textContent = "";
  let list = null;
  const inline = (parent, text) => {
    text.split(/(\*\*[^*]+\*\*)/).forEach((part) => {
      if (!part) return;
      if (/^\*\*[^*]+\*\*$/.test(part)) {
        const b = document.createElement("b");
        b.textContent = part.slice(2, -2);
        parent.append(b);
      } else parent.append(part.replace(/`/g, ""));
    });
  };
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { list = null; continue; }
    if (/^#{1,6}\s/.test(line)) {
      list = null;
      const h = document.createElement("h4");
      inline(h, line.replace(/^#+\s*/, ""));
      box.append(h);
    } else if (/^[-*]\s/.test(line)) {
      if (!list) { list = document.createElement("ul"); box.append(list); }
      const li = document.createElement("li");
      inline(li, line.replace(/^[-*]\s*/, ""));
      list.append(li);
    } else {
      list = null;
      const p = document.createElement("p");
      inline(p, line);
      box.append(p);
    }
  }
}

function updStep(text, isError) {
  bind($("updStep"), text || "");
  $("updStep").className = "upd-step" + (isError ? " err" : "");
}

function showRelease(u) {
  // сравниваем с установленной версией сейчас, а не на момент проверки
  if (!u || !u.version || compareVersions(u.version, VERSION) <= 0) {
    $("upd").hidden = true;
    return;
  }
  release = u;
  $("upd").hidden = false;
  bind($("updTitle"), msg("update.available", { version: u.version }));
  bind($("updSub"), msg("update.current", { VERSION }));
  $("updGo").hidden = false;
  $("updClose").hidden = true;
  $("updNotes").hidden = !u.notes;
  if (u.notes) renderNotes(u.notes, $("updNotesText"));
}

let lastCheck;
I18N.onChange(() => showChecked(lastCheck));
function showChecked(u) {
  lastCheck = u;
  if (!u || !u.checkedAt) return;
  const when = I18N.current.date(u.checkedAt, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  const newer = u.version && compareVersions(u.version, VERSION) > 0;
  $("updChecked").textContent = u.checking ? t("update.checking") : u.error ? t("update.checkError", { when }) : newer ? "" : t("update.checked", { when });
}

// Папка, из которой расширение загружено в браузер: спрашиваем один раз и запоминаем.
async function getExtensionDir() {
  const saved = await loadExtDir().catch(() => null);
  if (saved && (await hasPermission(saved, true))) {
    const problem = await checkExtensionDir(saved);
    if (!problem) return saved;
    if (problem.ahead) return { dir: saved, ahead: problem.ahead };
  }
  updStep(msg("update.folder"));
  let dir;
  try {
    dir = await window.showDirectoryPicker({ id: "pinboard-ext", mode: "readwrite", startIn: "documents" });
  } catch (e) {
    if (e.name === "AbortError") { updStep(""); return null; }
    throw e;
  }
  const problem = await checkExtensionDir(dir);
  if (problem && problem.ahead) {
    await saveExtDir(dir);
    return { dir, ahead: problem.ahead };
  }
  if (problem) {
    updStep(problem, true);
    return null;
  }
  await saveExtDir(dir);
  return dir;
}

async function performUpdate() {
  if (!release) return;
  if (currentKey && !confirm(t("update.confirm"))) return;
  $("updGo").disabled = true;
  try {
    const dir = await getExtensionDir();
    if (!dir) return;
    if (dir.ahead) {
      // новые файлы уже на месте — достаточно перезапустить расширение
      await chrome.runtime.sendMessage({ type: "installing", version: dir.ahead });
      updStep(msg("update.ahead", { ahead: dir.ahead }));
      chrome.runtime.reload();
      return;
    }
    const version = await installUpdate(dir, release, updStep);
    await chrome.runtime.sendMessage({ type: "installing", version });
    updStep(msg("update.done"));
    chrome.runtime.reload();
  } catch (e) {
    const access = ["NotAllowedError", "SecurityError", "NoModificationAllowedError"].includes(e.name);
    const hint = access ? msg("update.access") : "";
    updStep(msg("update.failed", { error: errorState(e), hint }), true);
  } finally {
    $("updGo").disabled = false;
  }
}

$("updGo").addEventListener("click", () => navigator.locks.request("pinboard-update", { ifAvailable: true }, (lock) => {
  if (!lock) return updStep(msg("update.busy"));
  return performUpdate();
}));

$("updClose").addEventListener("click", () => { $("upd").hidden = true; });

// Перезапуск расширения — когда что-то зависло. Вкладка загрузок закроется вместе с ним,
// поэтому фоновый скрипт после перезапуска откроет её снова (флаг reopenDownloader).
$("reloadExt").addEventListener("click", async (e) => {
  e.preventDefault();
  if (currentKey && !confirm(t("update.confirmReload"))) return;
  await navigator.locks.request("pinboard-update", { ifAvailable: true }, async (lock) => {
    if (!lock) return alert(t("update.wait"));
    await chrome.storage.local.set({ reopenDownloader: true });
    chrome.runtime.reload();
  });
});

$("updCheck").addEventListener("click", async (e) => {
  e.preventDefault();
  showChecked({ checking: true, checkedAt: Date.now() });
  const u = await chrome.runtime.sendMessage({ type: "checkUpdate", force: true });
  showRelease(u);
  showChecked(u);
});

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.update && !$("updGo").disabled) {
    showRelease(ch.update.newValue);
    showChecked(ch.update.newValue);
  }
});

(async () => {
  const { justUpdated, update } = await chrome.storage.local.get(["justUpdated", "update"]);
  if (justUpdated && compareVersions(justUpdated.to, VERSION) > 0) {
    await idb("readwrite", (s) => s.delete("extDir"));
    await chrome.storage.local.remove("justUpdated");
    showRelease(update);
    updStep(msg("update.wrong"), true);
    return;
  }
  if (justUpdated && justUpdated.to === VERSION) {
    await chrome.storage.local.remove("justUpdated");
    $("upd").hidden = false;
    bind($("updTitle"), msg("update.installed", { VERSION }));
    bind($("updSub"), msg("update.refresh"));
    $("updGo").hidden = true;
    $("updClose").hidden = false;
    if (update && update.notes && update.version === VERSION) {
      $("updNotes").hidden = false;
      renderNotes(update.notes, $("updNotesText"));
    }
    return;
  }
  showRelease(update);
  showChecked(update);
  const fresh = await chrome.runtime.sendMessage({ type: "checkUpdate" }).catch(() => null);
  if (fresh) {
    showRelease(fresh);
    showChecked(fresh);
  }
})();
