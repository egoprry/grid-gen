(() => {
  "use strict";

  // ---------- Config ----------

  const MIN_SIZE = 2;
  const MAX_SIZE = 40;
  const MAX_BYTES = 5 * 1024 * 1024;
  const DEFAULTS = { cols: 10, rows: 10, xLabel: "X axis", yLabel: "Y axis" };
  const WATERMARK = "@egoprry";
  const PRELOAD_DIR = "preload-images/";
  const FONT = 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const INK = "#000";
  const LINE = "#dcdcdc";
  const IMAGE_EXT = /\.(png|svg|jpe?g|jfif|webp|gif|avif|bmp|ico)$/i;
  const EXPORT_LONG_SIDE = 3000; // px, minimum long side of a saved image
  const DOCK_MIN_WIDTH = 900; // from this window width the panel sits beside the grid
  const PANEL_SPACE = 316; // panel width + its margin

  // ---------- State ----------

  // An item is one image. x/y are 0-based grid coordinates from the bottom-left,
  // or null while the image sits in the tray.
  const state = {
    cols: DEFAULTS.cols,
    rows: DEFAULTS.rows,
    xLabel: DEFAULTS.xLabel,
    yLabel: DEFAULTS.yLabel,
    items: [],
    selected: null, // item id
    hover: null, // item id
    drag: null, // { item, sx, sy, px, py, moved }
    hint: null, // { x, y, occupied } drop target
    editing: null, // "x" | "y"
    panelMoved: false, // the user dragged the panel, so it floats instead of docking
  };
  let nextId = 1;
  let loadToken = 0;
  let labelBoxes = { x: null, y: null };

  const $ = (id) => document.getElementById(id);
  const stage = $("stage");
  const canvas = $("board");
  const ctx = canvas.getContext("2d");
  const labelEdit = $("labelEdit");
  const removeBtn = $("removeBtn");
  const tray = $("tray");

  // ---------- Geometry (shared by the screen and the saved image) ----------

  function layout(W, H) {
    const compact = W < 600;
    const pad = compact ? 14 : 28;
    const gutter = compact ? 48 : 56;
    const font = compact ? 13 : 15;
    // Units are always square: the grid grows to the largest size that fits the free
    // area (next to the panel when it is docked) and is centred in it.
    const availW = Math.max(40, W - dockWidth(W) - gutter - pad);
    const availH = Math.max(40, H - gutter - pad);
    const cell = Math.min(availW / state.cols, availH / state.rows);
    const gw = cell * state.cols;
    const gh = cell * state.rows;
    const gx = gutter + (availW - gw) / 2;
    const gy = pad + (availH - gh) / 2;
    return { W, H, pad, gutter, font, gx, gy, gw, gh, cw: cell, ch: cell };
  }

  function dockWidth(W) {
    const open = !document.body.classList.contains("panel-closed");
    return W >= DOCK_MIN_WIDTH && open && !state.panelMoved ? PANEL_SPACE : 0;
  }

  // The saved image is the grid with its labels and margins, without the empty
  // screen space around it, so it looks the same whatever the window shape.
  function exportLayout(L) {
    return { ...L, W: L.gutter + L.gw + L.pad, H: L.pad + L.gh + L.gutter, gx: L.gutter, gy: L.pad };
  }

  function viewSize() {
    return { W: canvas.clientWidth, H: canvas.clientHeight };
  }

  function currentLayout() {
    const { W, H } = viewSize();
    return layout(W, H);
  }

  function cellRect(L, x, y) {
    return { left: L.gx + x * L.cw, top: L.gy + (state.rows - 1 - y) * L.ch, w: L.cw, h: L.ch };
  }

  function cellAt(L, px, py) {
    if (px < L.gx || py < L.gy || px >= L.gx + L.gw || py >= L.gy + L.gh) return null;
    const x = Math.min(state.cols - 1, Math.floor((px - L.gx) / L.cw));
    const y = state.rows - 1 - Math.min(state.rows - 1, Math.floor((py - L.gy) / L.ch));
    return { x, y };
  }

  const itemById = (id) => state.items.find((i) => i.id === id) || null;
  const itemAt = (x, y) => state.items.find((i) => i.x === x && i.y === y) || null;
  const isPlaced = (item) => item.x !== null;

  function firstFreeCell() {
    for (let y = state.rows - 1; y >= 0; y--) {
      for (let x = 0; x < state.cols; x++) if (!itemAt(x, y)) return { x, y };
    }
    return null;
  }

  // ---------- Drawing ----------

  function fitFont(c, text, weight, size, maxWidth) {
    c.font = `${weight} ${size}px ${FONT}`;
    const w = c.measureText(text).width;
    if (w > maxWidth && w > 0) {
      size *= maxWidth / w;
      c.font = `${weight} ${size}px ${FONT}`;
    }
    return c.measureText(text).width;
  }

  function drawImageInCell(c, item, r, cx, cy) {
    // Fill the unit as far as the image's shape allows, leaving a hairline of air.
    const inset = Math.max(1, Math.min(r.w, r.h) * 0.03);
    const bw = r.w - inset * 2;
    const bh = r.h - inset * 2;
    const crop = item.crop;
    const iw = crop ? crop.sw : item.img.naturalWidth || 300;
    const ih = crop ? crop.sh : item.img.naturalHeight || 300;
    const s = Math.min(bw / iw, bh / ih);
    const w = iw * s;
    const h = ih * s;
    const dx = (cx ?? r.left + r.w / 2) - w / 2;
    const dy = (cy ?? r.top + r.h / 2) - h / 2;
    if (crop) c.drawImage(item.img, crop.sx, crop.sy, crop.sw, crop.sh, dx, dy, w, h);
    else c.drawImage(item.img, dx, dy, w, h);
  }

  // Draws the whole board. `scale` is device pixels per CSS pixel. With
  // `forExport`, editor-only chrome (hover, selection, drag state) is skipped.
  function draw(c, L, scale, forExport) {
    const snap = (v) => Math.round(v * scale) / scale;
    const hair = Math.max(1, Math.round(scale)) / scale; // 1 CSS px, on device pixels
    const axis = hair * 2;

    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = "high";
    c.fillStyle = "#fff";
    c.fillRect(0, 0, L.W, L.H);

    if (!forExport && !state.drag?.moved) {
      const hov = itemById(state.hover);
      if (hov && isPlaced(hov)) {
        const r = cellRect(L, hov.x, hov.y);
        c.fillStyle = "#f5f5f5";
        c.fillRect(r.left, r.top, r.w, r.h);
      }
    }

    // Watermark
    c.save();
    c.beginPath();
    c.rect(L.gx, L.gy, L.gw, L.gh);
    c.clip();
    fitFont(c, WATERMARK, 800, L.gh * 0.4, L.gw * 0.78);
    c.fillStyle = "rgba(0, 0, 0, 0.02)";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(WATERMARK, L.gx + L.gw / 2, L.gy + L.gh / 2);
    c.restore();

    // Grid lines
    const left = snap(L.gx);
    const top = snap(L.gy);
    const right = snap(L.gx + L.gw);
    const bottom = snap(L.gy + L.gh);
    c.fillStyle = LINE;
    for (let i = 1; i <= state.cols; i++) {
      const x = i === state.cols ? right - hair : snap(L.gx + i * L.cw);
      c.fillRect(x, top, hair, bottom - top);
    }
    for (let j = 0; j < state.rows; j++) {
      c.fillRect(left, snap(L.gy + j * L.ch), right - left, hair);
    }
    // Axes
    c.fillStyle = INK;
    c.fillRect(left - axis, top, axis, bottom - top + axis);
    c.fillRect(left - axis, bottom, right - left + axis, axis);

    // Images
    const dragging = !forExport && state.drag?.moved ? state.drag : null;
    for (const item of state.items) {
      if (!isPlaced(item) || (dragging && dragging.item === item)) continue;
      drawImageInCell(c, item, cellRect(L, item.x, item.y));
    }

    if (!forExport) {
      const sel = itemById(state.selected);
      if (sel && isPlaced(sel) && !dragging) {
        const r = cellRect(L, sel.x, sel.y);
        c.strokeStyle = INK;
        c.lineWidth = 1.5;
        c.strokeRect(r.left + 1, r.top + 1, r.w - 2, r.h - 2);
      }
      if (state.hint) {
        const r = cellRect(L, state.hint.x, state.hint.y);
        c.fillStyle = "rgba(0, 0, 0, 0.05)";
        c.fillRect(r.left, r.top, r.w, r.h);
        c.strokeStyle = INK;
        c.lineWidth = 1.5;
        c.setLineDash(state.hint.occupied ? [4, 3] : []);
        c.strokeRect(r.left + 1, r.top + 1, r.w - 2, r.h - 2);
        c.setLineDash([]);
      }
      if (dragging) {
        c.globalAlpha = 0.85;
        drawImageInCell(c, dragging.item, { w: L.cw, h: L.ch }, dragging.px, dragging.py);
        c.globalAlpha = 1;
      }
    }

    // Axis labels
    c.textAlign = "center";
    c.textBaseline = "middle";
    const xc = { x: L.gx + L.gw / 2, y: L.gy + L.gh + axis + (L.gutter - axis) / 2 };
    const yc = { x: L.gx - axis - (L.gutter - axis) / 2, y: L.gy + L.gh / 2 };
    const label = (axisName, text, maxWidth) => {
      const empty = !text.trim();
      if (state.editing === axisName && !forExport) return 60;
      if (empty && forExport) return 0;
      const shown = empty ? "Add label" : text;
      const w = fitFont(c, shown, 600, L.font, maxWidth);
      c.fillStyle = empty ? "#b5b5b5" : INK;
      c.fillText(shown, 0, 0);
      return w;
    };

    c.save();
    c.translate(xc.x, xc.y);
    const xw = label("x", state.xLabel, L.gw);
    c.restore();

    c.save();
    c.translate(yc.x, yc.y);
    c.rotate(-Math.PI / 2);
    const yw = label("y", state.yLabel, L.gh);
    c.restore();

    if (!forExport) {
      labelBoxes = {
        x: { cx: xc.x, cy: xc.y, w: Math.max(xw, 60) + 24, h: 32 },
        y: { cx: yc.x, cy: yc.y, w: 32, h: Math.max(yw, 60) + 24 },
      };
    }
  }

  let renderQueued = false;
  function render() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      const { W, H } = viewSize();
      if (!W || !H) return;
      const dpr = window.devicePixelRatio || 1;
      const pw = Math.round(W * dpr);
      const ph = Math.round(H * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const L = layout(W, H);
      document.documentElement.style.setProperty("--pad", L.pad + "px");
      document.documentElement.style.setProperty("--gutter", L.gutter + "px");
      draw(ctx, L, dpr, false);
      positionRemoveBtn(L);
    });
  }

  function positionRemoveBtn(L) {
    const target = state.drag?.moved ? null : itemById(state.selected) || itemById(state.hover);
    if (!target || !isPlaced(target)) {
      removeBtn.hidden = true;
      return;
    }
    const r = cellRect(L, target.x, target.y);
    const roomy = r.w >= 44 && r.h >= 44;
    const x = roomy ? r.left + r.w - 14 : r.left + r.w;
    const y = roomy ? r.top + 14 : r.top;
    removeBtn.style.left = canvas.offsetLeft + Math.min(L.W - 11, x) + "px";
    removeBtn.style.top = canvas.offsetTop + Math.max(11, y) + "px";
    removeBtn.dataset.id = target.id;
    removeBtn.hidden = false;
  }

  // ---------- Toast ----------

  let toastTimer = 0;
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
  }

  // ---------- Items ----------

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Image failed to load"));
      img.src = src;
    });
  }

  // Bounding box of the visible (non-transparent) pixels, so empty margins inside an
  // image file do not shrink it on the grid. Returns null when there is nothing to trim.
  function visibleBounds(img) {
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    if (!iw || !ih) return null;
    const k = Math.min(1, 256 / Math.max(iw, ih));
    const w = Math.max(1, Math.round(iw * k));
    const h = Math.max(1, Math.round(ih * k));
    const probe = document.createElement("canvas");
    probe.width = w;
    probe.height = h;
    const pc = probe.getContext("2d", { willReadFrequently: true });
    let data;
    try {
      pc.drawImage(img, 0, 0, w, h);
      data = pc.getImageData(0, 0, w, h).data;
    } catch {
      return null;
    }
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] > 8) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) return null;
    const sx = Math.max(0, Math.floor((x0 - 1) / k));
    const sy = Math.max(0, Math.floor((y0 - 1) / k));
    const ex = Math.min(iw, Math.ceil((x1 + 2) / k));
    const ey = Math.min(ih, Math.ceil((y1 + 2) / k));
    if (sx === 0 && sy === 0 && ex === iw && ey === ih) return null;
    return { sx, sy, sw: ex - sx, sh: ey - sy };
  }

  function addItem(name, src, img) {
    const item = { id: nextId++, name, src, img, crop: visibleBounds(img), x: null, y: null };
    state.items.push(item);
    return item;
  }

  function place(item, x, y) {
    item.x = x;
    item.y = y;
  }

  function unplace(item) {
    item.x = item.y = null;
    // Returned images go to the front of the tray so they are easy to find.
    state.items.splice(state.items.indexOf(item), 1);
    state.items.unshift(item);
    if (state.selected === item.id) state.selected = null;
    if (state.hover === item.id) state.hover = null;
  }

  function placeInFirstFree(item) {
    const cell = firstFreeCell();
    if (!cell) {
      toast("The grid is full. Increase its size or remove an image.");
      return false;
    }
    place(item, cell.x, cell.y);
    return true;
  }

  function deleteItem(item) {
    state.items.splice(state.items.indexOf(item), 1);
    if (state.selected === item.id) state.selected = null;
    if (state.hover === item.id) state.hover = null;
  }

  function changed() {
    renderTray();
    render();
  }

  // ---------- Uploads ----------

  const readAs = (file, how) =>
    new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr[how](file);
    });

  async function addFiles(fileList, dropCell) {
    const files = [...fileList];
    const problems = [];
    let target = dropCell;
    for (const file of files) {
      // Any image the browser can decode is accepted; whether it really decodes is
      // checked when it loads below.
      const isSvg = file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
      const isImage = isSvg || file.type.startsWith("image/") || IMAGE_EXT.test(file.name);
      if (!isImage) {
        problems.push(`${file.name}: not an image file`);
        continue;
      }
      if (file.size > MAX_BYTES) {
        problems.push(`${file.name}: larger than 5 MB`);
        continue;
      }
      try {
        const src = isSvg
          ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(await readAs(file, "readAsText"))
          : await readAs(file, "readAsDataURL");
        const item = addItem(file.name, src, await loadImage(src));
        if (target) {
          // Dropped on the grid: use that unit if it is free, else the next free one.
          if (!itemAt(target.x, target.y)) place(item, target.x, target.y);
          else placeInFirstFree(item);
          target = firstFreeCell();
        }
      } catch {
        problems.push(`${file.name}: this browser cannot display that image`);
      }
    }
    changed();
    if (problems.length) toast(problems.length === 1 ? problems[0] : `${problems.length} files skipped. ${problems[0]}`);
  }

  // ---------- Preloaded images ----------

  // preload-images/manifest.js sets window.GRID_PRELOAD to a list of entries:
  //   "file.png"                      -> starts in the tray
  //   { file: "file.png", x: 1, y: 1 } -> starts on the grid (1-based, from the bottom-left)
  async function loadPreloads() {
    const token = ++loadToken;
    const entries = Array.isArray(window.GRID_PRELOAD) ? window.GRID_PRELOAD : [];
    const loaded = await Promise.all(
      entries.map(async (entry) => {
        const file = typeof entry === "string" ? entry : entry && entry.file;
        if (!file) return null;
        try {
          const src = PRELOAD_DIR + file;
          return { entry, file, src, img: await loadImage(src) };
        } catch {
          console.warn(`grid-gen: could not preload ${file}`);
          return null;
        }
      })
    );
    if (token !== loadToken) return; // a reset happened while loading
    for (const p of loaded) {
      if (!p) continue;
      const item = addItem(p.file, p.src, p.img);
      const x = Number(p.entry.x) - 1;
      const y = Number(p.entry.y) - 1;
      const valid = Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < state.cols && y < state.rows;
      if (valid && !itemAt(x, y)) place(item, x, y);
    }
    changed();
  }

  // ---------- Tray ----------

  const X_ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>';

  function renderTray() {
    const items = state.items.filter((i) => !isPlaced(i));
    $("trayCount").textContent = `Tray (${items.length})`;
    tray.textContent = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "tray-empty";
      empty.textContent = "No images waiting. Add some above.";
      tray.append(empty);
      return;
    }
    for (const item of items) {
      const el = document.createElement("div");
      el.className = "thumb";
      el.dataset.id = item.id;
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", `Place ${item.name} on the grid`);
      el.title = item.name;
      const img = document.createElement("img");
      img.src = item.src;
      img.alt = "";
      img.draggable = false;
      const del = document.createElement("button");
      del.type = "button";
      del.className = "thumb-x";
      del.title = "Delete image";
      del.setAttribute("aria-label", `Delete ${item.name}`);
      del.innerHTML = X_ICON;
      el.append(img, del);
      tray.append(el);
    }
  }

  let suppressTrayClick = false;

  function trayActivate(e) {
    const thumb = e.target.closest(".thumb");
    if (!thumb) return;
    const item = itemById(Number(thumb.dataset.id));
    if (!item) return;
    if (e.target.closest(".thumb-x")) {
      deleteItem(item);
      changed();
      return;
    }
    if (suppressTrayClick) return;
    if (placeInFirstFree(item)) {
      state.selected = item.id;
      changed();
    }
  }

  tray.addEventListener("click", trayActivate);
  tray.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("thumb")) {
      e.preventDefault();
      trayActivate(e);
    }
  });

  // Mouse / pen: drag a tray image straight onto a grid unit. (Touch uses tap-to-place
  // so the tray can still be scrolled.)
  tray.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch" || e.button !== 0 || e.target.closest(".thumb-x")) return;
    const thumb = e.target.closest(".thumb");
    const item = thumb && itemById(Number(thumb.dataset.id));
    if (!item) return;
    e.preventDefault();
    const d = { sx: e.clientX, sy: e.clientY, ghost: null };

    const cellUnder = (ev) => {
      if (document.elementFromPoint(ev.clientX, ev.clientY) !== canvas) return null;
      const b = canvas.getBoundingClientRect();
      return cellAt(currentLayout(), ev.clientX - b.left, ev.clientY - b.top);
    };
    const move = (ev) => {
      if (!d.ghost) {
        if (Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) < 5) return;
        d.ghost = document.createElement("img");
        d.ghost.src = item.src;
        d.ghost.className = "drag-ghost";
        document.body.append(d.ghost);
        document.body.classList.toggle("dragging-item", true);
      }
      d.ghost.style.left = ev.clientX + "px";
      d.ghost.style.top = ev.clientY + "px";
      const cell = cellUnder(ev);
      state.hint = cell && { ...cell, occupied: !!itemAt(cell.x, cell.y) };
      render();
    };
    const end = (ev) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      state.hint = null;
      if (d.ghost) {
        d.ghost.remove();
        document.body.classList.toggle("dragging-item", false);
        suppressTrayClick = true;
        setTimeout(() => (suppressTrayClick = false), 0);
        const cell = ev.type === "pointerup" ? cellUnder(ev) : null;
        if (cell) {
          if (itemAt(cell.x, cell.y)) toast("That unit is already taken.");
          else {
            place(item, cell.x, cell.y);
            state.selected = item.id;
          }
        }
        changed();
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  });

  // ---------- Board interaction ----------

  function localPoint(e) {
    const b = canvas.getBoundingClientRect();
    return { px: e.clientX - b.left, py: e.clientY - b.top };
  }

  function labelAt(px, py) {
    for (const axis of ["x", "y"]) {
      const b = labelBoxes[axis];
      if (b && Math.abs(px - b.cx) <= b.w / 2 && Math.abs(py - b.cy) <= b.h / 2) return axis;
    }
    return null;
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if (state.editing) commitLabelEdit();
    const { px, py } = localPoint(e);
    const L = currentLayout();
    const cell = cellAt(L, px, py);
    const item = cell && itemAt(cell.x, cell.y);
    if (item) {
      const r = cellRect(L, item.x, item.y);
      state.drag = {
        item,
        pointerId: e.pointerId,
        sx: px,
        sy: py,
        // keep the grab point steady under the pointer
        ox: r.left + r.w / 2 - px,
        oy: r.top + r.h / 2 - py,
        px: r.left + r.w / 2,
        py: r.top + r.h / 2,
        moved: false,
      };
      canvas.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    state.selected = null;
    const axis = labelAt(px, py);
    if (axis) {
      e.preventDefault();
      startLabelEdit(axis);
    }
    render();
  });

  canvas.addEventListener("pointermove", (e) => {
    const { px, py } = localPoint(e);
    const L = currentLayout();
    const d = state.drag;
    if (d && d.pointerId === e.pointerId) {
      if (!d.moved && Math.hypot(px - d.sx, py - d.sy) < 5) return;
      if (!d.moved) document.body.classList.toggle("dragging-item", true);
      d.moved = true;
      d.px = px + d.ox;
      d.py = py + d.oy;
      const cell = cellAt(L, px, py);
      const occupant = cell && itemAt(cell.x, cell.y);
      state.hint = cell && { ...cell, occupied: !!occupant && occupant !== d.item };
      canvas.style.cursor = "grabbing";
      render();
      return;
    }
    if (e.pointerType !== "mouse") return;
    const cell = cellAt(L, px, py);
    const item = cell && itemAt(cell.x, cell.y);
    const hover = item ? item.id : null;
    canvas.style.cursor = item ? "grab" : labelAt(px, py) ? "text" : "default";
    if (hover !== state.hover) {
      state.hover = hover;
      render();
    }
  });

  function endDrag(e, cancelled) {
    const d = state.drag;
    if (!d || d.pointerId !== e.pointerId) return;
    state.drag = null;
    state.hint = null;
    document.body.classList.toggle("dragging-item", false);
    canvas.style.cursor = "default";
    if (!d.moved) {
      if (!cancelled) state.selected = state.selected === d.item.id ? null : d.item.id;
    } else if (!cancelled) {
      const { px, py } = localPoint(e);
      const cell = cellAt(currentLayout(), px, py);
      if (cell) {
        const occupant = itemAt(cell.x, cell.y);
        // Two images never share a unit: dropping on a taken unit swaps them.
        if (occupant && occupant !== d.item) place(occupant, d.item.x, d.item.y);
        place(d.item, cell.x, cell.y);
        state.selected = d.item.id;
      }
    }
    render();
  }
  canvas.addEventListener("pointerup", (e) => endDrag(e, false));
  canvas.addEventListener("pointercancel", (e) => endDrag(e, true));

  canvas.addEventListener("pointerleave", (e) => {
    if (e.relatedTarget === removeBtn || state.hover === null) return;
    state.hover = null;
    render();
  });
  removeBtn.addEventListener("pointerleave", (e) => {
    if (e.relatedTarget === canvas || state.hover === null) return;
    state.hover = null;
    render();
  });
  removeBtn.addEventListener("click", () => {
    const item = itemById(Number(removeBtn.dataset.id));
    if (!item) return;
    unplace(item);
    changed();
  });

  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input, textarea") || $("resetDialog").open) return;
    const item = itemById(state.selected);
    if (!item || !isPlaced(item)) return;
    const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
    if (e.key === "Delete" || e.key === "Backspace") {
      unplace(item);
      changed();
    } else if (e.key === "Escape") {
      state.selected = null;
      render();
    } else if (moves[e.key]) {
      const x = item.x + moves[e.key][0];
      const y = item.y + moves[e.key][1];
      if (x >= 0 && y >= 0 && x < state.cols && y < state.rows && !itemAt(x, y)) {
        place(item, x, y);
        render();
      }
    } else return;
    e.preventDefault();
  });

  // Files dragged in from the desktop
  window.addEventListener("dragover", (e) => {
    if ([...(e.dataTransfer?.types || [])].includes("Files")) e.preventDefault();
  });
  window.addEventListener("drop", (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    let cell = null;
    if (e.target === canvas) {
      const { px, py } = localPoint(e);
      cell = cellAt(currentLayout(), px, py);
    }
    addFiles(e.dataTransfer.files, cell);
  });

  $("fileInput").addEventListener("change", (e) => {
    addFiles(e.target.files, null);
    e.target.value = "";
  });

  // ---------- Axis labels ----------

  const labelInputs = { x: $("xLabel"), y: $("yLabel") };
  const labelKey = { x: "xLabel", y: "yLabel" };

  function startLabelEdit(axis) {
    const L = currentLayout();
    const box = labelBoxes[axis];
    state.editing = axis;
    labelEdit.value = state[labelKey[axis]];
    labelEdit.placeholder = axis === "x" ? "X axis label" : "Y axis label";
    labelEdit.classList.toggle("is-y", axis === "y");
    labelEdit.style.width = Math.max(120, Math.min(axis === "x" ? L.gw : L.gh, 300)) + "px";
    labelEdit.style.fontSize = L.font + "px";
    labelEdit.style.left = canvas.offsetLeft + box.cx + "px";
    labelEdit.style.top = canvas.offsetTop + box.cy + "px";
    labelEdit.hidden = false;
    labelEdit.focus();
    labelEdit.select();
    render();
  }

  function commitLabelEdit(revert) {
    const axis = state.editing;
    if (!axis) return;
    state.editing = null;
    if (!revert) setLabel(axis, labelEdit.value);
    labelEdit.hidden = true;
    render();
  }

  function setLabel(axis, value) {
    state[labelKey[axis]] = value;
    if (labelInputs[axis].value !== value) labelInputs[axis].value = value;
    render();
  }

  labelEdit.addEventListener("blur", () => commitLabelEdit(false));
  labelEdit.addEventListener("keydown", (e) => {
    if (e.key === "Enter") commitLabelEdit(false);
    else if (e.key === "Escape") commitLabelEdit(true);
  });
  for (const axis of ["x", "y"]) {
    labelInputs[axis].addEventListener("input", (e) => setLabel(axis, e.target.value));
  }

  // ---------- Grid size ----------

  const clampSize = (n) => Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(Number(n)) || MIN_SIZE));

  function syncSizeControls() {
    $("colsRange").value = state.cols;
    $("rowsRange").value = state.rows;
    $("colsOut").textContent = state.cols;
    $("rowsOut").textContent = state.rows;
  }

  function setSize(cols, rows) {
    state.cols = clampSize(cols);
    state.rows = clampSize(rows);
    const evicted = state.items.filter((i) => isPlaced(i) && (i.x >= state.cols || i.y >= state.rows));
    evicted.forEach(unplace);
    if (evicted.length) {
      toast(`${evicted.length} image${evicted.length > 1 ? "s" : ""} no longer fit and moved back to the tray.`);
    }
    syncSizeControls();
    changed();
  }

  $("colsRange").addEventListener("input", (e) => setSize(e.target.value, state.rows));
  $("rowsRange").addEventListener("input", (e) => setSize(state.cols, e.target.value));
  document.querySelectorAll(".step").forEach((btn) =>
    btn.addEventListener("click", () => {
      const delta = Number(btn.dataset.delta);
      if (btn.dataset.step === "cols") setSize(state.cols + delta, state.rows);
      else setSize(state.cols, state.rows + delta);
    })
  );

  // ---------- Save image ----------

  async function saveImage() {
    if (state.editing) commitLabelEdit(false);
    const { W, H } = viewSize();
    const dpr = window.devicePixelRatio || 1;
    const E = exportLayout(layout(W, H));
    const longSide = Math.max(E.W, E.H);
    const scale = Math.min(Math.max(dpr, 2, EXPORT_LONG_SIDE / longSide), 8000 / longSide);
    try {
      if (document.fonts?.ready) await document.fonts.ready;
      const out = document.createElement("canvas");
      out.width = Math.round(E.W * scale);
      out.height = Math.round(E.H * scale);
      // Same draw routine and same grid geometry as the screen, at a higher pixel density.
      draw(out.getContext("2d"), E, scale, true);
      const blob = await new Promise((resolve) => out.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("No image data");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `grid-${state.cols}x${state.rows}.png`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      toast("Image saved.");
    } catch (err) {
      console.error(err);
      toast(
        location.protocol === "file:"
          ? "Saving needs the site to be served over http (not opened as a file)."
          : "Could not save the image."
      );
    }
  }
  $("saveBtn").addEventListener("click", saveImage);

  // ---------- Reset ----------

  function reset() {
    Object.assign(state, { ...DEFAULTS, items: [], selected: null, hover: null, drag: null, hint: null, editing: null });
    labelEdit.hidden = true;
    labelInputs.x.value = state.xLabel;
    labelInputs.y.value = state.yLabel;
    syncSizeControls();
    changed();
    loadPreloads();
  }

  const resetDialog = $("resetDialog");
  $("resetBtn").addEventListener("click", () => {
    resetDialog.returnValue = "cancel";
    resetDialog.showModal();
  });
  resetDialog.addEventListener("close", () => {
    if (resetDialog.returnValue === "reset") {
      reset();
      toast("Grid reset.");
    }
  });

  // ---------- Panel ----------

  const setPanel = (open) => {
    document.body.classList.toggle("panel-closed", !open);
    render();
  };
  $("closePanel").addEventListener("click", () => setPanel(false));
  $("openPanel").addEventListener("click", () => setPanel(true));

  // Drag the panel by its header. Until it is moved it keeps its CSS position.
  const panel = $("panel");

  function movePanelTo(left, top) {
    const w = panel.offsetWidth;
    const h = panel.offsetHeight;
    left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
    top = Math.max(8, Math.min(window.innerHeight - h - 8, top));
    Object.assign(panel.style, { left: left + "px", top: top + "px", right: "auto", bottom: "auto", width: w + "px" });
    if (!state.panelMoved) {
      state.panelMoved = true;
      render();
    }
  }

  function dockPanel() {
    panel.removeAttribute("style");
    state.panelMoved = false;
    render();
  }
  // Double-click the header to send a moved panel back to its place.
  $("panelHead").addEventListener("dblclick", (e) => {
    if (!e.target.closest("button, a")) dockPanel();
  });

  $("panelHead").addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest("button, a")) return;
    const head = e.currentTarget;
    const box = panel.getBoundingClientRect();
    const dx = e.clientX - box.left;
    const dy = e.clientY - box.top;
    head.setPointerCapture(e.pointerId);
    panel.classList.add("is-moving");
    const move = (ev) => movePanelTo(ev.clientX - dx, ev.clientY - dy);
    const end = () => {
      panel.classList.remove("is-moving");
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", end);
      head.removeEventListener("pointercancel", end);
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", end);
    head.addEventListener("pointercancel", end);
    e.preventDefault();
  });

  let lastWidth = window.innerWidth;
  window.addEventListener("resize", () => {
    if (!state.panelMoved) return;
    if (window.innerWidth !== lastWidth) {
      // The layout may have switched between sidebar and bottom sheet: go back to the default spot.
      dockPanel();
    } else {
      const box = panel.getBoundingClientRect();
      movePanelTo(box.left, box.top);
    }
    lastWidth = window.innerWidth;
  });

  // ---------- Boot ----------

  setPanel(window.innerWidth > 640);
  new ResizeObserver(() => {
    if (state.editing) commitLabelEdit(false);
    render();
  }).observe(canvas);
  document.fonts?.ready.then(render);
  document.fonts?.addEventListener?.("loadingdone", render);
  reset();

  // Small hook for tests and tinkering in the console.
  window.gridGen = { state, saveImage, setSize, render, layout: currentLayout };
})();
