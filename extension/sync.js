const MEDIA_EXT = /\.(jpe?g|png|gif|webp|mp4|ts)$/i;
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
    if (++seenFiles % 200 === 0) step(msg("sync.scan", { count: seenFiles }));
    if (h.kind !== "file") continue;
    // Убираем только временные файлы известных пинов этой доски.
    if (name.endsWith(".crswap")) {
      const file = name.slice(0, -".crswap".length);
      if (MEDIA_EXT.test(file) && known.has(pinKey(file.replace(/\.[^.]+$/, ""), known))) swaps.push(name);
      continue;
    }
    if (!MEDIA_EXT.test(name)) continue;
    const key = pinKey(name.replace(/\.[^.]+$/, ""), known);
    if (!key || !known.has(key) || !(await h.getFile()).size) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(name);
  }
  for (const name of swaps) await dir.removeEntry(name).catch(() => {});
  return map;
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
    step(msg("sync.section", { from: old, to: s.dir }));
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
  const lists = [];
  for (const gallery of await serviceDirs(dir, "dir.gallery")) {
    const pins = await readJson(gallery, "pins.json");
    if (Array.isArray(pins)) lists.push(pins);
  }
  if (lists.length) return lists.flat();
  const pins = await readJson(dir, "pins.json");
  return Array.isArray(pins) ? pins : [];
}

async function sectionDir(dir) {
  return (await serviceDirs(dir, "dir.pins")).length > 0 || (await previousPins(dir)).length > 0;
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
  const locale = I18N.forLanguage(board.language);
  if (folders[0].single) {
    await migrateDir(boardRoot || root, "dir.single", locale);
    const dir = await getDir(folders[0].path);
    await migrateDir(dir, "dir.gallery", locale);
    return syncSingles(folders[0], dir, stats);
  }

  const places = new Map(); // путь -> папка (доски, раздела или прежнего раздела)
  for (const f of folders) {
    const dir = await getDir(f.path);
    for (const other of places.values()) {
      if (await dir.isSameEntry(other)) throw failure("file.sections", { name: f.path });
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

  // Читаем обе версии pins.json до объединения одноимённых файлов.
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

  // Файлы пинов ищутся и в «_пины», и прямо в папке (так лежали до версии 1.6.0 — оттуда переезжают).
  // owner — папка, к которой относится место: в её «_убраны с доски» уходят лишние файлы.
  const owner = new Map(); // папка с файлами -> папка доски или раздела
  const pinDirs = new Map(); // путь папки -> её «_пины»
  for (const [path, dir] of places) {
    owner.set(dir, dir);
    const current = folders.some((f) => f.path === path);
    // При неполном ответе прежняя галерея остаётся на диске вместе со всеми
    // путями, на которые она ссылается. Новые файлы кладём рядом со старыми.
    let dirs;
    if (keepMissing) dirs = await serviceDirs(dir, "dir.pins", locale);
    else {
      const pd = await migrateDir(dir, "dir.pins", locale);
      dirs = pd ? [pd] : [];
      await migrateDir(dir, "dir.gallery", locale);
      await migrateDir(dir, "dir.removed", locale);
    }
    if (!dirs.length && current) dirs.push(await dir.getDirectoryHandle(locale.t("dir.pins"), { create: true }));
    for (const pd of dirs) owner.set(pd, dir);
    if (dirs.length) pinDirs.set(path, dirs[0]);
  }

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
        // При пропуске видео сохраняем уже скачанный файл, даже если это только обложка.
        const candidates = m.skip ? found : suitable(found, m);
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
        const d = await dir.getDirectoryHandle(locale.t("dir.removed"), { create: true });
        await writeReadme(d, locale, "readme.removed");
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
      if (signal?.aborted) throw new Cancelled();
      const h = await extra.dir.getFileHandle(extra.name);
      if (await h.isSameEntry(keep)) continue;
      if (await equalFiles(await keep.getFile(), await h.getFile())) {
        await extra.dir.removeEntry(extra.name);
        stats.dupes++;
      } else {
        away.push(extra);
      }
    }
    step(msg("sync.dupes", { count: stats.dupes }));
  });
  let n = 0;
  // Из корня и «_пины» могут прийти одинаковые имена. Выбираем их по очереди.
  for (const f of away) {
    checkCancel();
    await moveFile(f.dir, f.name, await openRemoved(f.dir), f.name, true);
    stats.removed++;
    step(msg("sync.away", { done: ++n, total: away.length }));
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
    step(msg("sync.move", { done: ++m, total: moves.length }));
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
  const service = new Map();
  for (const name of I18N.names("dir.pins")) service.set(name, []);
  for (const name of I18N.names("dir.gallery")) service.set(name, [README_TXT, GALLERY_HTML, "index.html", "pins.json", BOARD_INFO]);
  for (const name of I18N.names("dir.removed")) service.set(name, [README_TXT]);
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

// Применяет настройки к собранной доске (копии: строка очереди остаётся как была).
// Решается здесь, а не при сборе пинов: доску могли собрать заранее, а настройки поменять потом.
function applySettings(board, s) {
  board = structuredClone(board);
  // Язык путей и автономных файлов фиксируется на всё время скачивания доски.
  board.language = I18N.forLanguage(s.language).lang;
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
  if (folders[0]?.single) {
    board.root = folders[0].path = folders[0].title = I18N.forLanguage(board.language).t("dir.single");
  }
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
  const dir = name && await dirIfPresent(boardRoot, name);
  if (!dir) return null;
  let info = null;
  for (const gallery of await serviceDirs(dir, "dir.gallery")) {
    const h = await fileIfPresent(gallery, BOARD_INFO);
    if (!h) continue;
    const other = JSON.parse(await (await h.getFile()).text());
    if (info?.id && other?.id && String(info.id) !== String(other.id)) throw failure("file.conflict", { name });
    info ||= other;
  }
  return info;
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
    if (conflict(info)) throw failure("file.conflict", { name: board.root });
  }
  if (board.rootAlt && board.rootAlt !== board.root && !(await dirIfPresent(boardRoot, board.root))) {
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
    let previous = await dirIfPresent(base, path);
    if (!previous) {
      const title = path.replace(/^\d+ /, "");
      for await (const [name, h] of base.entries()) {
        if (h.kind === "directory" && /^\d+ /.test(name) && name.replace(/^\d+ /, "") === title) {
          previous = h;
          break;
        }
      }
    }
    const pins = previous ? await previousPins(previous) : [];
    board.expected = Math.max(section?.found || 0, pins.length);
  }
}
