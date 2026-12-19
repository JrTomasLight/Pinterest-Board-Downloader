// Пояснения внутри служебных папок: что это за папка и откуда в ней файлы.
// В начале — метка UTF-8 (BOM), чтобы старый Блокнот Windows не показал кириллицу кракозябрами.
const README_TXT = "readme.txt";
function writeReadme(dir, locale, key) {
  const text = locale.t(key, {
    pins: locale.t("dir.pins"), gallery: locale.t("dir.gallery"), removed: locale.t("dir.removed"),
  });
  return writeText(dir, README_TXT, "\uFEFF" + text.replace(/\n/g, "\r\n"));
}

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
  var number = new Intl.NumberFormat(document.documentElement.lang).format;
  var compare = new Intl.Collator(document.documentElement.lang).compare;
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
      var c = document.createElement("span"); c.textContent = number(set.pins.length); b.append(c);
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
      return compare(a.t, b.t) || a.i - b.i;
    });
    shown = list;
    layout();
    count.textContent = (list.length === S.pins.length ? D.pins : D.found)
      .replace("{count}", number(list.length)).replace("{total}", number(S.pins.length));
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
    var b = document.createElement("b"); b.textContent = [p.n ? D.number + p.n : "", p.t].filter(Boolean).join(" · ") || "id " + p.id; info.append(b);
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
    var a = document.createElement("a"); a.href = p.link; a.target = "_blank"; a.rel = "noopener"; a.textContent = D.open;
    var o = document.createElement("a"); o.href = src(p, f); o.target = "_blank"; o.className = "f"; o.textContent = D.file;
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
function galleryHtml(view, locale = I18N.current) {
  const { t, lang } = locale;
  const label = (key) => esc(t("gallery." + key));
  const sets = view.sets.filter((set, i) => i === 0 || set.pins.length);
  const data = JSON.stringify({
    sets, pins: locale.template("gallery.pins"), found: locale.template("gallery.found"),
    number: t("gallery.number"), open: t("gallery.open"), file: t("gallery.file"),
  }).replace(/</g, "\\u003c");
  const secs = (view.subfolders || []).map((s) =>
    `<a href="../${esc(encodeURIComponent(s.dir))}/${esc(t("dir.gallery"))}/${GALLERY_HTML}">${esc(s.name)}</a>`).join("");
  const date = locale.date(new Date(), { day: "numeric", month: "long", year: "numeric" });
  const meta = [view.user ? esc(view.user) : "", esc(t("gallery.meta", { count: sets[0].pins.length })), esc(t("updated", { date })),
    view.url ? `<a href="${esc(view.url)}" target="_blank" rel="noopener">${label("open")}</a>` : ""].filter(Boolean).join(" · ");
  return `<!doctype html><html lang="${esc(lang)}" dir="${locale.dir || "ltr"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(view.title)}</title><style>${GALLERY_CSS}</style>
<header>${view.parentHref ? `<a class="back" href="${esc(view.parentHref)}">${label("back")}</a><br>` : ""}<h1>${esc(view.title)}</h1>
<div class="meta">${meta}</div>${secs ? `<nav class="secs">${secs}</nav>` : ""}<div class="tabs" id="tabs"></div></header>
<div class="bar">
<input type="search" id="q" placeholder="${label("search")}" autocomplete="off">
<select id="sort" title="${label("sort")}"><option value="board">${esc(view.sortFirst || t("gallery.board"))}</option><option value="old">${esc(view.sortSecond || t("gallery.old"))}</option><option value="title">${label("title")}</option></select>
<div class="seg"><button class="on" data-k="all">${label("all")}</button><button data-k="img">${label("images")}</button><button data-k="vid">${esc(t("video"))}</button></div>
<label class="size" title="${label("size")}">▦ <input type="range" id="size" min="140" max="420" step="20" value="236"></label>
<span class="count" id="count"></span>
</div>
<p class="note" id="note"></p>
<main><div class="grid" id="grid"></div><div class="empty" id="empty">${label("empty")}</div></main>
<div class="lb" id="lb"><div class="stage"></div><button class="nav prev" aria-label="${label("prev")}">‹</button><button class="nav next" aria-label="${label("next")}">›</button><button class="x" aria-label="${label("close")}">✕</button><div class="info"></div></div>
<script type="application/json" id="data">${data}</script>
<script>${GALLERY_JS}</script>
</html>`;
}

// Файлы пинов, лежащие в папке (без списка с Pinterest), — пинами для галереи: файлы одного пина
// (карусель _01, _02) вместе. parse(stem) → { id, n, t } или null; newest — сначала свежие файлы.
async function pinsFromDir(dir, parse, newest) {
  const byId = new Map();
  for await (const [name, h] of dir.entries()) {
    if (h.kind !== "file" || !MEDIA_EXT.test(name)) continue;
    const info = parse(name.replace(/\.[^.]+$/, ""));
    if (!info) continue;
    const file = await h.getFile();
    if (!file.size) continue;
    let p = byId.get(info.id);
    if (!p) {
      p = { n: info.n || "", id: info.id, t: info.t || "", link: PBD.pinLink(info.id), f: [], time: 0 };
      byId.set(info.id, p);
    }
    p.f.push(name);
    if (newest) p.time = Math.max(p.time, file.lastModified);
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
  stem = stem.replace(/ \(\d+\)$/, "");
  const m = stem.match(/^(?:(.*) - )?([A-Za-z0-9_-]{6,}?)(?:_\d{2})?$/);
  return m ? { id: m[2], t: m[1] || "" } : null;
};

async function removedPins(dir, known) {
  const pins = [];
  for (const removed of await serviceDirs(dir, "dir.removed")) {
    pins.push(...await pinsFromDir(removed, (stem) => parseRemoved(stem, known), false));
  }
  return pins;
}

// Галерея папки «Отдельные пины»: всё, что в ней лежит, сначала скачанное последним.
async function writeSinglesGallery(path, enabled, locale) {
  const dir = await getDir(path);
  const gallery = await dir.getDirectoryHandle(locale.t("dir.gallery"), { create: true });
  if (!enabled) {
    await removeGenerated(gallery, GALLERY_HTML);
    return;
  }
  const pins = await pinsFromDir(dir, parseSingle, true);
  await writeText(gallery, GALLERY_HTML, galleryHtml({
    title: locale.t("dir.single"), sortFirst: locale.t("gallery.recent"), sortSecond: locale.t("gallery.first"),
    sets: [{ label: locale.t("pins"), dir: "../", pins }],
  }, locale));
}

// При скачивании одного раздела галерею всей доски не пересобираем.
// Если раздел сменил язык, исправляем только ссылку на его галерею.
async function updateSectionLink(board, folder, locale) {
  const parent = await getDir(board.root);
  const section = esc(encodeURIComponent(folder.path.slice(board.root.length + 1)));
  const link = (name) => `<a href="../${section}/${esc(name)}/${GALLERY_HTML}">`;
  const target = link(locale.t("dir.gallery"));
  for (const dir of await serviceDirs(parent, "dir.gallery", locale)) {
    const file = await fileIfPresent(dir, GALLERY_HTML);
    if (!file) continue;
    const html = await (await file.getFile()).text();
    let next = html;
    for (const name of I18N.names("dir.gallery")) next = next.replace(link(name), () => target);
    if (next !== html) await writeText(dir, GALLERY_HTML, next);
  }
}

async function writeGalleries(board, s) {
  const locale = I18N.forLanguage(board.language);
  const { t } = locale;
  for (const folder of board.folders) {
    if (folder.skip) continue;
    if (folder.single) {
      await writeSinglesGallery(folder.path, s.gallery, locale).catch(() => {}); // галерея — не повод считать загрузку неудачной
      continue;
    }
    const dir = await getDir(folder.path);
    const gallery = await dir.getDirectoryHandle(locale.t("dir.gallery"), { create: true });
    await writeReadme(gallery, locale, "readme.gallery");
    await writeReadme(await dir.getDirectoryHandle(t("dir.removed"), { create: true }), locale, "readme.removed");
    // у раздела — ссылка «← Вся доска», если вся доска тоже скачана
    const parent = folder !== board.folders[0] && !board.folders[0].skip ? `../../${t("dir.gallery")}/${GALLERY_HTML}` : "";
    if (s.gallery) {
      const pins = folder.pins.map((p) => ({ n: p.n, id: p.id, t: p.title || "", link: p.link, f: p.files.filter(Boolean) }))
        .filter((p) => p.f.length);
      await writeText(gallery, GALLERY_HTML, galleryHtml({
        title: folder.title, user: board.user, url: board.url, parentHref: parent, subfolders: folder.subfolders,
        sets: [
          { label: t("gallery.on"), dir: `../${encodeURI(t("dir.pins"))}/`, pins },
          { label: t("gallery.removed"), note: t("gallery.note"), dir: `../${encodeURI(t("dir.removed"))}/`, pins: await removedPins(dir, board.known) },
        ],
      }, locale));
      if (board.section && !board.previous?.section) await updateSectionLink(board, folder, locale);
    }
    else await removeGenerated(gallery, GALLERY_HTML);
    const list = folder.pins.map((p) => ({ n: p.n, id: p.id, title: p.title, link: p.link, files: p.files.filter(Boolean) }));
    await writeText(gallery, "pins.json", JSON.stringify(list, null, 1));
  }
}

// _галерея/board.json: ссылка на доску — по ней доску можно обновить из списка «Мои доски».
// Если скачивался один раздел, а доска уже записана целиком, запись не трогаем.
async function saveBoardInfo(board, r) {
  if (!board.url || (board.folders[0] && board.folders[0].single)) return;
  const prev = board.previous;
  if (board.section && prev && !prev.section) return;
  const locale = I18N.forLanguage(board.language);
  const dir = await getDir(board.root);
  if (board.section) await migrateDir(dir, "dir.gallery", locale);
  const gallery = await dir.getDirectoryHandle(locale.t("dir.gallery"), { create: true });
  // В библиотеке виден день обновления. При повторной сверке в тот же
  // день без изменений не переписываем board.json ради нового времени.
  const sections = prev ? prev.sections || [prev] : [];
  const previous = board.section ? sections.find((s) => s.section === board.section) : prev;
  const now = Date.now();
  const sameDay = previous && new Date(previous.updatedAt).toDateString() === new Date(now).toDateString();
  const info = {
    url: board.url, id: board.id, title: board.title, user: board.user, section: board.section || null,
    files: r.done, total: r.total, failed: r.failed, order: board.order, found: board.found,
    updatedAt: sameDay && !r.fresh ? previous.updatedAt : now,
  };
  if (board.section) {
    if (prev?.sections && JSON.stringify(info) === JSON.stringify(previous)) return;
    info.sections = [...sections.filter((s) => s.section !== board.section), { ...info }];
  }
  await writeText(gallery, BOARD_INFO, JSON.stringify(info, null, 1));
}
