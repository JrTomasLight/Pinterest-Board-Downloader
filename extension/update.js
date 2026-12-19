// Обновления с GitHub: проверка последнего релиза и установка в один клик.
// Подключается и в background.js (importScripts), и на странице загрузок.

const UPDATE_REPO = "JrTomasLight/Pinterest-Board-Downloader";
const UPDATE_REPO_URL = `https://github.com/${UPDATE_REPO}`;
const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;

const currentVersion = () => chrome.runtime.getManifest().version;

// 1.2 == 1.2.0 < 1.2.1 < 1.10.0
function compareVersions(a, b) {
  const pa = String(a).replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// Последний релиз с GitHub; null, если GitHub недоступен.
async function fetchLatestRelease() {
  const r = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json" },
    cache: "no-store",
  });
  if (!r.ok) throw PBD.failure("update.github", { status: r.status });
  const rel = await r.json();
  const asset = (rel.assets || []).find((a) => /^pinterest-board-downloader-.*\.zip$/.test(a.name));
  return {
    version: String(rel.tag_name || "").replace(/^v/i, ""),
    zip: asset ? asset.browser_download_url : null,
    // в тексте релиза после «---» идёт общая инструкция по установке — в окне она не нужна
    notes: String(rel.body || "").split(/\n-{3,}\s*\n/)[0].trim(),
  };
}

// Проверяет обновление (не чаще раза в CHECK_EVERY_MS, если не force) и сохраняет результат.
async function checkForUpdate(force = false) {
  const { update } = await chrome.storage.local.get("update");
  if (!force && update && Date.now() - (update.checkedAt || 0) < CHECK_EVERY_MS) return update;
  let next;
  try {
    const rel = await fetchLatestRelease();
    next = { ...rel, checkedAt: Date.now() };
  } catch (e) {
    next = { ...(update || {}), checkedAt: Date.now(), error: PBD.errorState(e) };
  }
  await chrome.storage.local.set({ update: next });
  return next;
}

// ------------------------------------------------------------ распаковка zip
// Встроенного распаковщика в браузере нет, но есть DecompressionStream — этого хватает.
function safeZipPath(name) {
  if (!name || name.startsWith("/") || name.includes("\\") || name.split("/").some((p) => p === ".." || p === "")) {
    throw PBD.failure("zip.invalid", { name });
  }
  return name;
}

function crc32(data) {
  let crc = -1;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
}

async function unzip(buffer) {
  const dv = new DataView(buffer);
  let eocd = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw PBD.failure("zip.corrupt");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = [];
  const names = new Set();
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw PBD.failure("zip.corrupt");
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true);
    const elen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(buffer, p + 46, nlen));
    p += 46 + nlen + elen + clen;
    if (name.endsWith("/")) continue; // папка
    safeZipPath(name);
    if (names.has(name.toLowerCase())) throw PBD.failure("zip.duplicate", { name });
    names.add(name.toLowerCase());
    if (dv.getUint32(local, true) !== 0x04034b50) throw PBD.failure("zip.corrupt");
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const raw = new Uint8Array(buffer, start, csize);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) {
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    } else throw PBD.failure("zip.method", { method });
    if (data.length !== usize || crc32(data) !== crc) throw PBD.failure("zip.file", { name });
    files.push({ name, data });
  }
  return files;
}

// ------------------------------------------------------------ установка
async function readFileOrNull(dir, path) {
  const parts = path.split("/");
  try {
    let d = dir;
    for (const part of parts.slice(0, -1)) d = await d.getDirectoryHandle(part);
    const f = await (await d.getFileHandle(parts[parts.length - 1])).getFile();
    return new Uint8Array(await f.arrayBuffer());
  } catch (e) {
    if (e.name !== "NotFoundError") throw e;
    return null;
  }
}

function equalBytes(a, b) {
  return a === b || !!(a && b && a.length === b.length && a.every((v, i) => v === b[i]));
}

async function writeFileAt(dir, path, data, created = () => {}) {
  const parts = path.split("/");
  let d = dir;
  for (const part of parts.slice(0, -1)) d = await d.getDirectoryHandle(part, { create: true });
  const h = await d.getFileHandle(parts[parts.length - 1], { create: true });
  created();
  const w = await h.createWritable();
  try {
    await w.write(data);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
}

async function removeFileAt(dir, path) {
  const parts = path.split("/");
  try {
    let d = dir;
    for (const part of parts.slice(0, -1)) d = await d.getDirectoryHandle(part);
    await d.removeEntry(parts[parts.length - 1]);
  } catch (e) {
    if (e.name !== "NotFoundError") throw e;
  }
}

// Папка, выбранная пользователем, — точно папка этого расширения?
async function checkExtensionDir(dir) {
  const raw = await readFileOrNull(dir, "manifest.json");
  if (!raw) return PBD.message("update.noManifest");
  let m;
  try {
    m = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return PBD.message("update.badManifest");
  }
  const me = chrome.runtime.getManifest();
  if (m.name !== me.name) return PBD.message("update.wrongFolder");
  // файлы в папке уже новее (распаковали вручную или обновили через git), а браузер ещё не перезапустил
  // расширение — тут нужен только перезапуск, это решает вызывающий код
  if (compareVersions(m.version, me.version) > 0) return { ahead: m.version };
  if (m.version !== me.version) {
    return PBD.message("update.version", { folder: m.version, installed: me.version });
  }
  return null;
}

// Сначала проверяем весь архив и читаем все старые файлы. Манифест меняем последним.
async function installUpdate(dir, release, onStep = () => {}) {
  if (!release.zip) throw PBD.failure("update.noZip");
  onStep(PBD.message("update.fetch"));
  const r = await fetch(release.zip, { cache: "no-store" });
  if (!r.ok) throw PBD.failure("update.fetchError", { status: r.status });
  onStep(PBD.message("update.unpack"));
  const files = await unzip(await r.arrayBuffer());
  const manifest = files.find((f) => f.name === "manifest.json");
  if (!manifest) throw PBD.failure("zip.noManifest");
  const m = JSON.parse(new TextDecoder().decode(manifest.data));
  if (m.name !== chrome.runtime.getManifest().name) throw PBD.failure("zip.other");
  if (compareVersions(m.version, release.version) !== 0) {
    throw PBD.failure("zip.version", { actual: m.version, expected: release.version });
  }

  for (const name of ["background.js", "common.js", "downloader.html", "downloader.js", "content.js",
    "library.js", "settings.js", "pinbutton.js", "popup.html", "popup.js", "update.js"]) {
    if (!files.some((f) => f.name === name && f.data.length)) throw PBD.failure("zip.missing", { name });
  }
  const problem = await checkExtensionDir(dir);
  if (problem) throw problem.ahead ? PBD.failure("update.different") : PBD.failure(problem.code, problem.params);

  onStep(PBD.message("update.saving"));
  const ordered = [...files.filter((f) => f !== manifest), manifest];
  for (const f of ordered) f.old = await readFileOrNull(dir, f.name);
  const pending = ordered.filter((f) => !equalBytes(f.old, f.data));
  if (!pending.length) return m.version;

  // До первой замены сохраняем и проверяем все прежние файлы, включая локальные правки.
  let backup = null;
  const changed = [];
  try {
    for (const f of pending) {
      if (!f.old) continue;
      if (!backup) {
        const name = PBD.i18n.t("update.backup", { version: currentVersion(), id: crypto.randomUUID() });
        backup = await dir.getDirectoryHandle(name, { create: true });
      }
      if (await readFileOrNull(backup, f.name)) throw PBD.failure("update.taken", { name: f.name });
      await writeFileAt(backup, f.name, f.old);
      if (!equalBytes(await readFileOrNull(backup, f.name), f.old)) {
        throw PBD.failure("update.verify", { name: f.name });
      }
    }

    onStep(PBD.message("update.replace"));
    for (const f of pending) {
      if (!equalBytes(f.old, await readFileOrNull(dir, f.name))) throw PBD.failure("update.fileChanged", { name: f.name });
      await writeFileAt(dir, f.name, f.data, () => {
        if (!f.old) changed.push(f); // даже при ошибке открытия потока мог появиться пустой файл
      });
      if (f.old) changed.push(f);
    }
  } catch (e) {
    if (changed.length) onStep(PBD.message("update.rollback"));
    const failed = [];
    for (const f of changed.reverse()) {
      try {
        const now = await readFileOrNull(dir, f.name);
        if (equalBytes(now, f.old)) continue;
        if (!equalBytes(now, f.data) && (f.old || now.length)) throw PBD.failure("update.changed");
        if (f.old) await writeFileAt(dir, f.name, f.old);
        else await removeFileAt(dir, f.name);
        if (!equalBytes(await readFileOrNull(dir, f.name), f.old)) failed.push(f.name);
      } catch {
        failed.push(f.name);
      }
    }
    const note = failed.length ? PBD.message("update.restoreFailed", { files: failed.join(", ") })
      : PBD.message("update.restored");
    const location = backup ? PBD.message("update.copies", { name: backup.name }) : "";
    const error = PBD.failure("update.write", { error: PBD.errorState(e), note, location });
    error.name = e.name;
    throw error;
  }
  if (backup) {
    try {
      await dir.removeEntry(backup.name, { recursive: true });
    } catch (e) {
      console.warn(PBD.i18n.t("update.cleanup", { name: backup.name }), e);
    }
  }
  return m.version;
}
