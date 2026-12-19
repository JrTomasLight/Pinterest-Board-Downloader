// Без ограничений по времени один зависший ответ сервера останавливает всю очередь.
const CONNECT_TIMEOUT = 30000; // ждём начала ответа
const STALL_TIMEOUT = 45000;   // ждём следующего куска данных
const HEAD_TIMEOUT = 15000;
const ATTEMPTS = 3;

class Stalled extends Error {
  constructor(reason) {
    super(reason.message);
    Object.assign(this, errorState(reason));
  }
}
class Cancelled extends Error {}

// Сигнал отмены текущей доски: доски качаются по одной, поэтому хватает одного.
let activeSignal = null;
const checkCancel = () => {
  if (activeSignal && activeSignal.aborted) throw new Cancelled();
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
          reject(new Stalled(failure("media.stall")));
        }, STALL_TIMEOUT);
      });
      let res;
      try {
        res = await Promise.race([reader.read(), stall]);
      } catch (e) {
        checkCancel();
        throw new Stalled(e.message ? e : failure("media.interrupted"));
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
    if (!received) throw new Stalled(failure("media.empty"));
  });
}

class HttpError extends Error {
  constructor(status) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

// Одна попытка. Тайм-аут и обрыв при чтении тела входят в тот же лимит, что и запрос.
async function get(url) {
  checkCancel();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CONNECT_TIMEOUT);
  let r;
  try {
    r = await fetch(url, { signal: withCancel(ctrl.signal) });
  } catch (e) {
    checkCancel();
    throw new Stalled(ctrl.signal.aborted ? failure("media.timeout") : e);
  } finally {
    clearTimeout(timer);
  }
  if (!r.ok) throw new HttpError(r.status);
  r._ctrl = ctrl; // чтобы оборвать загрузку, если данные перестанут идти
  return r;
}

// Повторяем только сетевые ошибки. Ошибки диска и отмена сразу уходят вызывающему коду.
async function withRetry(load, fallback) {
  for (let i = 1; ; i++) {
    checkCancel();
    try {
      return await load();
    } catch (e) {
      checkCancel();
      if (i >= ATTEMPTS) throw e;
      if (e instanceof HttpError) {
        const missing = e.status === 403 || e.status === 404;
        if (fallback && (missing || i === ATTEMPTS - 1)) {
          load = fallback;
          fallback = null;
          if (missing) continue;
        } else if (missing) throw e;
      } else if (!(e instanceof Stalled)) throw e;
      await sleep(1500 * i);
    }
  }
}

// У каждого плейлиста и фрагмента свой лимит. Уже записанные фрагменты не качаем заново.
function hlsPart(url) {
  return withRetry(async () => {
    const blob = await readAll(await get(url));
    if (!blob.size) throw new Stalled(failure("media.emptyHls"));
    return blob;
  });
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
      await withRetry(async () => writeResponse(dir, stem + ".mp4", await get(guess)));
      return stem + ".mp4";
    }
  }
  // склейка в .ts выключена в настройках — сохраняем обложку видео
  if (m.noTs) {
    let name = m.existingCover;
    if (!name) {
      if (!m.cover) throw failure("media.disabled");
      name = stem + extOf(m.cover, "image");
      await withRetry(async () => writeResponse(dir, name, await get(m.cover)));
    }
    await idb("readwrite", (s) => s.put(true, mark)).catch(() => {});
    return name;
  }
  // запасной вариант — склеиваем поток в .ts (открывается в VLC и большинстве плееров)
  const text = async (u) => (await hlsPart(u)).text();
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
  if (!segs.length) throw failure("media.segments");
  await writeMedia(dir, name, async (w) => {
    for (const s of segs) {
      checkCancel();
      const seg = await hlsPart(s);
      await onDisk(() => w.write(seg));
    }
  });
  return name;
}

async function saveMedia(dir, m) {
  if (m.kind === "hls") return saveHls(dir, m);
  const name = m.stem + extOf(m.url, m.kind);
  const save = async (url) => writeResponse(dir, name, await get(url));
  // Запасной размер картинки тоже расходует попытку.
  const fallback = m.kind === "image" && m.url.includes("/originals/")
    ? () => save(m.url.replace("/originals/", "/736x/")) : null;
  await withRetry(() => save(m.url), fallback);
  return name;
}
