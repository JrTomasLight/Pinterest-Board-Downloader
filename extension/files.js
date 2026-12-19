// Бережём диск и процессор: на медленных и внешних дисках тысячи операций наперегонки загружают всё
// до 100 %, а USB-диск может отключиться. Главное — нумерация от старых к новым (numberPins): уже
// скачанные файлы почти никогда не переименовываются. Плюс запись крупными кусками и общий предел.
const FILE_OPS_PARALLEL = 8; // одновременных переименований и переносов при сверке (копирование — через onDisk)
const DISK_SLOTS = 6;        // одновременных записей на диск (больше 6 файлов сразу и не качается)
const WRITE_CHUNK = 4 << 20; // копим скачанное и пишем кусками до 4 МБ, а не сотнями мелких записей

// Очередь к диску: не больше DISK_SLOTS операций записи сразу, остальные ждут.
// Внутри onDisk не вызывать onDisk — иначе можно ждать самого себя.
let diskBusy = 0;
const diskWait = [];
async function onDisk(fn) {
  if (diskBusy < DISK_SLOTS) diskBusy++;
  else await new Promise((r) => diskWait.push(r));
  try {
    return await fn();
  } finally {
    const next = diskWait.shift();
    if (next) next(); // место переходит следующему
    else diskBusy--;
  }
}

// выполняет fn для каждого элемента, не больше limit одновременно
async function pool(items, limit, fn, signal = activeSignal) {
  let next = 0, failure;
  async function worker() {
    while (!failure && next < items.length) {
      const i = next++;
      try {
        if (signal && signal.aborted) throw new Cancelled();
        await fn(items[i], i, signal);
      } catch (e) {
        failure ||= e || failure("file.error");
      }
    }
  }
  await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw failure;
}

// ------------------------------------------------------------ папка (хранится в IndexedDB)
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("pinboard-dl", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("kv", mode);
      const req = fn(tx.objectStore("kv"));
      open.result.close(); // соединение закроется после завершения транзакции
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = () => reject(tx.error);
    };
  });
}
const loadRoot = () => idb("readonly", (s) => s.get("root"));
const saveRoot = (h) => idb("readwrite", (s) => s.put(h, "root"));
const loadExtDir = () => idb("readonly", (s) => s.get("extDir"));
const saveExtDir = (h) => idb("readwrite", (s) => s.put(h, "extDir"));

let root = null;
let boardRoot = null; // пока идёт сверка и запись, выбор новой папки относится к следующей доске

async function hasPermission(h, ask) {
  const opts = { mode: "readwrite" };
  if ((await h.queryPermission(opts)) === "granted") return true;
  return ask && (await h.requestPermission(opts)) === "granted";
}

// ------------------------------------------------------------ файлы
const dirCache = new Map();
function getDir(path) {
  if (!dirCache.has(path)) {
    dirCache.set(path, (async () => {
      let d = boardRoot || root;
      for (const part of path.split("/").filter(Boolean)) d = await d.getDirectoryHandle(part, { create: true });
      return d;
    })());
  }
  return dirCache.get(path);
}

const I18N = PBD.i18n;
const { t, bind, text: messageText } = I18N;
const { message: msg, failure, errorState } = PBD;
const BOARD_INFO = "board.json";

async function dirIfPresent(parent, name) {
  try {
    return await parent.getDirectoryHandle(name);
  } catch (e) {
    if (e.name !== "NotFoundError") throw e;
    return null;
  }
}

// Переименование/перенос файла. move() есть не во всех версиях браузера — тогда копируем.
// Если move() не сработал несколько раз подряд, дальше сразу копируем, не тратя на него время.
let moveFails = 0;
async function fileIfPresent(dir, name) {
  try {
    return await dir.getFileHandle(name);
  } catch (e) {
    if (e.name !== "NotFoundError") throw e;
    return null;
  }
}

// Размер — только быстрая проверка. Большие видео сравниваем по частям.
async function equalFiles(a, b) {
  if (a.size !== b.size) return false;
  for (let i = 0; i < a.size; i += WRITE_CHUNK) {
    const bytes = async (f) => new Uint8Array(await f.slice(i, i + WRITE_CHUNK).arrayBuffer());
    const x = await bytes(a), y = await bytes(b);
    if (x.some((v, j) => v !== y[j])) return false;
  }
  return true;
}

async function copyChecked(h, dst) {
  const file = await h.getFile();
  const w = await dst.createWritable();
  try {
    await w.write(file);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
  if (!(await equalFiles(await h.getFile(), await dst.getFile()))) {
    throw failure("file.copy", { name: h.name });
  }
}

// Для архива подбираем свободное имя. В остальных случаях чужое назначение не трогаем.
async function moveFile(dir, name, targetDir, newName, unique = false) {
  const h = await dir.getFileHandle(name);
  const base = newName;
  for (let i = 2; ; i++) {
    const dst = await fileIfPresent(targetDir, newName);
    if (!dst) break;
    if (await h.isSameEntry(dst)) return;
    if (!unique) throw failure("file.taken", { name: newName });
    // Если на месте назначения остался пустой файл после сбоя, рабочей
    // копии оставляем исходное имя, чтобы сверка узнала её по id.
    if (i === 2 && !(await dst.getFile()).size && (await h.getFile()).size) {
      await moveFile(targetDir, newName, targetDir, newName + ".empty", true);
      break;
    }
    newName = base.replace(/(\.[^.]+)?$/, " (" + i + ")$1");
  }
  if (h.move && moveFails < 3) {
    try {
      await (targetDir === dir ? h.move(newName) : h.move(targetDir, newName));
      moveFails = 0;
      return;
    } catch {
      moveFails++;
    }
  }
  await onDisk(async () => {
    if (await fileIfPresent(targetDir, newName)) throw failure("file.taken", { name: newName });
    const dst = await targetDir.getFileHandle(newName, { create: true });
    await copyChecked(h, dst);
    await dir.removeEntry(name);
  });
}

async function moveDir(parent, oldName, newName) {
  const h = await parent.getDirectoryHandle(oldName);
  const existing = await dirIfPresent(parent, newName);
  if (existing) {
    if (await h.isSameEntry(existing)) return;
    throw failure("file.exists", { name: newName });
  }
  if (h.move) {
    try {
      await h.move(newName);
      return;
    } catch { /* пробуем копированием */ }
  }
  const target = await parent.getDirectoryHandle(newName, { create: true });
  await mergeContents(h, target);
  await parent.removeEntry(oldName);
}

// Переносим по одному, если браузер не умеет переименовать каталог или уже есть
// обе папки. Удаление без recursive защищает оставшиеся и вновь появившиеся файлы.
async function mergeContents(src, dst) {
  for await (const [name, entry] of src.entries()) {
    checkCancel();
    if (entry.kind === "directory") {
      await mergeContents(entry, await dst.getDirectoryHandle(name, { create: true }));
      await src.removeEntry(name);
    } else await moveFile(src, name, dst, name, true);
  }
}

// Чтение библиотеки и предварительная сверка ничего на диске не меняют.
async function serviceDirs(parent, key, locale = I18N.current) {
  const dirs = [];
  for (const name of new Set([locale.t(key), ...I18N.names(key)])) {
    const dir = await dirIfPresent(parent, name);
    if (dir && !dirs.some((d) => d.name === dir.name)) dirs.push(dir);
  }
  return dirs;
}

async function migrateDir(parent, key, locale) {
  const name = locale.t(key);
  let target = await dirIfPresent(parent, name);
  for (const old of I18N.names(key)) {
    if (old === name) continue;
    const src = await dirIfPresent(parent, old);
    if (!src) continue;
    checkCancel();
    if (!target) {
      await moveDir(parent, old, name);
      target = await parent.getDirectoryHandle(name);
    } else if (!(await src.isSameEntry(target))) {
      await mergeContents(src, target);
      await parent.removeEntry(old);
    }
  }
  return target;
}

// createWritable публикует данные только при close. До этого момента имя может
// остаться пустым после сбоя. Не затираем даже такой файл.
async function writeMedia(dir, name, fill) {
  return navigator.locks.request("pinboard-file:" + name.toLowerCase(), async () => {
    const old = await fileIfPresent(dir, name);
    if (old) {
      if ((await old.getFile()).size) throw failure("file.taken", { name });
      await moveFile(dir, name, dir, name + ".empty", true);
    }
    let w;
    try {
      const h = await dir.getFileHandle(name, { create: true });
      w = await h.createWritable();
      await fill(w);
      checkCancel();
      await onDisk(() => w.close());
    } catch (e) {
      if (w) await w.abort().catch(() => {});
      throw e;
    }
  });
}

async function removeGenerated(dir, name) {
  if (await fileIfPresent(dir, name)) await dir.removeEntry(name);
}

async function writeText(dir, name, text) {
  await navigator.locks.request("pinboard-service:" + name, async () => {
    const blob = new Blob([text]);
    const old = await fileIfPresent(dir, name);
    if (old && await equalFiles(await old.getFile(), blob)) return;
    await onDisk(async () => {
      const fh = old || await dir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(blob);
      await w.close();
    });
  });
}

async function readJson(dir, name) {
  try {
    return JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text());
  } catch {
    return null;
  }
}
