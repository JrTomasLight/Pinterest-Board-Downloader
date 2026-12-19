// Работает внутри открытой вкладки Pinterest: собирает пины доски по порядку,
// используя тот же API, что и сам сайт, и ваш текущий вход в аккаунт.
(() => {
  try {
    if (window.__pinboardDl && window.__pinboardDl()) return; // уже работает
  } catch { /* скрипт от прежней версии расширения — ставим новый */ }
  window.__pinboardDl = () => !!(chrome.runtime && chrome.runtime.id);

  const { safeName, isBoardPath, pathParts, failure, errorState } = PBD;

  function sleep(ms, signal) {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal?.addEventListener("abort", finish, { once: true });
    });
  }
  const REQUEST_TIMEOUT = 30000;
  const DETAILS_PARALLEL = 4;

  function csrf() {
    const m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : "";
  }

  let cachedVersion = null;
  async function appVersion(signal) {
    if (cachedVersion !== null) return cachedVersion;
    try {
      cachedVersion = JSON.parse(document.getElementById("__PWS_DATA__").textContent).appVersion || "";
    } catch {
      cachedVersion = "";
    }
    if (!cachedVersion) {
      // страница без встроенных данных — берём версию с главной
      try {
        const html = await (await fetch(location.origin + "/", { credentials: "include", signal })).text();
        cachedVersion = (html.match(/"appVersion":"(\w+)"/) || [])[1] || "";
      } catch { /* без версии */ }
    }
    return cachedVersion;
  }

  // onRetry(попытка, причина) — сообщить, что Pinterest ответил ошибкой и запрос повторяется:
  // так видно, что сбор не завис, а ждёт сайт
  async function resource(name, options, sourceUrl, retry) {
    const { onRetry, signal } = retry || {};
    signal?.throwIfAborted();
    const params = new URLSearchParams({
      source_url: sourceUrl,
      data: JSON.stringify({ options, context: {} }),
    });
    const headers = {
      Accept: "application/json, text/javascript, */*; q=0.01",
      "X-Requested-With": "XMLHttpRequest",
      "X-CSRFToken": csrf(),
      "X-Pinterest-Source-Url": sourceUrl,
      "X-Pinterest-PWS-Handler": sourceUrl.startsWith("/pin/") ? "www/pin/[id].js"
        : /^\/[^/]+\/$/.test(sourceUrl) ? "www/[username].js" : "www/[username]/[slug].js",
    };
    const v = await appVersion(signal);
    if (v) headers["X-APP-VERSION"] = v;

    let lastErr, status = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      signal?.throwIfAborted();
      if (attempt) {
        // После 429 ждём дольше. Пауза нужна только перед следующим запросом.
        await sleep((status === 429 ? 10000 : 1500) * attempt, signal);
        signal?.throwIfAborted();
        if (onRetry) onRetry(attempt + 1, errorState(lastErr));
        status = 0;
      }
      // без тайм-аута один зависший ответ Pinterest навсегда останавливает сбор пинов
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT);
      try {
        const r = await fetch(`${location.origin}/resource/${name}/get/?${params}`, {
          headers,
          credentials: "include",
          signal: signal ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal,
        });
        if (r.ok) return (await r.json()).resource_response;
        status = r.status;
        lastErr = failure(status === 429 ? "error.rate" : "error.http", { name, status });
        if (r.status === 403 || r.status === 404) throw lastErr;
      } catch (e) {
        signal?.throwIfAborted();
        lastErr = ctrl.signal.aborted ? failure("error.timeout") : e;
        if (status === 403 || status === 404) throw e;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr;
  }

  async function* paginate(name, options, src, onRetry) {
    let bookmark = null;
    while (true) {
      const opts = { ...options };
      if (bookmark) opts.bookmarks = [bookmark];
      const r = await resource(name, opts, src, onRetry);
      for (const item of r.data || []) yield item;
      bookmark = r.bookmark;
      if (!bookmark || bookmark === "-end-") return;
    }
  }

  // ---------------------------------------------------------------- медиа пина
  function bestMp4(list) {
    let best = null, bestW = -1;
    for (const v of Object.values(list || {})) {
      const url = (v && v.url) || "";
      if (url.split("?")[0].endsWith(".mp4") && (v.width || 0) > bestW) {
        best = url;
        bestW = v.width || 0;
      }
    }
    return best;
  }

  // cover — обложка видео: её сохраняют вместо видео, если так выбрано в настройках
  function videoMedia(list, cover) {
    const vals = Object.values(list || {});
    cover = cover || (vals.find((v) => v && v.thumbnail) || {}).thumbnail || null;
    const mp4 = bestMp4(list);
    if (mp4) return { kind: "video", url: mp4, cover };
    for (const v of vals) {
      if (v && v.url && v.url.includes(".m3u8")) return { kind: "hls", url: v.url, cover };
    }
    return null;
  }

  function imageUrl(images) {
    if (!images) return null;
    for (const k of ["orig", "originals"]) if (images[k] && images[k].url) return images[k].url;
    let best = null;
    for (const v of Object.values(images)) if (v && v.url && (!best || (v.width || 0) > (best.width || 0))) best = v;
    return best ? best.url : null;
  }

  function pinMedia(pin) {
    const out = [];
    for (const page of (pin.story_pin_data && pin.story_pin_data.pages) || []) {
      for (const block of page.blocks || []) {
        const vl = block.video && block.video.video_list;
        const vm = vl && videoMedia(vl);
        if (vm) { out.push(vm); continue; }
        const img = imageUrl(block.image && block.image.images);
        if (img) out.push({ kind: "image", url: img });
      }
    }
    if (out.length) return out;

    for (const slot of (pin.carousel_data && pin.carousel_data.carousel_slots) || []) {
      const img = imageUrl(slot.images);
      if (img) out.push({ kind: "image", url: img });
    }
    if (out.length) return out;

    const vm = videoMedia(pin.videos && pin.videos.video_list, imageUrl(pin.images));
    if (vm) return [vm];
    const img = imageUrl(pin.images);
    return img ? [{ kind: "image", url: img }] : [];
  }

  function needsDetails(pin) {
    if (pin.story_pin_data_id && !(pin.story_pin_data && (pin.story_pin_data.pages || []).length)) return true;
    if (pin.is_video && !(pin.videos && pin.videos.video_list)) return true;
    return false;
  }

  const isPin = (x) => x && x.type === "pin" && x.id;

  // ---------------------------------------------------------------- доска
  function parseBoard(href) {
    const parts = pathParts(href);
    return isBoardPath(parts) ? { user: parts[0], slug: parts[1], section: parts[2] || null } : null;
  }

  // текст для повтора запроса: «Доска: Pinterest не ответил за 30 секунд — пробую ещё раз (2 из 4)…»
  const retryNote = (label, progress) => ({
    signal: progress.signal,
    onRetry: (attempt, reason) => progress({ stage: "retry", ...label, attempt, reason }),
  });

  async function collectPins(iter, src, label, progress) {
    const pins = [];
    const ids = new Set(); // Pinterest при подгрузке страниц иногда отдаёт один пин дважды
    for await (const item of iter) {
      if (isPin(item) && !ids.has(String(item.id))) {
        ids.add(String(item.id));
        pins.push(item);
        if (pins.length % 25 === 0) progress({ stage: "found", ...label, found: pins.length, more: true });
      }
    }
    progress({ stage: "found", ...label, found: pins.length });
    // у видео и story-пинов в ленте доски нет ссылок на файлы — дозапрашиваем их по несколько сразу
    const todo = [];
    pins.forEach((p, i) => needsDetails(p) && todo.push(i));
    let next = 0, done = 0;
    async function worker() {
      while (next < todo.length) {
        const i = todo[next++];
        try {
          const full = (await resource("PinResource", { id: pins[i].id, field_set_key: "detailed" }, src,
            retryNote(label, progress))).data;
          if (!full || !full.id || !pinMedia(full).length ||
            (pins[i].story_pin_data_id && !full.story_pin_data?.pages?.length)) throw failure("error.pinData");
          pins[i] = full;
        } catch {
          progress.signal?.throwIfAborted();
          pins[i]._incomplete = true;
        }
        done++;
        if (done % 5 === 0 || done === todo.length) {
          progress({ stage: "details", ...label, found: pins.length, done, total: todo.length });
        }
      }
    }
    await Promise.all(Array.from({ length: DETAILS_PARALLEL }, worker));
    return pins;
  }

  function toFolder(path, title, pins) {
    const width = Math.max(4, String(pins.length).length);
    return {
      path,
      title,
      subfolders: [],
      pins: pins.map((pin, i) => {
        const num = String(i + 1).padStart(width, "0");
        const media = pinMedia(pin);
        return {
          n: i + 1,
          id: String(pin.id),
          incomplete: !!pin._incomplete,
          title: pin.title || pin.grid_title || "",
          link: PBD.pinLink(pin.id),
          media: media.map((m, k) => ({
            ...m,
            stem: `${num}_${pin.id}` + (media.length > 1 ? `_${String(k + 1).padStart(2, "0")}` : ""),
          })),
        };
      }),
    };
  }

  async function collectBoard(href, progress) {
    const b = parseBoard(href);
    if (!b) throw failure("error.boardPage");
    // в заголовках запроса допустима только латиница, поэтому кириллицу в адресе кодируем
    const src = `/${encodeURIComponent(b.user)}/${encodeURIComponent(b.slug)}/`;
    const board = (await resource("BoardResource",
      { username: b.user, slug: b.slug, field_set_key: "detailed" }, src, retryNote({}, progress))).data;
    if (!board || !board.id) throw failure("error.noBoard");

    // Имена папок — в двух вариантах (запрещённые символы на «_» и на похожие): какой взять,
    // решает вкладка загрузок по настройкам, когда до доски дойдёт черёд.
    const rootName = safeName(`${b.user} - ${board.name || b.slug}`);
    const rootPretty = safeName(`${b.user} - ${board.name || b.slug}`, 80, true);
    progress({ stage: "board", title: board.name, count: board.pin_count });

    let sections = [];
    if (board.section_count) {
      for await (const s of paginate("BoardSectionsResource", { board_id: board.id }, src, retryNote({ sections: true }, progress))) sections.push(s);
    }
    // номер папки раздела — его место на доске, даже если скачивается один раздел
    const width = String(sections.length).length;
    sections.forEach((s, i) => {
      const num = String(i + 1).padStart(width, "0");
      s._dir = `${num} ${safeName(s.title || s.slug || s.id)}`;
      s._dirPretty = `${num} ${safeName(s.title || s.slug || s.id, 80, true)}`;
    });
    if (b.section) {
      sections = sections.filter((s) => s.slug === b.section);
      if (!sections.length) throw failure("error.section", { section: b.section });
    }

    const folders = [];
    let found = 0;
    const subfolders = [];
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i];
      const dir = s._dir;
      const label = { section: s.title };
      progress({ stage: "section", ...label });
      const pins = await collectPins(
        paginate("BoardSectionPinsResource", { section_id: s.id, page_size: 25 }, src, retryNote(label, progress)),
        src, label, progress);
      found += pins.length;
      const f = toFolder(`${rootName}/${dir}`, `${board.name} / ${s.title}`, pins);
      f.dir = dir;
      f.dirPretty = s._dirPretty;
      folders.push(f);
      subfolders.push({ name: s.title || dir, dir, dirPretty: s._dirPretty });
    }

    let rootPins = [];
    if (!b.section) {
      rootPins = await collectPins(
        paginate("BoardFeedResource", {
          board_id: board.id, board_url: src, page_size: 25,
          field_set_key: "react_grid_pin", filter_section_pins: true,
        }, src, retryNote({}, progress)), src, {}, progress);
      found += rootPins.length;
    }
    const root = toFolder(rootName, board.name || b.slug, rootPins);
    root.subfolders = subfolders;
    // скачивается один раздел — пины в корне доски не трогаем (иначе их сочтёт убранными с доски)
    if (b.section) root.skip = true;
    folders.unshift(root);

    const expected = b.section ? sections[0].pin_count : board.pin_count;
    const gated = expected && found < expected * PBD.PARTIAL_SHARE && found <= 30;
    const url = `https://www.pinterest.com${src}` + (b.section ? `${encodeURIComponent(b.section)}/` : "");
    return {
      id: board.id, title: board.name || b.slug, root: rootName, rootPretty, folders, found, expected, gated,
      url, user: b.user, section: b.section || null,
    };
  }

  // ---------------------------------------------------------------- доски профиля
  async function listBoards(user) {
    const src = `/${encodeURIComponent(user)}/`;
    const out = [];
    for await (const b of paginate("BoardsResource", {
      username: user, page_size: 25, privacy_filter: "all", sort: "last_pinned_to", field_set_key: "profile_grid_item",
    }, src)) {
      if (!b || !b.url || !b.name || (b.type && b.type !== "board")) continue;
      out.push({
        id: String(b.id),
        name: b.name,
        url: new URL(b.url, "https://www.pinterest.com").href,
        pins: b.pin_count || 0,
        secret: b.privacy === "secret" || b.privacy === "protected",
      });
    }
    return out;
  }

  // ---------------------------------------------------------------- отдельные пины

  async function collectSinglePins(ids, progress) {
    const pins = [];
    for (const id of ids) {
      progress({ stage: "pin", id });
      let resp;
      try {
        resp = await resource("PinResource", { id, field_set_key: "detailed" }, `/pin/${id}/`, retryNote({ id }, progress));
      } catch (e) {
        if (e.params?.status === 404) throw failure("error.hiddenPin", { id });
        throw e;
      }
      if (!resp.data) throw failure("error.noPin", { id });
      pins.push(resp.data);
    }
    const folder = {
      path: "",
      title: "",
      single: true,
      subfolders: [],
      pins: pins.map((pin, i) => {
        const media = pinMedia(pin);
        const title = pin.title || pin.grid_title || "";
        // имя файла: название пина и id, чтобы его было легко узнать в папке
        const base = (title ? safeName(title, 60) + " - " : "") + pin.id;
        const basePretty = (title ? safeName(title, 60, true) + " - " : "") + pin.id;
        const slot = (k) => (media.length > 1 ? `_${String(k + 1).padStart(2, "0")}` : "");
        return {
          n: i + 1,
          id: String(pin.id),
          title,
          link: PBD.pinLink(pin.id),
          media: media.map((m, k) => ({ ...m, stem: base + slot(k), stemPretty: basePretty + slot(k) })),
        };
      }),
    };
    if (!folder.pins.some((p) => p.media.length)) throw failure("error.emptyPin");
    const first = folder.pins[0];
    return {
      id: "pins",
      title: pins.length === 1 ? PBD.message("pin.title", { title: first.title || first.id })
        : PBD.message("pin.group", { count: pins.length }),
      root: "",
      folders: [folder],
      found: pins.length,
    };
  }

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
      if (msg.cmd === "boards") {
        listBoards(msg.user).then((boards) => reply({ boards }), (e) => reply({ error: errorState(e) }));
        return true;
      }
      if (msg.cmd !== "collect") return;
      reply({ ok: true });
      const { job, key, epoch } = msg;
      const ctrl = new AbortController();
      const changed = (ch, area) => {
        if (area === "local" && ch.collectEpoch && ch.collectEpoch.newValue !== epoch) ctrl.abort();
      };
      chrome.storage.onChanged.addListener(changed);
      const send = (type, fields) => chrome.runtime.sendMessage({ type, job, key, epoch, ...fields });
      const progress = (state) => {
        if (!ctrl.signal.aborted) send("progress", { state });
      };
      progress.signal = ctrl.signal;
      chrome.storage.local.get("collectEpoch").then(({ collectEpoch }) => {
        if (epoch !== collectEpoch) ctrl.abort();
        ctrl.signal.throwIfAborted();
        return msg.pins ? collectSinglePins(msg.pins, progress) : collectBoard(msg.board || location.href, progress);
      }).then((data) => send("collected", { data }), (e) => send("error", { error: errorState(e) }))
        .finally(() => chrome.storage.onChanged.removeListener(changed));
    });
  }
})();
