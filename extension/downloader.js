// Страница загрузки: пишет файлы досок прямо в выбранную папку
// (без окна «Сохранить как» на каждый файл).

// Сколько файлов доски качать одновременно — в настройках (от 1 до 6, по умолчанию 6).
// найдено меньше этой доли пинов доски — считаем, что Pinterest показал не все, и ничего не убираем
const PARTIAL_SHARE = 0.8;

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
        if (signal && signal.aborted) throw new Cancelled("отменено");
        await fn(items[i], i, signal);
      } catch (e) {
        failure ||= e || new Error("Ошибка обработки файла");
      }
    }
  }
  await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw failure;
}
const $ = (id) => document.getElementById(id);

// Настройки со вкладки «Настройки». Доска берёт их, когда начинает качаться.
let settings = { ...PBD.DEFAULTS };
PBD.getSettings().then((s) => { settings = s; });
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.settings) settings = PBD.withDefaults(ch.settings.newValue);
});
PBD.watchTheme();

// ------------------------------------------------------------ версия и ссылки
const REPO = "https://github.com/JrTomasLight/Pinterest-Board-Downloader";
const BOOSTY = "https://boosty.to/jrtomaslight";
const VERSION = chrome.runtime.getManifest ? chrome.runtime.getManifest().version : "";
if ($("ver")) {
  $("ver").textContent = VERSION ? "v" + VERSION : "";
  $("verFoot").textContent = VERSION ? `Версия ${VERSION}` : "";
  $("repo").href = REPO;
  $("boosty").href = BOOSTY;
  $("issues").href = REPO + "/issues";
}

// заголовок «Загрузки» над очередью и досками — только когда там что-то есть
function updateEmpty() {
  $("loadsTitle").hidden = $("boards").children.length === 0 && $("queue").hidden;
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

let root = null;
let boardRoot = null; // пока идёт сверка и запись, выбор новой папки относится к следующей доске

async function hasPermission(h, ask) {
  const opts = { mode: "readwrite" };
  if ((await h.queryPermission(opts)) === "granted") return true;
  return ask && (await h.requestPermission(opts)) === "granted";
}

function showNeed(text) {
  $("need").hidden = !text;
  $("needText").textContent = text || "";
}

async function pickFolder() {
  try {
    const h = await window.showDirectoryPicker({ id: "pinboard-dl", mode: "readwrite", startIn: "downloads" });
    await saveRoot(h);
    root = h;
    guidesChecked = false; // новая папка — положить в неё схемы
    $("folderName").textContent = h.name;
    showNeed("");
    if (typeof libraryReset === "function") libraryReset();
    run();
  } catch (e) {
    if (e.name !== "AbortError") alert("Не удалось выбрать папку: " + e.message);
  }
}

async function ensureRoot() {
  if (root && (await hasPermission(root, false))) return true;
  const saved = await loadRoot().catch(() => null);
  if (saved) {
    $("folderName").textContent = saved.name;
    if (await hasPermission(saved, false)) {
      root = saved;
      return true;
    }
    showNeed(`Разрешите расширению сохранять файлы в папку «${saved.name}».`);
    $("grant").onclick = async () => {
      if (await hasPermission(saved, true)) {
        root = saved;
        showNeed("");
        if (typeof libraryReset === "function") libraryReset();
        run();
      }
    };
    $("grant").textContent = "Продолжить";
  } else {
    showNeed("Выберите папку, куда сохранять доски и пины. Это нужно сделать один раз.");
    $("grant").onclick = pickFolder;
    $("grant").textContent = "Выбрать папку";
  }
  return false;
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

const REMOVED_DIR = "_убраны с доски";
const GALLERY_DIR = "_галерея"; // gallery.html, pins.json и board.json
// Файлы пинов доски и каждого раздела — в своей подпапке: так в папке доски нет вперемешку
// тысяч файлов и служебных папок, а сортировка файлов по имени (в т. ч. от Я до А) ничего не прячет.
// До версии 1.6.0 файлы лежали прямо в папке доски — при следующем скачивании они переезжают сюда.
const PINS_DIR = "_пины";

// Пояснения внутри служебных папок: что это за папка и откуда в ней файлы.
// В начале — метка UTF-8 (BOM), чтобы старый Блокнот Windows не показал кириллицу кракозябрами.
const README_TXT = "readme.txt";
const GALLERY_README = `ПАПКА «${GALLERY_DIR}»

Служебная папка расширения Pinterest Board Downloader. Она обновляется при каждом скачивании доски.


ЧТО ВНУТРИ

  gallery.html Доска сеткой, как на Pinterest, вместе с видео: поиск, сортировка, просмотр на весь экран.
               Откройте двойным щелчком — она откроется в браузере, интернет не нужен.
               Если галерея выключена в настройках расширения, этого файла нет.

  pins.json    Список пинов по порядку: номер, id, название, ссылка на пин и имена файлов.

  board.json   Ссылка на доску. По ней доска видна во вкладке «Мои доски» и обновляется кнопкой «Обновить».


ВАЖНО

  - Не переименовывайте и не перемещайте файлы в папке «${PINS_DIR}». По id в имени файла расширение
    узнаёт уже скачанные пины, а gallery.html находит по имени картинки.
  - Эту папку можно удалить: при следующем скачивании доски она появится снова.
    До тех пор доски не будет в списке «Мои доски».
`;
const REMOVED_README = `ПАПКА «${REMOVED_DIR}»

Сюда расширение Pinterest Board Downloader переносит файлы, которых больше нет на доске.
Само оно отсюда ничего не удаляет: что делать с этими файлами, решаете вы.
Папка создаётся вместе с доской, поэтому может быть пустой — это нормально.


КАК СЮДА ПОПАДАЮТ ФАЙЛЫ

  - Пин убрали с доски — вы сами или его удалил автор.
    При следующем скачивании доски его файл переезжает сюда.
  - У одного пина в папке доски оказалось несколько разных файлов.
    Остаётся файл с правильным номером, лишний переезжает сюда. Точные копии расширение удаляет само.


ЕСЛИ ЗДЕСЬ ПИН, КОТОРЫЙ НА ДОСКЕ ЕСТЬ

  - Скорее всего, это лишняя копия. Такие появлялись в версиях до 1.4.0 из-за ошибок при обновлении доски.
    Сам пин лежит в папке «${PINS_DIR}». Перед удалением сравните оба файла с тем же id.
  - Или это копия пина с буквенным id (0481_AYDd1SIdxf….jpg). Версии до 1.7.0 такие пины не узнавали
    и скачивали заново под новыми номерами. Перед удалением сравните файлы с тем же id.
  - Или Pinterest тогда показал не все пины: вы не вошли в аккаунт или мешал VPN.
    Начиная с версии 1.4.1 в таком случае файлы остаются на месте.
    Войдите в аккаунт и скачайте доску ещё раз — недостающие пины скачаются заново.


КАК УЗНАТЬ, ЧТО ЭТО ЗА ПИН

  Имя файла:          <номер пина в момент переноса>_<id пина>.jpg
                      (или просто <id пина>.jpg, если нумерация выключена в настройках)
  Пин на Pinterest:   https://www.pinterest.com/pin/<id пина>/
`;
const writeReadme = (dir, text) => writeText(dir, README_TXT, "\uFEFF" + text.replace(/\n/g, "\r\n"));
const restOf = (stem) => stem.replace(/^\d+_/, ""); // id пина (+ _01 для карусели) без номера позиции
const VIDEO_EXT = /\.(mp4|ts)$/i;

// Ключ пина по имени файла — id пина (+ _01 для карусели), с номером позиции в начале или без него
// (настройка «Нумерация файлов»): 0001_<id>, 0001_<id>_01, <id>, <id>_01. У других файлов — null.
// id бывает не только из цифр: у части пинов он из букв, цифр, «_» и «-» (AUSlgbUocFo84_XuXhYfu6-…).
// known — ключи пинов текущей доски: так узнаются и такие id, и файлы без номера.
// Без known: цифровой id без номера должен быть длинным, чтобы не принять за пин, например, 20240512.jpg,
// а буквенный узнаётся только с номером (0001_<id>, id не короче 10 знаков).
function pinKey(stem, known) {
  if (known) {
    if (known.has(stem)) return stem;
    const m = stem.match(/^\d{4,7}_(.+)$/);
    if (m && known.has(m[1])) return m[1];
  }
  const numeric = stem.match(/^(?:\d{4,7}_)?(\d{9,}(?:_\d{2})?)$/);
  if (numeric) return numeric[1];
  const m = stem.match(/^\d{4,7}_([A-Za-z0-9_-]{10,})$/);
  return m ? m[1] : null;
}
// id пина из ключа: без _01, _02 у файлов карусели
const idOfKey = (key) => key.replace(/_\d{2}$/, "");

// Файлы пинов в папке, сгруппированные по ключу пина: так скачанный пин узнаётся,
// даже если на доске он сдвинулся, а номер в имени поменялся или пропал.
async function existingPinFiles(dir, step, known) {
  const map = new Map(); // ключ -> [имена файлов]
  const swaps = [];
  let seenFiles = 0;
  for await (const [name, h] of dir.entries()) {
    if (++seenFiles % 200 === 0) step(`Сверяю с уже скачанным… просмотрено файлов: ${seenFiles}`);
    if (h.kind !== "file") continue;
    // недописанный временный файл браузера (загрузку прервали) — доски качаются по одной,
    // так что сейчас в эту папку никто не пишет и его можно убрать
    if (name.endsWith(".crswap")) { swaps.push(name); continue; }
    if (!MEDIA_EXT.test(name)) continue;
    const key = pinKey(name.replace(/\.[^.]+$/, ""), known);
    if (!key || !known.has(key) || !(await h.getFile()).size) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(name);
  }
  for (const name of swaps) await dir.removeEntry(name).catch(() => {});
  return map;
}

async function hasDir(parent, name) {
  try {
    await parent.getDirectoryHandle(name);
    return true;
  } catch (e) {
    if (e.name !== "NotFoundError") throw e;
    return false;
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
    throw new Error("Не удалось проверить копию файла " + h.name);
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
    if (!unique) throw new Error("Имя файла уже занято: " + newName);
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
    if (await fileIfPresent(targetDir, newName)) throw new Error("Имя файла уже занято: " + newName);
    const dst = await targetDir.getFileHandle(newName, { create: true });
    await copyChecked(h, dst);
    await dir.removeEntry(name);
  });
}

async function moveDir(parent, oldName, newName) {
  const h = await parent.getDirectoryHandle(oldName);
  if (await hasDir(parent, newName)) {
    if (await h.isSameEntry(await parent.getDirectoryHandle(newName))) return;
    throw new Error("Папка уже существует: " + newName);
  }
  if (h.move) {
    try {
      await h.move(newName);
      return;
    } catch { /* пробуем копированием */ }
  }
  const target = await parent.getDirectoryHandle(newName, { create: true });
  async function copyInto(src, dst) {
    for await (const [name, e] of src.entries()) {
      checkCancel();
      if (e.kind === "directory") {
        await copyInto(e, await dst.getDirectoryHandle(name, { create: true }));
        await src.removeEntry(name);
      } else await moveFile(src, name, dst, name);
    }
  }
  await copyInto(h, target);
  await parent.removeEntry(oldName); // если что-то осталось, браузер сохранит папку и сообщит об ошибке
}

// Разделы тоже нумеруются: если раздел сдвинулся, переименовываем его папку.
async function renumberSections(rootFolder, step = () => {}) {
  if (!rootFolder.subfolders.length) return 0;
  const rootDir = await getDir(rootFolder.path);
  const dirs = [];
  for await (const [name, h] of rootDir.entries()) if (h.kind === "directory") dirs.push(name);
  const wanted = new Set(rootFolder.subfolders.map((s) => s.dir));
  const title = (d) => d.replace(/^\d+ /, "");
  let moved = 0;
  for (const s of rootFolder.subfolders) {
    if (dirs.includes(s.dir)) continue;
    // s.alt — то же название с другой заменой спецсимволов (поменяли настройку)
    const old = dirs.find((d) => !wanted.has(d) && /^\d+ /.test(d) &&
      (title(d) === title(s.dir) || (s.alt && title(d) === title(s.alt))));
    if (!old) continue;
    if (!(await sectionDir(await rootDir.getDirectoryHandle(old)))) continue;
    step(`Переименовываю папку раздела «${old}» → «${s.dir}»…`);
    await moveDir(rootDir, old, s.dir);
    dirs.splice(dirs.indexOf(old), 1, s.dir);
    moved++;
  }
  return moved;
}

// Ищем видео во всех папках до выбора обложки.
function suitable(files, m) {
  if (m.kind !== "video" && m.kind !== "hls") return files;
  return files.filter((f) => VIDEO_EXT.test(f.name));
}

// У HLS без .ts сначала ищем mp4. Если его нет, повторно используем
// обложку, в том числе когда её сохранили в режиме «Только обложку».
function useExistingCover(m, name) {
  if (m.kind === "hls" && m.noTs && name && !VIDEO_EXT.test(name)) m.existingCover = name;
}

// «Отдельные пины»: ничего не переименовываем и не убираем.
async function syncSingles(folder, dir, stats) {
  // имя файла: «<название> - <id>» или «<id>» (+ _01 у карусели); id бывает и буквенным
  const tail = (stem) => (stem.includes(" - ") ? stem.slice(stem.lastIndexOf(" - ") + 3) : stem);
  const have = new Map();
  for await (const [name, h] of dir.entries()) {
    if (h.kind !== "file") continue;
    if (name.endsWith(".crswap")) { await dir.removeEntry(name).catch(() => {}); continue; }
    if (!MEDIA_EXT.test(name) || !(await h.getFile()).size) continue;
    const key = tail(name.replace(/\.[^.]+$/, ""));
    if (!have.has(key)) have.set(key, []);
    have.get(key).push(h);
  }
  const jobs = [];
  for (const pin of folder.pins) {
    pin.files = pin.media.map(() => null);
    pin.media.forEach((m, k) => {
      if (m.skip) return;
      stats.total++;
      const key = tail(m.stem);
      const files = have.get(key) || [];
      const [match] = suitable(files, m);
      if (!match) useExistingCover(m, files[0]?.name);
      if (match) {
        pin.files[k] = match.name;
        stats.done++;
      } else {
        jobs.push({ dir, pin, k, m });
      }
    });
  }
  return jobs;
}

// Номер в имени файла идёт от старых пинов к новым: самый старый пин папки — 0001, новый пин получает
// следующий номер. Pinterest показывает доску от новых к старым и новые пины добавляет наверх, поэтому
// новые пины просто продолжают нумерацию, а уже скачанные файлы не переименовываются. Чтобы в папке
// было как на доске (сначала новые), её сортируют по имени от Я до А.
// Номер уже скачанного файла сохраняется, пока не нарушает порядок; если пин удалили — в номерах
// остаётся пропуск, это нормально. Переименовываются только пины, которые на доске переставили.
// Настройка «Порядок номеров» = «Как на доске» (order "board"): 0001 — самый новый пин; тот же расчёт,
// только в порядке доски, — и новые пины наверху сдвигают номера всех остальных.
// Настройка «Оставлять пропуски в номерах» выключена (gaps false): номера всегда подряд 1, 2, 3…
// pins — в порядке доски (от новых к старым); mine(dir) — файл лежит в папке этих пинов;
// выставляет pin.n и m.stem.
function numberPins(pins, mine, have, order = "old", gaps = true) {
  const list = order === "board" ? pins.slice() : pins.slice().reverse(); // в порядке номеров
  const n = list.length;
  // номер уже скачанного файла пина в этой папке (0 — файла нет или он без номера)
  const old = list.map((pin) => {
    for (const m of pin.media) {
      const f = (have.get(m.key) || []).find((x) => mine(x.dir));
      if (!f) continue;
      const stem = f.name.replace(/\.[^.]+$/, "");
      return stem !== m.key && stem.endsWith("_" + m.key) ? +stem.slice(0, -m.key.length - 1) || 0 : 0;
    }
    return 0;
  });
  // Какие номера можно оставить: самая длинная цепочка, где номера растут и между соседними
  // хватает места для пинов посередине (old - позиция не убывает, и перед первым есть место).
  const tails = [];
  const prev = new Array(n).fill(-1);
  const slack = (p) => old[p] - p;
  for (let p = 0; p < n; p++) {
    if (!old[p] || slack(p) < 1) continue;
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (slack(tails[mid]) <= slack(p)) lo = mid + 1;
      else hi = mid;
    }
    prev[p] = lo ? tails[lo - 1] : -1;
    tails[lo] = p;
  }
  const keep = new Set();
  for (let p = tails.length ? tails[tails.length - 1] : -1; p >= 0; p = prev[p]) keep.add(p);
  const stable = [];
  let last = 0;
  for (let p = 0; p < n; p++) stable.push((last = keep.has(p) ? old[p] : last + 1));
  // Сплошная нумерация 1, 2, 3… — если она переименует не больше файлов или прежние номера почти
  // все не годятся (папку скачали прежней версией, где 0001 был у самого нового пина).
  const fresh = list.map((_, p) => p + 1);
  const renamed = (nums) => nums.filter((x, p) => old[p] && old[p] !== x).length;
  const numbered = old.filter(Boolean).length;
  const nums = gaps && renamed(stable) < renamed(fresh) && keep.size * 2 >= numbered ? stable : fresh;
  const width = Math.max(4, String(n ? nums[n - 1] : 0).length);
  list.forEach((pin, p) => {
    pin.n = nums[p];
    for (const m of pin.media) m.stem = `${String(nums[p]).padStart(width, "0")}_${m.key}`;
  });
}

async function previousPins(dir) {
  const gallery = await hasDir(dir, GALLERY_DIR) && await dir.getDirectoryHandle(GALLERY_DIR);
  const pins = (gallery && await readJson(gallery, "pins.json")) || await readJson(dir, "pins.json");
  return Array.isArray(pins) ? pins : [];
}

async function sectionDir(dir) {
  return await hasDir(dir, PINS_DIR) || (await previousPins(dir)).length > 0;
}

function rememberKeys(pins, known) {
  for (const p of pins) {
    if (!p.id || !Array.isArray(p.files)) continue;
    const id = String(p.id);
    known.add(id);
    for (const name of p.files) {
      if (typeof name !== "string" || !MEDIA_EXT.test(name)) continue;
      const stem = name.replace(/\.[^.]+$/, "");
      const key = stem.startsWith(id + "_") ? stem : restOf(stem);
      if (key.startsWith(id + "_") && /^\d{2,}$/.test(key.slice(id.length + 1))) known.add(key);
    }
  }
}

// Сверяет папки доски с текущей доской и возвращает список того, что нужно скачать.
// Файлы пина ищутся во всех папках доски: в корне и в папках разделов (если качается вся доска,
// то и в папках прежних разделов). Так пин, перешедший в другой раздел, и файлы после смены настроек
// «Разделы доски» и «Нумерация файлов» переезжают и переименовываются, а не скачиваются заново.
// Файлы пинов, которых на доске больше нет, уходят в «_убраны с доски» той папки, где лежали.
// keepMissing — Pinterest показал не все пины доски: такие файлы оставляем на месте
// (скорее всего, пины с доски никуда не делись).
async function syncBoard(board, stats, step = () => {}, keepMissing = false) {
  const folders = board.folders.filter((f) => !f.skip);
  if (!folders.length) return [];
  if (folders[0].single) return syncSingles(folders[0], await getDir(folders[0].path), stats);

  const places = new Map(); // путь -> папка (доски, раздела или прежнего раздела)
  for (const f of folders) {
    const dir = await getDir(f.path);
    for (const other of places.values()) {
      if (await dir.isSameEntry(other)) throw new Error("У двух разделов одна папка: " + f.path);
    }
    places.set(f.path, dir);
  }
  if (!board.folders[0].skip) {
    const rootDir = await getDir(board.root);
    for await (const [name, h] of rootDir.entries()) {
      const path = `${board.root}/${name}`;
      if (h.kind !== "directory" || !/^\d+ /.test(name) || places.has(path) || !(await sectionDir(h))) continue;
      let same = false;
      for (const dir of places.values()) if (await dir.isSameEntry(h)) { same = true; break; }
      if (!same) places.set(path, h);
    }
  }
  board.leftovers = [...places.keys()].filter((p) => !folders.some((f) => f.path === p));

  // Файлы пинов ищутся и в «_пины», и прямо в папке (так лежали до версии 1.6.0 — оттуда переезжают).
  // owner — папка, к которой относится место: в её «_убраны с доски» уходят лишние файлы.
  const owner = new Map(); // папка с файлами -> папка доски или раздела
  const pinDirs = new Map(); // путь папки -> её «_пины»
  for (const [path, dir] of places) {
    owner.set(dir, dir);
    const current = folders.some((f) => f.path === path);
    let pd = null;
    if (current) pd = await dir.getDirectoryHandle(PINS_DIR, { create: true });
    else if (await hasDir(dir, PINS_DIR)) pd = await dir.getDirectoryHandle(PINS_DIR);
    if (!pd) continue;
    owner.set(pd, dir);
    pinDirs.set(path, pd);
  }

  // ключи пинов этой доски — по ним узнаются файлы с буквенными id и файлы без номера
  const known = new Set();
  for (const f of folders) for (const pin of f.pins) for (const m of pin.media) known.add(m.key || restOf(m.stem));
  const oldOrder = new Map();
  for (const [path, dir] of places) {
    const pins = await previousPins(dir);
    rememberKeys(pins, known);
    // В старом board.json порядка нет. В pins.json пины всегда в порядке доски.
    if (pins.length > 1 && pins[0].n && pins.at(-1).n) {
      oldOrder.set(path, pins[0].n < pins.at(-1).n ? "board" : "old");
    }
  }
  board.known = known;

  const have = new Map(); // ключ пина -> [{ dir, name }]
  for (const dir of owner.keys()) {
    for (const [key, names] of await existingPinFiles(dir, step, known)) {
      if (!have.has(key)) have.set(key, []);
      for (const name of names) have.get(key).push({ dir, name });
    }
  }

  // Один пин в списке дважды (Pinterest повторил его при подгрузке, или доску собрала прежняя версия):
  // иначе второй экземпляр получил бы свой номер и скачивался бы отдельной копией при каждом обновлении.
  const pinIds = new Set();
  for (const folder of folders) {
    folder.pins = folder.pins.filter((p) => !pinIds.has(p.id) && pinIds.add(p.id));
  }

  const jobs = [];
  const renames = [];
  for (const folder of folders) {
    const dir = pinDirs.get(folder.path);
    // номер сохраняется только у файлов, которые уже лежат в «_пины» этой папки: остальные всё равно
    // переезжают, и им можно бесплатно дать номер по порядку
    if (board.numbering && !keepMissing) {
      const changed = oldOrder.has(folder.path) && oldOrder.get(folder.path) !== board.order;
      numberPins(folder.pins, (d) => d === dir, have, board.order, board.gaps && !changed);
    }
    let last = 0;
    if (board.numbering && keepMissing) {
      for (const files of have.values()) for (const f of files) {
        const match = f.name.match(/^(\d{4,7})_/);
        if (match) last = Math.max(last, +match[1]);
      }
    }
    for (const pin of folder.pins) {
      pin.files = pin.media.map(() => null);
      if (pin.incomplete) continue;
      if (keepMissing && board.numbering) {
        pin.n = ++last;
        for (const m of pin.media) m.stem = String(last).padStart(4, "0") + "_" + m.key;
      }
      pin.media.forEach((m, k) => {
        const key = m.key || restOf(m.stem);
        const found = have.get(key);
        have.delete(key);
        if (m.skip && !found) return; // видео не качаются (настройка «Видео»)
        stats.total++;
        if (!found) {
          jobs.push({ dir, pin, k, m });
          return;
        }
        if (keepMissing) {
          stats.done++;
          return;
        }
        const candidates = suitable(found, m);
        const fallback = !candidates.length && m.kind === "hls" && m.noTs;
        if (!candidates.length && !fallback) {
          // Обложку оставляем до следующей сверки: тогда она попадёт в архив.
          jobs.push({ dir, pin, k, m });
          return;
        }
        const options = fallback ? found : candidates;
        const here = options.filter((f) => f.dir === dir);
        const keep = here.find((f) => f.name.startsWith(m.stem + ".")) || here[0] || options[0];
        const target = m.stem + keep.name.slice(keep.name.lastIndexOf("."));
        renames.push({ keep, dir, target, extra: found.filter((f) => f !== keep) });
        if (fallback) {
          useExistingCover(m, target);
          jobs.push({ dir, pin, k, m });
          return;
        }
        pin.files[k] = target;
        stats.done++;
      });
    }
  }

  // своя «_убраны с доски» у каждой папки; создаётся один раз, даже если в неё переносят сразу несколько файлов
  const removedDirs = new Map();
  const openRemoved = (from) => {
    const dir = owner.get(from) || from; // из «_пины» — в «_убраны с доски» папки доски или раздела
    if (!removedDirs.has(dir)) {
      removedDirs.set(dir, (async () => {
        const d = await dir.getDirectoryHandle(REMOVED_DIR, { create: true });
        await writeReadme(d, REMOVED_README);
        return d;
      })());
    }
    return removedDirs.get(dir);
  };

  // Каждый перенос и переименование виден в прогрессе — на большой доске их могут быть тысячи.
  // Делаем их по несколько сразу: файлы разных пинов друг другу не мешают.
  // Лишние файлы того же пина (например, после двух сверок наперегонки): точная копия оставленного
  // файла удаляется, а отличающийся файл убирается вместе с пинами, которых больше нет на доске.
  const missing = [...have.values()].flat();
  const away = keepMissing ? [] : missing;
  if (keepMissing) stats.kept += missing.length;
  await pool(renames.filter((r) => r.extra.length), FILE_OPS_PARALLEL, async (r, _, signal) => {
    const keep = await r.keep.dir.getFileHandle(r.keep.name);
    for (const extra of r.extra) {
      if (signal?.aborted) throw new Cancelled("отменено");
      const h = await extra.dir.getFileHandle(extra.name);
      if (await h.isSameEntry(keep)) continue;
      if (await equalFiles(await keep.getFile(), await h.getFile())) {
        await extra.dir.removeEntry(extra.name);
        stats.dupes++;
      } else {
        away.push(extra);
      }
    }
    step(`Убираю повторяющиеся файлы пинов: удалено ${stats.dupes}`);
  });
  let n = 0;
  // Из корня и «_пины» могут прийти одинаковые имена. Выбираем их по очереди.
  for (const f of away) {
    checkCancel();
    await moveFile(f.dir, f.name, await openRemoved(f.dir), f.name, true);
    stats.removed++;
    step(`Убираю файлы пинов, которых больше нет на доске: ${++n} из ${away.length}`);
  }
  // На Windows имена двух разных пинов могут отличаться только регистром.
  const moves = renames.filter((r) => r.keep.dir !== r.dir || r.keep.name !== r.target);
  let m = 0;
  await pool(moves, FILE_OPS_PARALLEL, async (r) => {
    await navigator.locks.request("pinboard-file:" + r.target.toLowerCase(), async () => {
      checkCancel();
      const dst = await fileIfPresent(r.dir, r.target);
      if (dst && !(await dst.getFile()).size) await moveFile(r.dir, r.target, r.dir, r.target + ".empty", true);
      await moveFile(r.keep.dir, r.keep.name, r.dir, r.target);
    });
    stats.renamed++;
    step(`Переименовываю и переношу файлы: ${++m} из ${moves.length}`);
  });
  return jobs;
}

// Папка прежнего раздела, из которой всё разъехалось по другим папкам: если в ней остались только
// служебные файлы расширения, она больше не нужна. Всё остальное (ваши файлы, убранные пины) не трогаем.
async function removeLeftover(path) {
  const i = path.lastIndexOf("/");
  const parent = await getDir(path.slice(0, i));
  const name = path.slice(i + 1);
  const dir = await parent.getDirectoryHandle(name);
  // Не удаляем дерево целиком: внутри могут оказаться пользовательские файлы.
  const service = new Map([
    [PINS_DIR, []],
    [GALLERY_DIR, [README_TXT, GALLERY_HTML, "index.html", "pins.json", BOARD_INFO]],
    [REMOVED_DIR, [README_TXT]],
  ]);
  const files = [], dirs = [];
  for await (const [sub, h] of dir.entries()) {
    if (h.kind !== "directory" || !service.has(sub)) return;
    dirs.push(sub);
    for await (const [n, file] of h.entries()) {
      if (file.kind !== "file" || !service.get(sub).includes(n)) return;
      files.push([h, n]);
    }
  }
  for (const [h, n] of files) await removeGenerated(h, n);
  for (const sub of dirs) await dir.removeEntry(sub);
  await parent.removeEntry(name);
  dirCache.delete(path);
}

// Без ограничений по времени один зависший ответ сервера останавливает всю очередь.
const CONNECT_TIMEOUT = 30000; // ждём начала ответа
const STALL_TIMEOUT = 45000;   // ждём следующего куска данных
const HEAD_TIMEOUT = 15000;
const ATTEMPTS = 3;

class Stalled extends Error {}
class Cancelled extends Error {}

// Сигнал отмены текущей доски: доски качаются по одной, поэтому хватает одного.
let activeSignal = null;
const checkCancel = () => {
  if (activeSignal && activeSignal.aborted) throw new Cancelled("отменено");
};
const withCancel = (signal) => (activeSignal ? AbortSignal.any([signal, activeSignal]) : signal);

const sleep = async (ms) => {
  await new Promise((r) => {
    const signal = activeSignal;
    const finish = () => {
      clearTimeout(t);
      if (signal) signal.removeEventListener("abort", finish);
      r();
    };
    const t = setTimeout(finish, ms);
    if (signal) signal.addEventListener("abort", finish, { once: true });
  });
  checkCancel();
};

// Читает тело ответа по кускам; если данные перестали идти — обрывает запрос.
async function readBody(resp, onChunk) {
  const reader = resp.body.getReader();
  let timer;
  try {
    while (true) {
      const stall = new Promise((_, reject) => {
        timer = setTimeout(() => {
          resp._ctrl.abort();
          reject(new Stalled("сервер перестал отвечать"));
        }, STALL_TIMEOUT);
      });
      let res;
      try {
        res = await Promise.race([reader.read(), stall]);
      } catch (e) {
        checkCancel();
        throw e;
      }
      const { done, value } = res;
      clearTimeout(timer);
      if (done) return;
      await onChunk(value);
    }
  } finally {
    clearTimeout(timer);
    try { reader.releaseLock(); } catch { /* поток уже закрыт */ }
  }
}

async function readAll(resp) {
  const parts = [];
  await readBody(resp, (c) => parts.push(c));
  return new Blob(parts);
}

// createWritable публикует данные только при close. До этого момента имя может
// остаться пустым после сбоя. Не затираем даже такой файл.
async function writeMedia(dir, name, fill) {
  return navigator.locks.request("pinboard-file:" + name.toLowerCase(), async () => {
    const old = await fileIfPresent(dir, name);
    if (old) {
      if ((await old.getFile()).size) throw new Error("Имя файла уже занято: " + name);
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

async function writeResponse(dir, name, resp) {
  let received = false;
  await writeMedia(dir, name, async (w) => {
    let parts = [], size = 0;
    const flush = async () => {
      if (!size) return;
      received = true;
      const blob = new Blob(parts);
      parts = [];
      size = 0;
      await onDisk(() => w.write(blob));
    };
    await readBody(resp, async (chunk) => {
      parts.push(chunk);
      size += chunk.byteLength;
      if (size >= WRITE_CHUNK) await flush();
    });
    await flush();
    if (!received) throw new Error("Сервер вернул пустой файл");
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

class HttpError extends Error {}

async function get(url) {
  let last;
  for (let i = 0; i < ATTEMPTS; i++) {
    checkCancel();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CONNECT_TIMEOUT);
    try {
      const r = await fetch(url, { signal: withCancel(ctrl.signal) });
      clearTimeout(timer);
      if (r.ok) {
        r._ctrl = ctrl; // чтобы оборвать загрузку, если данные перестанут идти
        return r;
      }
      last = new HttpError(`HTTP ${r.status}`);
      if (r.status === 403 || r.status === 404) break;
    } catch (e) {
      clearTimeout(timer);
      checkCancel();
      last = e.name === "AbortError" ? new Stalled("сервер не отвечает") : e;
    }
    await sleep(1500 * (i + 1));
  }
  throw last;
}

async function head(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HEAD_TIMEOUT);
  try {
    return (await fetch(url, { method: "HEAD", signal: withCancel(ctrl.signal) })).ok;
  } catch {
    checkCancel();
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function extOf(url, kind) {
  const m = new URL(url).pathname.toLowerCase().match(/\.(jpe?g|png|gif|webp|mp4)$/);
  return m ? "." + m[1] : kind === "image" ? ".jpg" : ".mp4";
}

async function saveHls(dir, m) {
  const stem = m.stem;
  let url = m.url;
  const base = url.split("?")[0];
  const mark = "hls-cover:" + base;
  if (m.existingCover && await idb("readonly", (s) => s.get(mark))) return m.existingCover;
  for (const guess of [
    base.replace("/hls/", "/expMp4/").replace(".m3u8", "_720w.mp4"),
    base.replace("/hls/", "/720p/").replace(".m3u8", ".mp4"),
  ]) {
    if (guess !== base && (await head(guess))) {
      await writeResponse(dir, stem + ".mp4", await get(guess));
      return stem + ".mp4";
    }
  }
  // склейка в .ts выключена в настройках — сохраняем обложку видео
  if (m.noTs) {
    let name = m.existingCover;
    if (!name) {
      if (!m.cover) throw new Error("у видео есть только поток HLS, а склейка в .ts выключена в настройках");
      name = stem + extOf(m.cover, "image");
      await writeResponse(dir, name, await get(m.cover));
    }
    await idb("readwrite", (s) => s.put(true, mark)).catch(() => {});
    return name;
  }
  // запасной вариант — склеиваем поток в .ts (открывается в VLC и большинстве плееров)
  const text = async (u) => (await readAll(await get(u))).text();
  let playlist = await text(url);
  if (playlist.includes("#EXT-X-STREAM-INF")) {
    let best = null, bw = -1;
    const lines = playlist.split(/\r?\n/);
    lines.forEach((l, i) => {
      const m = l.match(/^#EXT-X-STREAM-INF:.*BANDWIDTH=(\d+)/);
      if (m && lines[i + 1] && +m[1] > bw) { bw = +m[1]; best = new URL(lines[i + 1], url).href; }
    });
    url = best;
    playlist = await text(url);
  }
  const segs = playlist.split(/\r?\n/).filter((l) => l && !l.startsWith("#")).map((l) => new URL(l, url).href);
  const name = stem + ".ts";
  if (!segs.length) throw new Error("Пустой список фрагментов видео");
  await writeMedia(dir, name, async (w) => {
    for (const s of segs) {
      checkCancel();
      const seg = await readAll(await get(s));
      if (!seg.size) throw new Error("Пустой фрагмент видео");
      await onDisk(() => w.write(seg));
    }
  });
  return name;
}

async function saveMedia(dir, m) {
  if (m.kind === "hls") return saveHls(dir, m);
  let resp;
  try {
    resp = await get(m.url);
  } catch (e) {
    // оригинала картинки иногда нет — берём 736px
    if (e instanceof HttpError && m.kind === "image" && m.url.includes("/originals/")) {
      resp = await get(m.url.replace("/originals/", "/736x/"));
    } else {
      throw e;
    }
  }
  const name = m.stem + extOf(m.url, m.kind);
  await writeResponse(dir, name, resp);
  return name;
}

// Если загрузка оборвалась посередине (сервер замолчал, пропала сеть) — начинаем файл заново.
// На 403/404 повторять бессмысленно: файла на сервере нет.
async function saveWithRetry(dir, m) {
  for (let i = 1; ; i++) {
    try {
      return await saveMedia(dir, m);
    } catch (e) {
      if (e instanceof HttpError || e instanceof Cancelled || i >= ATTEMPTS) throw e;
      await sleep(3000 * i);
    }
  }
}

// ------------------------------------------------------------ gallery.html
// _галерея/gallery.html — доска сеткой, как на Pinterest: поиск, сортировка, фильтр «картинки / видео»,
// размер плиток и просмотр на весь экран. Один файл без интернета и без внешних библиотек:
// данные пинов вписаны в страницу, картинки берутся из соседней папки «_пины».
const GALLERY_HTML = "gallery.html";

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const GALLERY_CSS = `
:root{--bg:#fbfaf8;--fg:#1f2328;--mut:#6b7280;--card:#fff;--line:#e5e7eb;--chip:#f1f2f4;--acc:#e60023}
@media(prefers-color-scheme:dark){:root{--bg:#121212;--fg:#ececec;--mut:#9ca3af;--card:#1d1d1d;--line:#2c2c2c;--chip:#262626}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.4 "Segoe UI",system-ui,sans-serif}
a{color:inherit}
header{padding:28px 28px 8px}
.back{display:inline-block;margin-bottom:10px;color:var(--mut);text-decoration:none}
.back:hover{color:var(--fg)}
h1{margin:0;font-size:30px;line-height:1.15}
.meta{margin-top:6px;color:var(--mut)}
.meta a{color:var(--acc);text-decoration:none;font-weight:600}
.secs{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.secs a{background:var(--chip);border-radius:999px;padding:6px 14px;text-decoration:none;font-weight:600}
.secs a:hover{background:var(--line)}
.tabs{display:flex;flex-wrap:wrap;gap:6px;margin-top:16px}
.tabs button{border:1px solid var(--line);background:var(--card);color:var(--fg);font:inherit;font-weight:600;padding:8px 16px;border-radius:999px;cursor:pointer}
.tabs button.on{background:var(--acc);border-color:var(--acc);color:#fff}
.tabs button span{opacity:.75;font-weight:400;margin-left:6px}
.note{margin:14px 28px 0;padding:10px 14px;border-radius:12px;background:var(--chip);color:var(--mut);display:none}
.bar{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:12px 28px;
  background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
.bar input[type=search]{flex:1 1 260px;min-width:200px;height:40px;border:1px solid var(--line);border-radius:999px;
  padding:0 16px;background:var(--card);color:var(--fg);font:inherit}
.bar input[type=search]:focus{outline:2px solid var(--acc);outline-offset:-1px}
.bar select{height:40px;border:1px solid var(--line);border-radius:999px;padding:0 12px;background:var(--card);color:var(--fg);font:inherit}
.seg{display:flex;background:var(--chip);border-radius:999px;padding:3px}
.seg button{border:0;background:none;color:var(--fg);font:inherit;padding:7px 14px;border-radius:999px;cursor:pointer}
.seg button.on{background:var(--fg);color:var(--bg)}
.size{display:flex;align-items:center;gap:6px;color:var(--mut)}
.count{color:var(--mut);margin-left:auto}
main{padding:18px 28px 40px}
.grid{display:flex;gap:14px;align-items:flex-start}
.col{flex:1;min-width:0}
.c{position:relative;display:block;margin:0 0 14px;cursor:zoom-in}
.c .m{position:relative;border-radius:16px;overflow:hidden;background:var(--chip);min-height:90px}
.c img,.c video{display:block;width:100%;height:auto}
.c:hover .m::after{content:"";position:absolute;inset:0;background:#0002}
.n{position:absolute;left:8px;top:8px;background:#000a;color:#fff;font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px}
.k{position:absolute;right:8px;top:8px;background:#000a;color:#fff;font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px}
.play{position:absolute;left:50%;top:50%;width:46px;height:46px;margin:-23px 0 0 -23px;border-radius:50%;background:#fffd;pointer-events:none}
.play::after{content:"";position:absolute;left:18px;top:14px;border:9px solid transparent;border-left:14px solid #111;border-right:0}
.c p{margin:6px 4px 0;font-weight:600;font-size:13px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.empty{display:none;text-align:center;color:var(--mut);padding:60px 0;font-size:16px}
.lb{position:fixed;inset:0;z-index:20;display:none;background:#000e;color:#fff}
.lb.open{display:flex;flex-direction:column}
.lb .stage{flex:1;display:flex;align-items:center;justify-content:center;min-height:0;padding:16px 70px}
.lb .stage img,.lb .stage video{max-width:100%;max-height:100%;object-fit:contain;border-radius:10px}
.lb .nav{position:absolute;top:50%;width:52px;height:52px;margin-top:-26px;border:0;border-radius:50%;background:#fff2;color:#fff;font-size:26px;cursor:pointer}
.lb .nav:hover{background:#fff4}
.lb .prev{left:14px}.lb .next{right:14px}
.lb .x{position:absolute;right:14px;top:14px;width:44px;height:44px;border:0;border-radius:50%;background:#fff2;color:#fff;font-size:22px;cursor:pointer}
.lb .info{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;padding:12px 24px 18px;background:#0008}
.lb .info b{font-size:15px}
.lb .info a{background:var(--acc);color:#fff;text-decoration:none;font-weight:600;padding:7px 14px;border-radius:999px}
.lb .info a.f{background:#fff2}
.lb .thumbs{display:flex;gap:6px}
.lb .thumbs img,.lb .thumbs span{width:44px;height:44px;object-fit:cover;border-radius:8px;opacity:.55;cursor:pointer;background:#fff2}
.lb .thumbs .on{opacity:1;outline:2px solid #fff}
`;

// Код страницы — обычная строка: в нём нет ни обратных кавычек, ни подстановок.
const GALLERY_JS = `
(function () {
  var D = JSON.parse(document.getElementById("data").textContent);
  var grid = document.getElementById("grid"), q = document.getElementById("q"), sort = document.getElementById("sort");
  var count = document.getElementById("count"), empty = document.getElementById("empty");
  var size = document.getElementById("size");
  var kind = "all", shown = [], cur = 0, part = 0, S = D.sets[0];
  var isVid = function (f) { return /\\.(mp4|ts)$/i.test(f); };
  var src = function (p, f) { return p.dir + encodeURI(f).replace(/#/g, "%23"); };
  var norm = function (s) { return String(s || "").toLowerCase().replace(/ё/g, "е"); };

  D.sets.forEach(function (set) { set.pins.forEach(function (p, i) {
    p.i = i;
    p.dir = set.dir;
    p.vid = p.f.some(isVid);
    p.s = norm(p.t + " " + p.id + " " + p.n);
    var a = document.createElement("div");
    a.className = "c";
    var m = document.createElement("div");
    m.className = "m";
    var f = p.f[0], el;
    if (isVid(f)) {
      el = document.createElement("video");
      el.src = src(p, f); el.muted = true; el.preload = "metadata"; el.playsInline = true;
      var pl = document.createElement("span"); pl.className = "play"; m.append(el, pl);
    } else {
      el = document.createElement("img");
      el.src = src(p, f); el.loading = "lazy"; el.alt = p.t || ""; m.append(el);
    }
    if (p.n) { var n = document.createElement("span"); n.className = "n"; n.textContent = p.n; m.append(n); }
    if (p.f.length > 1) { var k = document.createElement("span"); k.className = "k"; k.textContent = "1/" + p.f.length; m.append(k); }
    a.append(m);
    if (p.t) { var t = document.createElement("p"); t.textContent = p.t; a.append(t); }
    a.addEventListener("click", function () { open(shown.indexOf(p)); });
    p.el = a;
  }); });

  // вкладки «На доске» / «Убраны с доски»
  var tabs = document.getElementById("tabs"), note = document.getElementById("note");
  if (D.sets.length > 1) {
    D.sets.forEach(function (set) {
      var b = document.createElement("button");
      b.textContent = set.label;
      var c = document.createElement("span"); c.textContent = set.pins.length; b.append(c);
      if (set === S) b.className = "on";
      b.addEventListener("click", function () {
        S = set;
        tabs.querySelectorAll("button").forEach(function (x) { x.classList.toggle("on", x === b); });
        note.textContent = set.note || "";
        note.style.display = set.note ? "block" : "none";
        apply();
      });
      tabs.append(b);
    });
  }

  // Раскладка по строкам, как на Pinterest: пины по порядку встают в колонки слева направо.
  function layout() {
    var n = Math.max(1, Math.floor((grid.clientWidth + 14) / (+size.value + 14)));
    var cols = [];
    for (var i = 0; i < n; i++) { var c = document.createElement("div"); c.className = "col"; cols.push(c); }
    shown.forEach(function (p, i) { cols[i % n].append(p.el); });
    grid.replaceChildren.apply(grid, cols);
  }
  var lastW = 0;
  window.addEventListener("resize", function () { if (grid.clientWidth !== lastW) { lastW = grid.clientWidth; layout(); } });

  function apply() {
    var words = norm(q.value).split(/\\s+/).filter(Boolean);
    var list = S.pins.filter(function (p) {
      if (kind === "img" && p.vid) return false;
      if (kind === "vid" && !p.vid) return false;
      return words.every(function (w) { return p.s.indexOf(w) >= 0; });
    });
    if (sort.value === "old") list.reverse();
    else if (sort.value === "title") list.sort(function (a, b) {
      if (!a.t !== !b.t) return a.t ? -1 : 1;
      return a.t.localeCompare(b.t, "ru") || a.i - b.i;
    });
    shown = list;
    layout();
    count.textContent = list.length === S.pins.length ? "Пинов: " + list.length : "Найдено: " + list.length + " из " + S.pins.length;
    empty.style.display = list.length ? "none" : "block";
    try { localStorage.setItem("pbd-gallery", JSON.stringify({ sort: sort.value, col: document.getElementById("size").value })); } catch (e) {}
  }

  try {
    var saved = JSON.parse(localStorage.getItem("pbd-gallery") || "{}");
    if (saved.sort) sort.value = saved.sort;
    if (saved.col) document.getElementById("size").value = saved.col;
  } catch (e) {}
  size.addEventListener("input", apply);
  q.addEventListener("input", apply);
  sort.addEventListener("change", apply);
  document.querySelectorAll(".seg button").forEach(function (b) {
    b.addEventListener("click", function () {
      document.querySelectorAll(".seg button").forEach(function (x) { x.classList.toggle("on", x === b); });
      kind = b.dataset.k; apply();
    });
  });

  // просмотр на весь экран
  var lb = document.getElementById("lb"), stage = lb.querySelector(".stage"), info = lb.querySelector(".info");
  function show() {
    var p = shown[cur], f = p.f[part], el;
    if (isVid(f)) { el = document.createElement("video"); el.controls = true; el.autoplay = true; el.loop = true; }
    else { el = document.createElement("img"); el.alt = p.t || ""; }
    el.src = src(p, f);
    stage.replaceChildren(el);
    info.replaceChildren();
    var b = document.createElement("b"); b.textContent = [p.n ? "№ " + p.n : "", p.t].filter(Boolean).join(" · ") || "id " + p.id; info.append(b);
    if (p.f.length > 1) {
      var th = document.createElement("div"); th.className = "thumbs";
      p.f.forEach(function (g, j) {
        var t = document.createElement(isVid(g) ? "span" : "img");
        if (!isVid(g)) t.src = src(p, g);
        if (j === part) t.className = "on";
        t.addEventListener("click", function () { part = j; show(); });
        th.append(t);
      });
      info.append(th);
    }
    var a = document.createElement("a"); a.href = p.link; a.target = "_blank"; a.rel = "noopener"; a.textContent = "Открыть на Pinterest";
    var o = document.createElement("a"); o.href = src(p, f); o.target = "_blank"; o.className = "f"; o.textContent = "Открыть файл";
    info.append(a, o);
  }
  function open(i) { if (i < 0) return; cur = i; part = 0; lb.classList.add("open"); document.body.style.overflow = "hidden"; show(); }
  function close() { lb.classList.remove("open"); stage.replaceChildren(); document.body.style.overflow = ""; }
  function go(d) { if (!shown.length) return; cur = (cur + d + shown.length) % shown.length; part = 0; show(); }
  lb.querySelector(".prev").addEventListener("click", function (e) { e.stopPropagation(); go(-1); });
  lb.querySelector(".next").addEventListener("click", function (e) { e.stopPropagation(); go(1); });
  lb.querySelector(".x").addEventListener("click", close);
  stage.addEventListener("click", function (e) { if (e.target === stage) close(); });
  document.addEventListener("keydown", function (e) {
    if (!lb.classList.contains("open")) {
      if (e.key === "/" && document.activeElement !== q) { e.preventDefault(); q.focus(); }
      return;
    }
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") go(-1);
    else if (e.key === "ArrowRight") go(1);
  });

  apply();
})();
`;

// Страница галереи. view: { title, user, url, parentHref, subfolders, sortFirst, sortSecond,
//   sets: [{ label, note, dir (адрес папки с файлами относительно _галерея), pins: [{ n, id, t, link, f: [файлы] }] }] }.
// Наборов два у доски с убранными пинами: «На доске» и «Убраны с доски» — переключаются вкладками.
function galleryHtml(view) {
  const sets = view.sets.filter((set, i) => i === 0 || set.pins.length);
  const data = JSON.stringify({ sets }).replace(/</g, "\\u003c");
  const secs = (view.subfolders || []).map((s) =>
    `<a href="../${esc(encodeURIComponent(s.dir))}/${GALLERY_DIR}/${GALLERY_HTML}">${esc(s.name)}</a>`).join("");
  const date = new Date().toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
  const meta = [view.user ? esc(view.user) : "", `пинов: ${sets[0].pins.length}`, `обновлено ${date}`,
    view.url ? `<a href="${esc(view.url)}" target="_blank" rel="noopener">Открыть на Pinterest</a>` : ""].filter(Boolean).join(" · ");
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(view.title)}</title><style>${GALLERY_CSS}</style>
<header>${view.parentHref ? `<a class="back" href="${esc(view.parentHref)}">← Вся доска</a><br>` : ""}<h1>${esc(view.title)}</h1>
<div class="meta">${meta}</div>${secs ? `<nav class="secs">${secs}</nav>` : ""}<div class="tabs" id="tabs"></div></header>
<div class="bar">
<input type="search" id="q" placeholder="Поиск по названию, номеру или id пина" autocomplete="off">
<select id="sort" title="Порядок"><option value="board">${esc(view.sortFirst || "Как на доске — новые сверху")}</option><option value="old">${esc(view.sortSecond || "Сначала старые")}</option><option value="title">По названию</option></select>
<div class="seg"><button class="on" data-k="all">Все</button><button data-k="img">Картинки</button><button data-k="vid">Видео</button></div>
<label class="size" title="Размер плиток">▦ <input type="range" id="size" min="140" max="420" step="20" value="236"></label>
<span class="count" id="count"></span>
</div>
<p class="note" id="note"></p>
<main><div class="grid" id="grid"></div><div class="empty" id="empty">Ничего не найдено</div></main>
<div class="lb" id="lb"><div class="stage"></div><button class="nav prev" aria-label="Предыдущий">‹</button><button class="nav next" aria-label="Следующий">›</button><button class="x" aria-label="Закрыть">✕</button><div class="info"></div></div>
<script type="application/json" id="data">${data}</script>
<script>${GALLERY_JS}</script>
</html>`;
}

const MEDIA_EXT = /\.(jpe?g|png|gif|webp|mp4|ts)$/i;
const pinLink = (id) => `https://www.pinterest.com/pin/${id}/`;

// Файлы пинов, лежащие в папке (без списка с Pinterest), — пинами для галереи: файлы одного пина
// (карусель _01, _02) вместе. parse(stem) → { id, n, t } или null; newest — сначала свежие файлы.
async function pinsFromDir(dir, parse, newest) {
  const byId = new Map();
  for await (const [name, h] of dir.entries()) {
    if (h.kind !== "file" || !MEDIA_EXT.test(name) || !(await h.getFile()).size) continue;
    const info = parse(name.replace(/\.[^.]+$/, ""));
    if (!info) continue;
    let p = byId.get(info.id);
    if (!p) {
      p = { n: info.n || "", id: info.id, t: info.t || "", link: pinLink(info.id), f: [], time: 0 };
      byId.set(info.id, p);
    }
    p.f.push(name);
    if (newest) p.time = Math.max(p.time, (await h.getFile()).lastModified);
  }
  const pins = [...byId.values()];
  for (const p of pins) p.f.sort();
  if (newest) pins.sort((a, b) => b.time - a.time);
  else pins.sort((a, b) => (+b.n || 0) - (+a.n || 0) || (a.id < b.id ? 1 : -1));
  for (const p of pins) delete p.time;
  return pins;
}

// «_убраны с доски»: 0001_<id>.jpg, <id>.jpg, …_01 у карусели
const parseRemoved = (stem, known) => {
  stem = stem.replace(/ \(\d+\)$/, "");
  const key = pinKey(stem, known) || (/^[\w-]{10,}$/.test(stem) ? stem : null);
  if (!key) return null;
  const id = idOfKey(key);
  const m = stem.match(/^(\d+)_/);
  return { id, n: m && stem !== key ? +m[1] : "" };
};
// «Отдельные пины»: <название пина> - <id>.jpg или <id>.jpg, …_01 у карусели
const parseSingle = (stem) => {
  const m = stem.match(/^(?:(.*) - )?([A-Za-z0-9_-]{6,}?)(?:_\d{2})?$/);
  return m ? { id: m[2], t: m[1] || "" } : null;
};

const REMOVED_NOTE = "Пины, которых больше нет на доске. Расширение их не удаляет — решите сами, нужны ли они.";

async function removedPins(dir, known) {
  try {
    return await pinsFromDir(await dir.getDirectoryHandle(REMOVED_DIR), (stem) => parseRemoved(stem, known), false);
  } catch {
    return [];
  }
}

// Галерея папки «Отдельные пины»: всё, что в ней лежит, сначала скачанное последним.
async function writeSinglesGallery(path, enabled) {
  const dir = await getDir(path);
  const gallery = await dir.getDirectoryHandle(GALLERY_DIR, { create: true });
  if (!enabled) {
    await removeGenerated(gallery, GALLERY_HTML);
    return;
  }
  const pins = await pinsFromDir(dir, parseSingle, true);
  await writeText(gallery, GALLERY_HTML, galleryHtml({
    title: "Отдельные пины", sortFirst: "Сначала скачанные последними", sortSecond: "Сначала скачанные первыми",
    sets: [{ label: "Пины", dir: "../", pins }],
  }));
}

// ------------------------------------------------------------ интерфейс доски
function boardView(board, onCancel) {
  const el = document.createElement("section");
  el.className = "card board";
  el.innerHTML = `<div class="head"><h2></h2><span class="kind"></span><button class="cancel" type="button">Отменить</button></div>` +
    `<div class="bar"><i></i></div><div class="row"><span class="st"></span><span class="er"></span></div>`;
  el.querySelector("h2").textContent = board.title;
  const single = board.folders[0] && board.folders[0].single;
  const sections = board.folders.length - 1;
  el.querySelector(".kind").textContent = single ? (board.found > 1 ? "Пины" : "Пин")
    : sections > 0 ? `Доска · разделов: ${sections}` : "Доска";
  const cancelBtn = el.querySelector(".cancel");
  cancelBtn.addEventListener("click", () => {
    cancelBtn.disabled = true;
    cancelBtn.textContent = "Отменяю…";
    onCancel();
  });
  if (board.expected && board.found < board.expected * PARTIAL_SHARE) {
    const w = document.createElement("p");
    w.className = "warn";
    w.textContent = `Найдено только ${board.found} из ${board.expected} пинов — ` +
      (board.gated ? "похоже, вы не вошли в аккаунт Pinterest. " : "возможно, мешал VPN или Pinterest отвечал с ошибками. ") +
      `Уже скачанные файлы остальных пинов остаются на месте, а не переносятся в «${REMOVED_DIR}». ` +
      "Войдите в аккаунт и скачайте доску ещё раз.";
    el.append(w);
  }
  const noteEl = document.createElement("p");
  noteEl.className = "note";
  el.append(noteEl);
  const details = document.createElement("details");
  details.hidden = true;
  details.innerHTML = "<summary>Что не скачалось</summary>";
  const hint = document.createElement("p");
  hint.className = "note";
  hint.textContent = "Если не скачалось много файлов, мешать может VPN, прокси или другой способ обхода блокировок — " +
    "попробуйте отключить его или добавить Pinterest в исключения и скачать доску ещё раз: уже скачанное пропустится.";
  details.append(hint);
  el.append(details);
  $("boards").prepend(el);
  updateEmpty();
  const st = el.querySelector(".st");
  return {
    status(text) {
      st.textContent = text;
    },
    note(text) {
      noteEl.textContent = text;
    },
    update(done, total, failed) {
      el.querySelector(".bar i").style.width = (total ? ((done + failed) / total) * 100 : 100) + "%";
      st.textContent = `Скачиваю… ${done} из ${total}`;
      el.querySelector(".er").textContent = failed ? `ошибок: ${failed}` : "";
    },
    finish(text, cls) {
      cancelBtn.remove();
      st.textContent = text;
      st.className = "st " + cls;
      el.classList.add("is-" + cls);
    },
    error(text) {
      details.hidden = false;
      const row = document.createElement("div");
      row.textContent = text;
      details.append(row);
    },
  };
}

// Применяет настройки к собранной доске (копии: строка очереди остаётся как была).
// Решается здесь, а не при сборе пинов: доску могли собрать заранее, а настройки поменять потом.
function applySettings(board, s) {
  board = structuredClone(board);
  const folders = board.folders;
  const video = (m) => {
    if (m.kind !== "video" && m.kind !== "hls") return;
    if (s.video === "skip") m.skip = true;
    else if (s.video === "cover") {
      if (m.cover) Object.assign(m, { kind: "image", url: m.cover });
      else {
        m.skip = true;
        board.noCover = (board.noCover || 0) + 1;
      }
    } else if (m.kind === "hls" && !s.hlsTs) m.noTs = true;
  };
  if (!folders[0] || folders[0].single) {
    for (const pin of folders[0] ? folders[0].pins : []) {
      for (const m of pin.media) {
        if (s.prettyNames && m.stemPretty) m.stem = m.stemPretty;
        video(m);
      }
    }
    return board;
  }

  // имена папок: запрещённые символы на «_» или на похожие; alt — другой вариант, чтобы найти и
  // переименовать папку, скачанную до смены настройки
  const pick = (plain, pretty) => (s.prettyNames && pretty ? pretty : plain);
  const rootName = pick(board.root, board.rootPretty);
  board.rootAlt = rootName === board.root ? board.rootPretty : board.root;
  board.root = rootName;
  for (const sf of folders[0].subfolders) {
    const d = pick(sf.dir, sf.dirPretty);
    sf.alt = d === sf.dir ? sf.dirPretty : sf.dir;
    sf.dir = d;
  }
  folders.forEach((f, i) => {
    if (i === 0) f.path = rootName;
    else if (f.dir) f.path = `${rootName}/${pick(f.dir, f.dirPretty)}`;
  });

  // разделы одной папкой: сначала пины разделов, потом остальные — как на странице доски,
  // и сплошная нумерация. Если скачивается один раздел, он, как обычно, в своей папке.
  if (s.sections === "flat" && !board.section && folders.length > 1) {
    const all = [...folders.slice(1), folders[0]].flatMap((f) => f.pins);
    const width = Math.max(4, String(all.length).length);
    all.forEach((pin, i) => {
      pin.n = i + 1;
      for (const m of pin.media) m.stem = `${String(i + 1).padStart(width, "0")}_${restOf(m.stem)}`;
    });
    folders[0].pins = all;
    folders[0].subfolders = [];
    board.folders = [folders[0]];
  }

  // номера файлов выставляет syncBoard (numberPins): от старых пинов к новым, сохраняя уже скачанные
  board.numbering = !!s.numbering;
  board.order = s.order;
  board.gaps = s.gaps !== false;
  for (const f of board.folders) {
    for (const pin of f.pins) {
      for (const m of pin.media) {
        m.key = restOf(m.stem);
        if (!s.numbering) m.stem = m.key;
        video(m);
      }
    }
  }
  return board;
}

async function boardInfo(name) {
  if (!name || !(await hasDir(boardRoot, name))) return null;
  const dir = await boardRoot.getDirectoryHandle(name);
  if (!(await hasDir(dir, GALLERY_DIR))) return null;
  const h = await fileIfPresent(await dir.getDirectoryHandle(GALLERY_DIR), BOARD_INFO);
  return h ? JSON.parse(await (await h.getFile()).text()) : null;
}

function changeRoot(board, name) {
  for (const f of board.folders) f.path = name + f.path.slice(board.root.length);
  board.root = name;
}

// До любого переименования проверяем обе папки: после замены спецсимволов
// разные названия у одного автора могут совпасть.
async function prepareRoot(board) {
  let info = await boardInfo(board.root);
  const conflict = (v) => v && v.id && String(v.id) !== String(board.id);
  if (conflict(info)) {
    changeRoot(board, board.root + " (" + board.id + ")");
    info = await boardInfo(board.root);
    if (conflict(info)) throw new Error("Папка принадлежит другой доске: " + board.root);
  }
  if (board.rootAlt && board.rootAlt !== board.root && !(await hasDir(boardRoot, board.root))) {
    const alt = await boardInfo(board.rootAlt);
    if (alt && alt.id && !conflict(alt)) {
      board.renameFrom = board.rootAlt;
      info = alt;
    }
  }
  board.previous = info;
  const section = board.section && info && ((info.sections || [info]).find((s) => s.section === board.section));
  const order = (section || info)?.order;
  if (order && order !== board.order) board.gaps = false;
  if (board.section && !board.expected) {
    const path = board.folders[1].path.split("/").pop();
    const base = await boardRoot.getDirectoryHandle(board.renameFrom || board.root, { create: true });
    let previous = path;
    if (!(await hasDir(base, previous))) {
      const title = path.replace(/^\d+ /, "");
      for await (const [name, h] of base.entries()) {
        if (h.kind === "directory" && /^\d+ /.test(name) && name.replace(/^\d+ /, "") === title) {
          previous = name;
          break;
        }
      }
    }
    const pins = await hasDir(base, previous) ? await previousPins(await base.getDirectoryHandle(previous)) : [];
    board.expected = Math.max(section?.found || 0, pins.length);
  }
}

async function downloadBoard(board, view) {
  const s = settings;
  board = applySettings(board, s);
  const signal = activeSignal || new AbortController().signal;
  view.status("Сверяю с уже скачанным…");
  dirCache.clear(); // папки разделов могли переименоваться
  const stats = { total: 0, done: 0, renamed: 0, removed: 0, dupes: 0, kept: 0 };
  // Pinterest отдал заметно меньше пинов, чем на доске (не вошли в аккаунт, мешал VPN, сбой сайта)
  if (!board.folders[0].single) await prepareRoot(board);
  const incomplete = board.folders.flatMap((f) => f.pins).filter((p) => p.incomplete);
  const partial = incomplete.length > 0 || !!(board.expected && board.found < board.expected * PARTIAL_SHARE);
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
  if (partial) notes.push("Данные неполные. Добавляем только новые файлы, номера и галерею сохраняем");
  if (incomplete.length) notes.push("не удалось уточнить состав пинов: " + incomplete.length);
  if (board.noCover) notes.push("пропущено видео без обложки: " + board.noCover);
  for (const p of incomplete) view.error(p.link + " — не удалось уточнить состав пина");
  if (stats.done) notes.push(`уже было: ${stats.done}`);
  if (stats.renamed) notes.push(`переименовано и перенесено: ${stats.renamed}`);
  if (stats.removed) notes.push(`убрано в «${REMOVED_DIR}»: ${stats.removed}`);
  if (stats.dupes) notes.push(`удалено одинаковых копий: ${stats.dupes}`);
  if (stats.kept) notes.push(`оставлено на месте (Pinterest показал не все пины): ${stats.kept}`);
  if (jobs.length) notes.push(`к скачиванию: ${jobs.length}`);
  view.note(notes.join(", "));
  view.update(done, total, failed);

  await pool(jobs, PBD.withDefaults(s).parallel, async (j) => {
    try {
      const name = await saveWithRetry(j.dir, j.m);
      j.pin.files[j.k] = name;
      done++;
      if (name !== j.m.existingCover) fresh++;
    } catch (e) {
      if (signal.aborted) throw new Cancelled("отменено");
      failed++;
      view.error(`${j.pin.link} — ${e.message || e}`);
    }
    view.update(done, total, failed);
  }, signal);
  checkCancel();
  const result = { done, total, failed, fresh, partial, skipped: !total && !!board.folders[0].single };
  if (partial) return result;
  view.status("Пишу галерею…");

  for (const path of board.leftovers || []) {
    try { await removeLeftover(path); } catch { /* остаётся как есть */ }
  }
  for (const folder of board.folders) {
    if (folder.skip) continue;
    if (folder.single) {
      await writeSinglesGallery(folder.path, s.gallery).catch(() => {}); // галерея — не повод считать загрузку неудачной
      continue;
    }
    const dir = await getDir(folder.path);
    const gallery = await dir.getDirectoryHandle(GALLERY_DIR, { create: true });
    await writeReadme(gallery, GALLERY_README);
    await writeReadme(await dir.getDirectoryHandle(REMOVED_DIR, { create: true }), REMOVED_README);
    // у раздела — ссылка «← Вся доска», если вся доска тоже скачана
    const parent = folder !== board.folders[0] && !board.folders[0].skip ? `../../${GALLERY_DIR}/${GALLERY_HTML}` : "";
    if (s.gallery) {
      const pins = folder.pins.map((p) => ({ n: p.n, id: p.id, t: p.title || "", link: p.link, f: p.files.filter(Boolean) }))
        .filter((p) => p.f.length);
      await writeText(gallery, GALLERY_HTML, galleryHtml({
        title: folder.title, user: board.user, url: board.url, parentHref: parent, subfolders: folder.subfolders,
        sets: [
          { label: "На доске", dir: `../${encodeURI(PINS_DIR)}/`, pins },
          { label: "Убраны с доски", note: REMOVED_NOTE, dir: `../${encodeURI(REMOVED_DIR)}/`, pins: await removedPins(dir, board.known) },
        ],
      }));
    }
    else await removeGenerated(gallery, GALLERY_HTML);
    const list = folder.pins.map((p) => ({ n: p.n, id: p.id, title: p.title, link: p.link, files: p.files.filter(Boolean) }));
    await writeText(gallery, "pins.json", JSON.stringify(list, null, 1));
  }
  await saveBoardInfo(board, { done, total, failed });
  return result;
}

// _галерея/board.json: ссылка на доску — по ней доску можно обновить из списка «Мои доски».
// Если скачивался один раздел, а доска уже записана целиком, запись не трогаем.
async function saveBoardInfo(board, r) {
  if (!board.url || (board.folders[0] && board.folders[0].single)) return;
  const gallery = await (await getDir(board.root)).getDirectoryHandle(GALLERY_DIR, { create: true });
  const prev = board.previous;
  if (board.section && prev && !prev.section) return;
  const info = {
    url: board.url, id: board.id, title: board.title, user: board.user, section: board.section || null,
    files: r.done, total: r.total, failed: r.failed, updatedAt: Date.now(), order: board.order, found: board.found,
  };
  if (board.section) {
    const sections = prev ? prev.sections || [prev] : [];
    info.sections = [...sections.filter((s) => s.section !== board.section), { ...info }];
  }
  await writeText(gallery, BOARD_INFO, JSON.stringify(info, null, 1));
}

const BOARD_INFO = "board.json";
async function readJson(dir, name) {
  try {
    return JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text());
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ состояние для кнопки на странице доски
// Кнопка «Скачать доску» на Pinterest читает job:<адрес доски> и показывает этап и прогресс.
function setJob(job, state) {
  if (!job) return Promise.resolve();
  return chrome.storage.local.set({ ["job:" + job]: { ...state, at: Date.now() } }).catch(() => {});
}

// оборачивает вид доски: всё, что показывается здесь, коротко уходит и на кнопку (не чаще 3 раз в секунду)
function reportingView(view, job) {
  if (!job) return view;
  let last = 0, timer = null, latest = null;
  const flush = () => {
    timer = null;
    last = Date.now();
    setJob(job, latest);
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
      push({ phase: "sync", text }, true);
    },
    update(done, total, failed) {
      view.update(done, total, failed);
      push({ phase: "download", done, total, failed }, done + failed >= total);
    },
    final(state) {
      clearTimeout(timer);
      timer = null;
      setJob(job, state);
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
  if (items.length === 1) {
    const [x] = items;
    if (x.error) notify(`Не удалось скачать «${x.data.title}»`, x.error);
    else notifyResult(x.data, x.r);
    return;
  }
  const ok = items.filter((x) => x.r);
  const bad = items.filter((x) => x.error || x.r.failed || x.r.partial).length;
  const fresh = ok.reduce((n, x) => n + x.r.fresh, 0);
  const nothing = ok.filter((x) => !x.r.fresh && !x.r.failed).length;
  const parts = [`Новых файлов: ${fresh}.`];
  if (nothing) parts.push(`Без новых пинов: ${nothing}.`);
  if (bad) parts.push(`С ошибками: ${bad} — подробности во вкладке загрузок.`);
  notify(bad ? `Загрузка закончена, с ошибками: ${bad} из ${items.length}` : `Готово, скачано загрузок: ${items.length}`,
    parts.join(" "));
}

function notifyResult(data, r) {
  const single = data.single;
  if (r.skipped) return notify(data.title, "Пин пропущен согласно настройкам.");
  if (r.partial) return notify(data.title, "Данные неполные. Добавлено файлов: " + r.fresh);
  const name = single ? data.title : `Доска «${data.title}»`;
  if (r.failed) notify(`${name} скачана с ошибками`, `Скачано ${r.done} из ${r.total}, не скачалось: ${r.failed}. Подробности — во вкладке загрузок.`);
  else if (!r.fresh && r.total) notify(`${name}: новых пинов нет`, `Всё уже было в папке (файлов: ${r.total}).`);
  else notify(single ? `${name} — скачано` : `${name} успешно скачана`, `Новых файлов: ${r.fresh}, всего в папке: ${r.done}.`);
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
  if (!reply?.ok) alert("Не удалось остановить загрузки. Повторите отмену.");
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
const COLLECT_SILENCE_MS = 4 * 60 * 1000;
function waitFilled(key, job) {
  const started = Date.now();
  return new Promise((resolve) => {
    const finish = (v) => {
      chrome.storage.onChanged.removeListener(onChange);
      clearInterval(watchdog);
      collecting.delete(key);
      resolve(v);
    };
    const watchdog = setInterval(async () => {
      const s = (await chrome.storage.local.get("job:" + job))["job:" + job];
      if (Date.now() - Math.max(started, (s && s.at) || 0) > COLLECT_SILENCE_MS) {
        finish("Pinterest долго не отвечает. Обновите вкладку Pinterest (F5) и добавьте ссылку ещё раз.");
      }
    }, 20000);
    const check = async () => {
      const got = await chrome.storage.local.get(["pending", "job:" + job]);
      const p = (got.pending || []).find((x) => x.key === key);
      if (!p) return finish("removed");
      if (p.data) return finish("ok");
      const s = got["job:" + job];
      if (s && s.phase === "error") finish(s.text || "Ошибка");
    };
    const onChange = (ch, area) => {
      if (area === "local" && (ch.pending || ch["job:" + job])) check();
    };
    chrome.storage.onChanged.addListener(onChange);
    check();
  });
}

// Пока качается доска, пины PREFETCH ближайших досок очереди собираются заранее. Не больше:
// сбор — это сотни запросов к Pinterest (на частые он отвечает «подождите»), а собранные
// пины всей длинной очереди заняли бы много места и успели бы устареть.
const PREFETCH = 2;
async function prefetch() {
  if (!ownQueue || !currentCtrl) return; // только пока эта вкладка качает доску
  const { pending = [] } = await chrome.storage.local.get("pending");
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
    row.querySelector(".qnum").textContent = i + 1;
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
  st.textContent = s && s.phase === "collect" ? (s.text || "Ищу пины…").replace(/^.*?: /, "") : "";
  st.title = st.textContent;
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== "local") return;
  for (const [k, v] of Object.entries(ch)) {
    if (!k.startsWith("job:")) continue;
    const row = $("queue").querySelector(`.qrow[data-job="${CSS.escape(k.slice(4))}"]`);
    if (row) paintQueueRow(row, v.newValue);
  }
});

async function renderQueue() {
  if (dragging) {
    renderLater = true;
    return;
  }
  const { pending = [] } = await chrome.storage.local.get("pending");
  const jobKeys = pending.filter((p) => !p.data && p.job).map((p) => "job:" + p.job);
  const got = jobKeys.length ? await chrome.storage.local.get(jobKeys) : {};
  const jobStates = Object.fromEntries(Object.entries(got).map(([k, v]) => [k.slice(4), v]));
  // доска, у которой сейчас собираются пины, ещё видна в очереди — её тоже можно убрать
  const waiting = pending.filter((p) => !seen.has(p.key) || (p.key === currentKey && !p.data));
  const box = $("queue");
  box.innerHTML = "";
  box.hidden = !waiting.length;
  updateEmpty();
  if (!waiting.length) return;
  const h = document.createElement("h3");
  h.textContent = `В очереди: ${waiting.length}`;
  if (waiting.length > 1) {
    const tip = document.createElement("small");
    tip.textContent = "Порядок можно менять, перетаскивая мышью";
    h.append(tip);
    const all = document.createElement("button");
    all.type = "button";
    all.className = "qall";
    all.textContent = "Убрать всё";
    all.title = "Убрать всё из очереди и остановить текущую загрузку";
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
    row.querySelector(".qnum").textContent = i + 1;
    row.querySelector(".qname").textContent = p.data ? p.data.title : p.title;
    if (p.job) row.dataset.job = p.job;
    if (p.key === currentKey) row.draggable = false; // уже идёт
    paintQueueRow(row, jobStates[p.job]);
    const rm = document.createElement("button");
    rm.type = "button";
    rm.textContent = "Убрать";
    rm.draggable = false;
    rm.addEventListener("click", async () => {
      rm.disabled = true;
      seen.add(p.key);
      await setJob(p.job, { phase: "removed" });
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
// или схемы поменялись (GUIDE_VERSION поднять вместе с картинками в extension/guide/).
// Если человек их удалил, до следующей смены схем они не возвращаются.
const GUIDE_VERSION = 2;
const GUIDES = [
  ["guide/1-folder.png", "Как пользоваться 1 — что лежит в этой папке.png"],
  ["guide/2-settings.png", "Как пользоваться 2 — что меняют настройки.png"],
  ["guide/3-update.png", "Как пользоваться 3 — что будет при обновлении доски.png"],
];
let guidesChecked = false;
async function writeGuides() {
  if (guidesChecked || !root) return;
  guidesChecked = true;
  const dir = root;
  await navigator.locks.request("pinboard-guides", async () => {
    const marks = await idb("readonly", (s) => s.get("guides")) || [];
    for (const mark of marks) if (mark.version === GUIDE_VERSION && await dir.isSameEntry(mark.dir)) return;
    for (const [src, name] of GUIDES) {
      const blob = await (await fetch(chrome.runtime.getURL(src))).blob();
      await writeText(dir, name, blob);
    }
    const current = marks.filter((m) => m.version === GUIDE_VERSION);
    current.push({ dir, version: GUIDE_VERSION });
    await idb("readwrite", (s) => s.put(current, "guides"));
  });
}

async function run() {
  if (running) return;
  running = true; // ставим сразу: пока ждём папку, могут прийти новые доски
  if (!(await ensureRoot())) {
    running = false;
    // доски ждут, пока выберут папку, — пусть кнопка на странице доски об этом скажет
    const { pending = [] } = await chrome.storage.local.get("pending");
    for (const p of pending) if (!seen.has(p.key)) await setJob(p.job, { phase: "folder" });
    return;
  }
  writeGuides().catch(() => {}); // подсказки — не повод мешать загрузкам
  try {
    // пока ждать нечего, очередь не занимаем — иначе другие вкладки зря решат, что она занята
    if (await hasWork()) await withQueueLock(processQueue);
  } finally {
    running = false;
    renderQueue();
    flushNotify();
  }
}

async function hasWork() {
  const { pending = [] } = await chrome.storage.local.get("pending");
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
      $("otherTake").textContent = "После текущей доски…";
    }
  };
  await navigator.locks.request(QUEUE_LOCK, async () => {
    clearTimeout(timer);
    $("other").hidden = true;
    $("otherTake").textContent = "Качать здесь";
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
    const { pending = [] } = await chrome.storage.local.get("pending");
    if (before !== stops) continue;
    let item = pending.find((p) => !seen.has(p.key));
    if (!item) break;
    seen.add(item.key);
    if (!item.data) { // пины ещё не собраны — собираем сейчас
      currentKey = item.key;
      renderQueue();
      startCollecting(item);
      const res = await waitFilled(item.key, item.job);
      currentKey = null;
      if (res === "removed") continue;
      if (res !== "ok") {
        const isPin = !!(item.job && /^(link|pin):/.test(item.job));
        const view = boardView({ title: item.title, folders: [{ single: isPin }] }, () => {});
        view.finish("Не удалось собрать пины", "failed");
        view.error(`${item.link} — ${res}`);
        finished.push({ data: { title: item.title }, error: res });
        await setJob(item.job, { phase: "error", text: res });
        // если сбор всё же закончится позже, его итог не нужен — иначе доска встанет в очередь второй раз
        await chrome.runtime.sendMessage({ type: "taken", key: item.key, dropped: true });
        continue;
      }
      const now = (await chrome.storage.local.get("pending")).pending || [];
      item = now.find((p) => p.key === item.key);
      if (!item) continue;
    }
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
    renderQueue();

    const ctrl = new AbortController();
    currentCtrl = ctrl;
    activeSignal = ctrl.signal;
    prefetch();
    const view = reportingView(boardView(item.data, () => ctrl.abort()), item.job);
    try {
      const r = await downloadBoard(item.data, view);
      view.finish(r.skipped ? "Пин пропущен согласно настройкам" : r.partial ? "Неполные данные, добавлено файлов: " + r.fresh
        : r.fresh || r.failed || !r.total ? `Готово ${r.done} из ${r.total}`
        : `Новых пинов нет — все файлы (${r.total}) уже были в папке`, "done");
      if (view.final) view.final({ phase: "done", ...r });
      finished.push({ data, r });
      if (typeof libraryChanged === "function") libraryChanged();
    } catch (e) {
      if (ctrl.signal.aborted) {
        view.finish("Отменено. Уже скачанное осталось в папке, повторный запуск докачает остальное.", "cancelled");
        if (view.final) view.final({ phase: "cancelled" });
      } else {
        view.finish("Не удалось сохранить", "failed");
        view.error(e.message || String(e));
        if (view.final) view.final({ phase: "failed", text: e.message || String(e) });
        finished.push({ data, error: e.message || String(e) });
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
    const keys = new Set((ch.pending.newValue || []).map((p) => p.key));
    for (const p of ch.pending.oldValue || []) {
      if (keys.has(p.key)) continue;
      seen.delete(p.key);
      collecting.delete(p.key);
    }
    renderQueue();
    run();
    prefetch(); // у одной из досок собрались пины — можно начать следующую
  }
});
$("pick").addEventListener("click", pickFolder);

(async () => {
  const saved = await loadRoot().catch(() => null);
  if (saved) $("folderName").textContent = saved.name;
  renderQueue();
  run();
})();

// ------------------------------------------------------------ обновление расширения
const loadExtDir = () => idb("readonly", (s) => s.get("extDir"));
const saveExtDir = (h) => idb("readwrite", (s) => s.put(h, "extDir"));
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
  $("updStep").textContent = text || "";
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
  $("updTitle").textContent = `Доступна версия ${u.version}`;
  $("updSub").textContent = `Сейчас установлена ${VERSION}. Обновление займёт несколько секунд.`;
  $("updGo").hidden = false;
  $("updClose").hidden = true;
  $("updNotes").hidden = !u.notes;
  if (u.notes) renderNotes(u.notes, $("updNotesText"));
}

function showChecked(u) {
  if (!u || !u.checkedAt) return;
  const when = new Date(u.checkedAt).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  const newer = u.version && compareVersions(u.version, VERSION) > 0;
  $("updChecked").textContent = u.error ? `не удалось проверить (${when})` : newer ? "" : `последняя версия, проверено ${when}`;
}

// Папка, из которой расширение загружено в браузер: спрашиваем один раз и запоминаем.
async function getExtensionDir() {
  const saved = await loadExtDir().catch(() => null);
  if (saved && (await hasPermission(saved, true))) {
    const problem = await checkExtensionDir(saved);
    if (!problem) return saved;
    if (problem.ahead) return { dir: saved, ahead: problem.ahead };
  }
  updStep("Выберите папку, в которую распакован архив расширения: в ней лежат manifest.json и подпапка icons. При выборе папки файлы не видны — ориентируйтесь на подпапку icons. Это нужно один раз.");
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
  if (currentKey && !confirm("Сейчас идёт загрузка. Она прервётся, а после обновления продолжится с того же места. Обновить?")) return;
  $("updGo").disabled = true;
  try {
    const dir = await getExtensionDir();
    if (!dir) return;
    if (dir.ahead) {
      // новые файлы уже на месте — достаточно перезапустить расширение
      await chrome.runtime.sendMessage({ type: "installing", version: dir.ahead });
      updStep(`В папке уже версия ${dir.ahead} — перезапускаю расширение…`);
      chrome.runtime.reload();
      return;
    }
    const version = await installUpdate(dir, release, (t) => updStep(t));
    await chrome.runtime.sendMessage({ type: "installing", version });
    updStep("Готово. Перезапускаю расширение…");
    chrome.runtime.reload();
  } catch (e) {
    const access = ["NotAllowedError", "SecurityError", "NoModificationAllowedError"].includes(e.name);
    const hint = access ? " Проверьте права на запись и журнал блокировок антивируса." : "";
    updStep((e.message || e) + hint + " При необходимости обновите вручную по инструкции в README.", true);
  } finally {
    $("updGo").disabled = false;
  }
}

$("updGo").addEventListener("click", () => navigator.locks.request("pinboard-update", { ifAvailable: true }, (lock) => {
  if (!lock) return updStep("Расширение уже обновляется в другой вкладке.");
  return performUpdate();
}));

$("updClose").addEventListener("click", () => { $("upd").hidden = true; });

// Перезапуск расширения — когда что-то зависло. Вкладка загрузок закроется вместе с ним,
// поэтому фоновый скрипт после перезапуска откроет её снова (флаг reopenDownloader).
$("reloadExt").addEventListener("click", async (e) => {
  e.preventDefault();
  if (currentKey && !confirm("Сейчас идёт загрузка. Она прервётся, а после перезапуска продолжится с того же места: уже скачанные файлы пропустятся. Перезапустить?")) return;
  await navigator.locks.request("pinboard-update", { ifAvailable: true }, async (lock) => {
    if (!lock) return alert("Дождитесь окончания обновления расширения.");
    await chrome.storage.local.set({ reopenDownloader: true });
    chrome.runtime.reload();
  });
});

$("updCheck").addEventListener("click", async (e) => {
  e.preventDefault();
  $("updChecked").textContent = "проверяю…";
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
    updStep("После перезапуска версия не изменилась. Выберите папку загруженной в браузер копии расширения.", true);
    return;
  }
  if (justUpdated && justUpdated.to === VERSION) {
    await chrome.storage.local.remove("justUpdated");
    $("upd").hidden = false;
    $("updTitle").textContent = `Расширение обновлено до версии ${VERSION}`;
    $("updSub").textContent = "Обновите открытые вкладки Pinterest (F5), чтобы на них заработала новая версия.";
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
