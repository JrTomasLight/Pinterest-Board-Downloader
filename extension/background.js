// Разбирает ссылку (доска или пин), находит вкладку Pinterest, собирает в ней пины
// и передаёт результат странице загрузки. Заодно следит за новыми версиями на GitHub.

importScripts("common.js", "locales/ru/messages.js", "locales/en/messages.js", "locales/es/messages.js", "locales/pt/messages.js", "locales/de/messages.js", "locales/fr/messages.js", "locales/uk/messages.js", "locales/be/messages.js", "locales/ja/messages.js", "locales/it/messages.js", "locales/tr/messages.js", "locales/pl/messages.js", "locales/zh-TW/messages.js", "locales/ko/messages.js", "locales/id/messages.js", "locales/ar/messages.js", "i18n.js", "update.js");

const { t } = PBD.i18n;

const PAGE = chrome.runtime.getURL("downloader.html");

// ------------------------------------------------------------ обновления
async function refreshBadge(update) {
  await PBD.i18n.ready;
  const on = !!(update && update.version && compareVersions(update.version, currentVersion()) > 0);
  await chrome.action.setBadgeText({ text: on ? "↑" : "" });
  if (on) await chrome.action.setBadgeBackgroundColor({ color: "#1a7f37" });
  await chrome.action.setTitle({
    title: on ? t("action.update", update) : t("action.title"),
  });
}

async function updateCheck(force) {
  const u = await checkForUpdate(force);
  await refreshBadge(u);
  return u;
}

// фоновый скрипт просыпается часто — создаём напоминание один раз, а не при каждом пробуждении
chrome.alarms.get("update-check").then((a) => {
  if (!a) chrome.alarms.create("update-check", { periodInMinutes: CHECK_EVERY_MS / 60000, delayInMinutes: 1 });
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "update-check") updateCheck(false); // не чаще раза в 12 часов
});
// После перезапуска браузера или расширения ни один сбор и ни одна загрузка уже не идут:
// старые состояния досок убираем, а доски из очереди снова показываем как «В очереди».
// Иначе кнопки и список «Мои доски» навсегда застревали бы на «Ищу пины…».
async function resetJobs() {
  const all = await chrome.storage.local.get(null);
  const queued = new Set((all.pending || []).map((p) => p.job).filter(Boolean));
  const remove = [], set = {};
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(PBD.JOB_PREFIX)) continue;
    if (!queued.has(k.slice(PBD.JOB_PREFIX.length))) remove.push(k);
    else if (!v || v.phase !== PHASE.QUEUED) set[k] = { phase: PHASE.QUEUED, at: Date.now() };
  }
  if (remove.length) await chrome.storage.local.remove(remove);
  if (Object.keys(set).length) await chrome.storage.local.set(set);
  await chrome.storage.local.remove("status");
}

chrome.runtime.onStartup.addListener(() => {
  translateActions();
  updateCheck(false);
  resetJobs();
});

// «Перезагрузить расширение» во вкладке загрузок: после перезапуска открываем её снова
chrome.storage.local.get("reopenDownloader").then(async ({ reopenDownloader }) => {
  if (!reopenDownloader) return;
  await chrome.storage.local.remove("reopenDownloader");
  await resetJobs();
  await openDownloader();
});
const { isPinterestHost, isBoardPath, isProfilePath, boardKey, setJob, PHASE } = PBD;
const PINTEREST_TABS = chrome.runtime.getManifest().host_permissions.filter((p) => p.includes("pinterest."));
const PIN_LINKS = PINTEREST_TABS.map((p) => p.replace(/\/\*$/, "/pin/*"));

// ------------------------------------------------------------ ссылки
async function resolveShort(url) {
  // pin.it/… — короткая ссылка из приложения, ведёт на обычную страницу пина
  const r = await fetch(url, { redirect: "follow", credentials: "omit" });
  return r.url;
}

async function classify(raw) {
  let s = String(raw || "").trim();
  if (!s) throw PBD.failure("error.emptyLink");
  if (/^\d{5,}$/.test(s)) return { pins: [s] }; // просто id пина
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  let u;
  try {
    u = new URL(s);
  } catch {
    throw PBD.failure("error.invalid");
  }
  if (u.hostname === "pin.it") {
    u = new URL(await resolveShort(u.href));
  }
  if (!isPinterestHost(u.hostname)) throw PBD.failure("error.pinterest");
  const parts = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "pin" && parts[1]) {
    // /pin/123/ или /pin/название--123/
    const m = parts[1].match(/(?:^|--)(\d+)$/);
    return { pins: [m ? m[1] : parts[1]] };
  }
  if (isBoardPath(parts)) return { board: u.href };
  if (isProfilePath(parts)) return { profile: parts[0] }; // /<автор>/, /<автор>/_saved/ …
  throw PBD.failure("error.link");
}

// ------------------------------------------------------------ вкладка Pinterest
// Если открытой вкладки Pinterest нет, открываем свою в фоне. Закрываем её не сразу, а когда
// она полминуты не нужна: при «Обновить все» доски идут одна за другой через одну и ту же вкладку.
const TEMP_IDLE_MS = 30000;
let tempCloseTimer = null;
let tabUsers = 0; // сколько сборов идёт сейчас через вкладки Pinterest
const getTempTab = async () => (await chrome.storage.session.get("tempTab")).tempTab || null;
const setTempTab = (id) => chrome.storage.session.set({ tempTab: id });

function waitLoaded(tabId) {
  return new Promise((resolve) => {
    const done = (id, info) => {
      if (id === tabId && info.status === "complete") {
        chrome.tabs.onUpdated.removeListener(done);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(done);
    setTimeout(() => { chrome.tabs.onUpdated.removeListener(done); resolve(); }, 30000);
  });
}

let openingTab = null;
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  if (await getTempTab() === tabId) await setTempTab(null);
});

async function pinterestTab(preferId) {
  if (preferId) {
    try {
      const t = await chrome.tabs.get(preferId);
      if (t.url && isPinterestHost(new URL(t.url).hostname)) return t.id;
    } catch { /* вкладка закрыта */ }
  }
  clearTimeout(tempCloseTimer);
  if (!openingTab) openingTab = openPinterestTab().finally(() => { openingTab = null; });
  return openingTab;
}

async function openPinterestTab() {
  const open = await chrome.tabs.query({ url: PINTEREST_TABS });
  const ready = open.find((t) => t.status === "complete") || open[0];
  if (ready) return ready.id;
  // открытой вкладки Pinterest нет — открываем в фоне и закроем, когда станет не нужна
  const t = await chrome.tabs.create({ url: "https://www.pinterest.com/", active: false });
  await setTempTab(t.id);
  await waitLoaded(t.id);
  return t.id;
}

const inject = (tabId) => chrome.scripting.executeScript({ target: { tabId }, files: ["common.js", "content.js"] });

// Сбор пинов: ответ придёт отдельным сообщением collected или error.
async function startCollect(target, preferTabId, job, key, epoch) {
  const tabId = await pinterestTab(preferTabId);
  tabUsers++;
  try {
    await inject(tabId);
    if (!(await currentCollection(epoch))) {
      releaseTab(tabId);
      return;
    }
    await setStatus({ phase: PHASE.COLLECT, stage: "start", tabId, key });
    await chrome.tabs.sendMessage(tabId, { cmd: "collect", ...target, job, key, epoch });
  } catch (e) {
    releaseTab(tabId);
    throw e;
  }
}

// Доски профиля — для выбора во вкладке загрузок
async function listBoards(user) {
  const tabId = await pinterestTab();
  tabUsers++;
  try {
    await inject(tabId);
    const r = await chrome.tabs.sendMessage(tabId, { cmd: "boards", user });
    if (!r) throw PBD.failure("error.tab");
    return r;
  } finally {
    releaseTab(tabId);
  }
}

// Пины этой доски уже собираются (сбор сообщал о себе недавно) — второй сбор не запускаем:
// иначе два сбора наперебой пишут свой счётчик, а доска встаёт в очередь дважды.
// Так бывает, если обновить вкладку загрузок посреди сбора или нажать кнопку на доске ещё раз.
async function alreadyCollecting(job, key, epoch) {
  if (!job) return false;
  const s = await PBD.getJob(job);
  return !!(s && s.phase === PHASE.COLLECT && s.epoch === epoch && (!key || !s.key || s.key === key)
    && Date.now() - (s.at || 0) < PBD.COLLECT_TIMEOUT_MS);
}

// «Убрать всё» меняет метку для всех последующих сборов, в том числе
// запущенных со страницы Pinterest до появления строки в очереди.
async function currentCollection(epoch) {
  return epoch === (await chrome.storage.local.get("collectEpoch")).collectEpoch;
}

async function download(url, tabId, job, quiet = false, key) {
  const { collectEpoch: epoch } = await chrome.storage.local.get("collectEpoch");
  await setStatus({ phase: PHASE.COLLECT, stage: "start", key });
  try {
    const target = await classify(url);
    if (target.profile) {
      throw PBD.failure("error.profile");
    }
    if (target.board) job = boardKey(target.board); // по нему кнопка на странице доски видит, что происходит
    if (!(await currentCollection(epoch)) || await alreadyCollecting(job, key, epoch)) return job;
    if (job) {
      const q = (await quietJobs()).filter((j) => j !== job);
      if (quiet) q.push(job);
      await chrome.storage.session.set({ quietJobs: q.slice(-500) });
      await setDropped(job, false);
    }
    const ready = await inQueueOrder(async () => {
      if (!(await currentCollection(epoch)) || (key && !(await waitingFor(key)))) return false;
      await setJob(job, { phase: PHASE.COLLECT, stage: "start", key, epoch });
      return true;
    });
    if (!ready) return job;
    await startCollect(target, tabId, job, key, epoch);
  } catch (e) {
    if (!(await currentCollection(epoch)) || (key && !(await waitingFor(key)))) return job;
    await setStatus({ error: PBD.errorState(e) });
    await setJob(job, { phase: PHASE.ERROR, ...PBD.errorState(e) });
  }
  return job;
}

// сбор через вкладку закончился; своя временная вкладка закрывается, когда полминуты никому не нужна
function releaseTab(tabId) {
  tabUsers = Math.max(0, tabUsers - 1);
  if (tabUsers || tabId == null) return;
  clearTimeout(tempCloseTimer);
  tempCloseTimer = setTimeout(async () => {
    const id = await getTempTab();
    if (id !== tabId || tabUsers) return;
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tabUsers || openingTab || await getTempTab() !== id) return;
    await setTempTab(null);
    if (tab && !tab.active && !tab.pinned && !tab.pendingUrl && tab.url === "https://www.pinterest.com/" && !tabUsers) {
      chrome.tabs.remove(id).catch(() => {});
    }
  }, TEMP_IDLE_MS);
}

// ------------------------------------------------------------ очередь
// Очередь (pending) меняют сообщения от разных страниц и вкладок Pinterest. Чтение и запись
// идут строго по одному, иначе одновременные изменения затирали бы друг друга.
let pendingChain = Promise.resolve();
function inQueueOrder(fn) {
  const p = pendingChain.then(fn);
  pendingChain = p.catch(() => {});
  return p;
}

function editPending(fn) {
  return inQueueOrder(async () => {
    const { pending = [] } = await chrome.storage.local.get("pending");
    const changes = {};
    const next = await fn(pending, changes);
    if (next !== false) await chrome.storage.local.set({ ...changes, pending: next || pending });
  });
}

async function waitingFor(key) {
  const { pending = [] } = await chrome.storage.local.get("pending");
  return pending.some((p) => p.key === key && !p.data);
}

// ------------------------------------------------------------ страница загрузки
// Уже открытая вкладка загрузок (любая, если их несколько) или null.
async function findDownloader(exceptTabId = -1) {
  const usable = (t) => t && t.id !== exceptTabId;
  if (chrome.runtime.getContexts) {
    try {
      const ctx = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
      for (const c of ctx) {
        if (!(c.tabId >= 0) || c.tabId === exceptTabId || !String(c.documentUrl || "").startsWith(PAGE)) continue;
        const t = await chrome.tabs.get(c.tabId).catch(() => null);
        if (usable(t)) return t;
      }
      return null; // список точный — запасной способ не нужен
    } catch { /* старый браузер — ниже запасной способ */ }
  }
  const { downloaderTab } = await chrome.storage.session.get("downloaderTab");
  if (downloaderTab) {
    try {
      const t = await chrome.tabs.get(downloaderTab);
      if (usable(t) && t.url && t.url.startsWith(PAGE)) return t;
    } catch { /* вкладку закрыли */ }
  }
  return null;
}

// Открывает вкладку загрузок, только если её ещё нет; focus — переключиться на неё.
async function openDownloader(focus = true, exceptTabId = -1) {
  const t = await findDownloader(exceptTabId);
  if (t) {
    if (focus) {
      await chrome.tabs.update(t.id, { active: true });
      await chrome.windows.update(t.windowId, { focused: true });
    }
    return;
  }
  const created = await chrome.tabs.create({ url: PAGE, active: focus });
  await chrome.storage.session.set({ downloaderTab: created.id });
}

// Ссылки, добавленные из самой вкладки загрузок: по ним не надо на неё переключать.
const quietJobs = async () => (await chrome.storage.session.get("quietJobs")).quietJobs || [];
// Доски, которые убрали из очереди, пока у них собирались пины: собранное выбрасываем.
const droppedJobs = async () => (await chrome.storage.session.get("droppedJobs")).droppedJobs || [];
async function setDropped(job, on) {
  const list = (await droppedJobs()).filter((j) => j !== job);
  if (on) list.push(job);
  await chrome.storage.session.set({ droppedJobs: list.slice(-500) });
}

async function setStatus(status) {
  await chrome.storage.local.set({ status: { ...status, at: Date.now() } });
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { status } = await chrome.storage.local.get("status");
  if (status?.tabId === tabId) await setStatus({ error: PBD.message("error.closed") });
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg.type === "download") {
      const fromPage = !!(sender.url && sender.url.startsWith(PAGE));
      // вкладка загрузок сама просит скачать — Pinterest-вкладкой будет любая, а не она
      const job = await download(msg.url, fromPage ? null : msg.tabId || (sender.tab && sender.tab.id), msg.job,
        fromPage, fromPage ? msg.key : undefined);
      reply({ ok: true, job });
      return;
    } else if (msg.type === "inspect") {
      // что за ссылка: доска, пин или профиль — для поля ссылок во вкладке загрузок
      try {
        const t = await classify(msg.url);
        reply(t.profile ? { kind: "profile", user: t.profile } : t.board ? { kind: "board", url: t.board, job: boardKey(t.board) }
          : { kind: "pin", id: t.pins[0] });
      } catch (e) {
        reply({ error: PBD.errorState(e) });
      }
      return;
    } else if (msg.type === "listBoards") {
      try {
        reply(await listBoards(msg.user));
      } catch (e) {
        reply({ error: PBD.errorState(e) });
      }
      return;
    } else if (msg.type === "stopCollecting") {
      // Одна запись убирает все строки и отменяет сбор даже в других вкладках.
      // Новые ссылки, добавленные после неё, останутся в очереди.
      await inQueueOrder(async () => {
        const all = await chrome.storage.local.get(null);
        const at = Date.now();
        const changes = { collectEpoch: crypto.randomUUID(), status: { done: true, at } };
        if (all.pending?.length) changes.pending = [];
        for (const p of all.pending || []) {
          if (p.job) changes[PBD.jobKey(p.job)] = { phase: PHASE.REMOVED, at };
        }
        for (const [k, v] of Object.entries(all)) {
          if (k.startsWith(PBD.JOB_PREFIX) && v?.phase === PHASE.COLLECT) changes[k] = { phase: PHASE.CANCELLED, at };
        }
        await chrome.storage.local.set(changes);
      });
    } else if (msg.type === "progress") {
      await inQueueOrder(async () => {
        const state = msg.job && await PBD.getJob(msg.job);
        if (msg.key && (state?.phase !== PHASE.COLLECT || state.key !== msg.key)) return;
        if (!(await currentCollection(msg.epoch))) return;
        const progress = msg.state || { text: msg.text };
        await setStatus({ ...progress, phase: PHASE.COLLECT, tabId: sender.tab?.id, key: msg.key });
        await setJob(msg.job, { ...progress, phase: PHASE.COLLECT, key: msg.key, epoch: msg.epoch });
      });
    } else if (msg.type === "error") {
      releaseTab(sender.tab && sender.tab.id);
      await inQueueOrder(async () => {
        if (!(await currentCollection(msg.epoch)) || (msg.key && !(await waitingFor(msg.key)))) return;
        const error = msg.error || { text: msg.text };
        await setStatus({ error });
        await setJob(msg.job, { phase: PHASE.ERROR, ...error });
      });
    } else if (msg.type === "queueLinks") {
      // доски и пины из вкладки загрузок сразу встают в очередь, а пины у них соберутся в свой черёд
      const added = [];
      await editPending((pending, changes) => {
        const have = new Set(pending.map((p) => p.job).filter(Boolean));
        for (const it of msg.items || []) {
          if (!it.url || (it.job && have.has(it.job))) continue;
          if (it.job) have.add(it.job);
          added.push({ key: crypto.randomUUID(), link: it.url, job: it.job || null, title: it.title || it.url });
        }
        for (const p of added) if (p.job) changes[PBD.jobKey(p.job)] = { phase: PHASE.QUEUED, at: Date.now() };
        return added.length ? [...pending, ...added] : false;
      });
      reply({ added: added.length, skipped: (msg.items || []).length - added.length });
      return;
    } else if (msg.type === "collected") {
      releaseTab(sender.tab && sender.tab.id);
      let accepted = false;
      await editPending(async (pending, changes) => {
        if (!(await currentCollection(msg.epoch))) return false;
        // Проверка и заполнение строки идут вместе с удалением через editPending.
        // Старый ответ не должен ни создать строку, ни заполнить новую с тем же адресом.
        if (!msg.key && msg.job && (await droppedJobs()).includes(msg.job)) {
          await setDropped(msg.job, false);
          return false;
        }
        const slot = msg.key ? pending.find((p) => p.key === msg.key && !p.data)
          : msg.job && pending.find((p) => p.job === msg.job);
        if (msg.key && !slot) return false;
        accepted = true;
        const at = Date.now();
        if (msg.job) changes[PBD.jobKey(msg.job)] = { phase: PHASE.QUEUED, found: msg.data.found, gated: !!msg.data.gated, at };
        changes.status = { ...PBD.message("collect.ready", { title: msg.data.title }), done: true, at };
        if (slot) {
          slot.data = msg.data;
          delete slot.link;
        } else {
          pending.push({ key: crypto.randomUUID(), data: msg.data, job: msg.job || null });
        }
      });
      if (!accepted) {
        const { status } = await chrome.storage.local.get("status");
        if (status?.key === msg.key && await currentCollection(msg.epoch)) await setStatus({ done: true });
        return reply({ ok: true });
      }
      // нажали на Pinterest — переходим во вкладку загрузок; добавили из неё самой — никуда не переключаем
      await openDownloader(!(msg.job && (await quietJobs()).includes(msg.job)));
    } else if (msg.type === "reorder") {
      // новый порядок ожидающих загрузок; то, чего нет в списке (текущая или только что
      // добавленная загрузка), остаётся после них
      await editPending((pending) => {
        const pos = new Map(msg.keys.map((k, i) => [k, i]));
        const listed = pending.filter((p) => pos.has(p.key)).sort((a, b) => pos.get(a.key) - pos.get(b.key));
        const next = [...listed, ...pending.filter((p) => !pos.has(p.key))];
        return next.some((p, i) => p !== pending[i]) ? next : false;
      });
    } else if (msg.type === "taken") {
      await editPending(async (pending) => {
        const gone = pending.find((p) => p.key === msg.key);
        if (!gone) return false;
        // убрали доску, у которой пины ещё не собраны: если сбор уже идёт, его итог не нужен
        if (!gone.data && gone.job && msg.dropped) await setDropped(gone.job, true);
        return pending.filter((p) => p.key !== msg.key);
      });
    } else if (msg.type === "open") {
      // «Перейти к ней» из второй вкладки загрузок — к той, что качает, а не к себе же
      await openDownloader(true, msg.other && sender.tab ? sender.tab.id : -1);
    } else if (msg.type === "checkUpdate") {
      reply(await updateCheck(!!msg.force));
      return;
    } else if (msg.type === "installing") {
      // страница загрузок сейчас перезапустит расширение — запомним, чтобы потом сказать «Обновлено»
      await chrome.storage.local.set({ justUpdated: { to: msg.version } });
    }
    reply({ ok: true });
  })().catch((e) => reply({ error: PBD.errorState(e) }));
  return true;
});

// ------------------------------------------------------------ меню правой кнопки
chrome.runtime.onInstalled.addListener(async (details) => {
  await resetJobs();
  // после обновления в один клик открываем вкладку загрузок с сообщением «Обновлено»
  const { justUpdated } = await chrome.storage.local.get("justUpdated");
  if (details.reason === "update" && justUpdated) {
    await openDownloader();
  }
  updateCheck(true);
});

// Меню переживает остановку фонового скрипта. В том числе обновляем его,
// если изменение настроек разбудило этот скрипт.
async function translateActions() {
  await PBD.i18n.ready;
  const { update } = await chrome.storage.local.get("update");
  await refreshBadge(update);
  for (const [id, key] of [["pin-link", "action.pin"], ["pin-page", "action.page"]]) {
    chrome.contextMenus.update(id, { title: t(key) }, () => void chrome.runtime.lastError);
  }
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.settings && ch.settings.oldValue?.language !== ch.settings.newValue?.language) translateActions();
});

chrome.runtime.onInstalled.addListener(async () => {
  await PBD.i18n.ready;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "pin-link",
      title: t("action.pin"),
      contexts: ["link"],
      targetUrlPatterns: PIN_LINKS,
    });
    chrome.contextMenus.create({
      id: "pin-page",
      title: t("action.page"),
      contexts: ["page", "image", "video"],
      documentUrlPatterns: PIN_LINKS,
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url = info.menuItemId === "pin-link" ? info.linkUrl : info.pageUrl;
  download(url, tab && tab.id);
});
