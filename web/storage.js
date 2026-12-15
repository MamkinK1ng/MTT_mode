"use strict";

// Storage layer: works directly with the local "data" folder via the File System Access API
// (Chrome/Edge only). The folder handle is remembered in IndexedDB between sessions.

const KEY_RE = /^[a-z0-9_]+$/;

const DEFAULT_CONFIG = {
  tournament_types: [
    { id: "classic", label: "Classic" },
    { id: "pko", label: "PKO" },
    { id: "aof", label: "AoF" },
  ],
  field_sizes: [1000, 500, 200, 100],
  phases: [
    { id: "100left", label: "100% left" },
    { id: "75left", label: "75% left" },
    { id: "50left", label: "50% left" },
    { id: "25left", label: "25% left" },
    { id: "15left", label: "15% left" },
    { id: "10left", label: "осталось 10%" },
    { id: "5left", label: "осталось 5%" },
    { id: "3tables", label: "3 стола" },
    { id: "2tables", label: "2 стола" },
    { id: "final_table", label: "Финальный стол" },
  ],
  table_sizes: [2, 3, 4, 5, 6, 7, 8],
  positions_by_table_size: {
    2: ["SB", "BB"],
    3: ["BTN", "SB", "BB"],
    4: ["CO", "BTN", "SB", "BB"],
    5: ["HJ", "CO", "BTN", "SB", "BB"],
    6: ["LJ", "HJ", "CO", "BTN", "SB", "BB"],
    7: ["UTG1", "LJ", "HJ", "CO", "BTN", "SB", "BB"],
    8: ["UTG", "UTG1", "LJ", "HJ", "CO", "BTN", "SB", "BB"],
  },
  lines: [{ id: "open", label: "Открывающее действие" }],
  stack_sets: [],
};

const handleStore = {
  open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("mtt_interface", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("handles");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  },
  async get() {
    try {
      const db = await this.open();
      return await new Promise((resolve) => {
        const req = db.transaction("handles").objectStore("handles").get("data");
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  },
  async set(handle) {
    const db = await this.open();
    await new Promise((resolve, reject) => {
      const tx = db.transaction("handles", "readwrite");
      tx.objectStore("handles").put(handle, "data");
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  },
};

const fsData = { dir: null, images: null };

function pngDimensions(buf) {
  const b = new Uint8Array(buf);
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 24 || sig.some((v, i) => b[i] !== v)) return null;
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== "IHDR") return null;
  const dv = new DataView(buf);
  return { width: dv.getUint32(16), height: dv.getUint32(20) };
}

async function readJsonFile(dir, name, fallback) {
  try {
    const fh = await dir.getFileHandle(name);
    const text = await (await fh.getFile()).text();
    return text.trim() ? JSON.parse(text) : fallback;
  } catch (e) {
    if (e.name === "NotFoundError") return fallback;
    throw e;
  }
}

async function writeFile(dir, name, data) {
  // createWritable writes to a temp file and swaps it in on close(), so the write is atomic.
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(data);
  await w.close();
}

const writeJsonFile = (dir, name, obj) => writeFile(dir, name, JSON.stringify(obj, null, 2));

async function rebuildIndex() {
  const oldIndex = await readJsonFile(fsData.dir, "index.json", {});
  const newIndex = {};
  const files = [];
  for await (const [name, h] of fsData.images.entries()) {
    if (h.kind === "file" && name.endsWith(".png")) files.push([name, h]);
  }
  files.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const [name, h] of files) {
    const key = name.slice(0, -4);
    if (!KEY_RE.test(key)) continue;
    const file = await h.getFile();
    const dims = pngDimensions(await file.slice(0, 24).arrayBuffer());
    if (!dims) continue;
    const old = oldIndex[key] || {};
    newIndex[key] = {
      file: name,
      width: dims.width,
      height: dims.height,
      note: old.note || "",
      updated_at: new Date(file.lastModified).toISOString(),
    };
  }
  if (JSON.stringify(newIndex) !== JSON.stringify(oldIndex)) {
    await writeJsonFile(fsData.dir, "index.json", newIndex);
  }
  return newIndex;
}

async function useDataDir(dir) {
  fsData.dir = dir;
  fsData.images = await dir.getDirectoryHandle("images", { create: true });
  const cfg = await readJsonFile(dir, "config.json", null);
  if (cfg === null) await writeJsonFile(dir, "config.json", DEFAULT_CONFIG);
}

// Resolves once we have read/write access to the data folder. Browsers need a click
// to (re)grant permission, so a small overlay with a button is shown when required.
async function connectDataDir() {
  if (!window.showDirectoryPicker) {
    document.body.innerHTML =
      '<div class="fs-gate"><div class="fs-gate-box"><h2>Браузер не поддерживается</h2>' +
      "<p>Открой index.html в Chrome или Edge.</p></div></div>";
    return new Promise(() => {});
  }
  const saved = await handleStore.get();
  if (saved && (await saved.queryPermission({ mode: "readwrite" })) === "granted") {
    await useDataDir(saved);
    return;
  }

  const gate = document.createElement("div");
  gate.className = "fs-gate";
  const text = saved
    ? `Разреши доступ к папке <b>${saved.name}</b>, чтобы продолжить.`
    : "Выбери папку <b>data</b> рядом с index.html (в ней config.json и images).";
  gate.innerHTML = `
    <div class="fs-gate-box">
      <h2>Папка с данными</h2>
      <p>${text}</p>
      <div class="fs-gate-actions">
        ${saved ? '<button class="btn primary" id="fsResume">Продолжить</button>' : ""}
        <button class="btn${saved ? "" : " primary"}" id="fsPick">Выбрать папку…</button>
      </div>
      <p class="fs-gate-err" id="fsErr"></p>
    </div>`;
  document.body.appendChild(gate);
  const showErr = (m) => (gate.querySelector("#fsErr").textContent = m);

  return new Promise((resolve) => {
    const finish = async (dir) => {
      await useDataDir(dir);
      await handleStore.set(dir);
      gate.remove();
      resolve();
    };
    if (saved) {
      gate.querySelector("#fsResume").onclick = async () => {
        try {
          if ((await saved.requestPermission({ mode: "readwrite" })) === "granted") await finish(saved);
          else showErr("Доступ не выдан.");
        } catch (e) {
          showErr(e.message);
        }
      };
    }
    gate.querySelector("#fsPick").onclick = async () => {
      try {
        await finish(await window.showDirectoryPicker({ id: "mtt-data", mode: "readwrite" }));
      } catch (e) {
        if (e.name !== "AbortError") showErr(e.message);
      }
    };
  });
}

const imageUrls = new Map(); // key -> { stamp, url }

async function chartImageUrl(key, entry) {
  const cached = imageUrls.get(key);
  if (cached && cached.stamp === entry.updated_at) return cached.url;
  const fh = await fsData.images.getFileHandle(entry.file);
  const url = URL.createObjectURL(await fh.getFile());
  if (cached) URL.revokeObjectURL(cached.url);
  imageUrls.set(key, { stamp: entry.updated_at, url });
  return url;
}

const api = {
  async getConfig() {
    return readJsonFile(fsData.dir, "config.json", DEFAULT_CONFIG);
  },
  async putConfig(cfg) {
    try {
      await writeJsonFile(fsData.dir, "config.json", cfg);
    } catch {
      throw new Error("Не удалось сохранить конфигурацию");
    }
    return cfg;
  },
  async getCharts() {
    return rebuildIndex();
  },
  async putChart(key, blob) {
    if (!KEY_RE.test(key)) throw new Error("Некорректный ключ чарта");
    const buf = await blob.arrayBuffer();
    const dims = pngDimensions(buf);
    if (!dims) throw new Error("Нужна картинка в формате PNG");
    await writeFile(fsData.images, key + ".png", buf);
    const index = await readJsonFile(fsData.dir, "index.json", {});
    const old = index[key] || {};
    index[key] = {
      file: key + ".png",
      width: dims.width,
      height: dims.height,
      note: old.note || "",
      updated_at: new Date().toISOString(),
    };
    await writeJsonFile(fsData.dir, "index.json", index);
    return index[key];
  },
  async deleteChart(key) {
    if (!KEY_RE.test(key)) throw new Error("Некорректный ключ чарта");
    const index = await readJsonFile(fsData.dir, "index.json", {});
    if (!index[key]) return true;
    try {
      await fsData.images.removeEntry(index[key].file);
    } catch (e) {
      if (e.name !== "NotFoundError") throw new Error("Не удалось удалить чарт");
    }
    delete index[key];
    await writeJsonFile(fsData.dir, "index.json", index);
    const cached = imageUrls.get(key);
    if (cached) URL.revokeObjectURL(cached.url);
    imageUrls.delete(key);
    return true;
  },
};
