// Collects nodes sent by content.js into one file per tree (gametype + stacks).
// Every node of a tree is saved once: already captured nodes are skipped, also across
// browser restarts. Each new node rewrites Downloads/GTOW_capture/<tree>.json.
// Toolbar icon click toggles capturing on/off; the badge shows the number of saved nodes.
//
// Each tree is stored under its own key ("tree:<treeKey>") so saving a node touches only
// that tree, not the whole library (which grows to hundreds of MB over a long run).

const TREE_PREFIX = "tree:";

async function getEnabled() {
  const { enabled = true } = await chrome.storage.local.get("enabled");
  return enabled;
}

async function getTree(treeKey) {
  const k = TREE_PREFIX + treeKey;
  return (await chrome.storage.local.get(k))[k] || null;
}

async function updateBadge() {
  const { enabled = true, nodeCount = 0 } = await chrome.storage.local.get(["enabled", "nodeCount"]);
  await chrome.action.setBadgeBackgroundColor({ color: enabled ? "#2e9e55" : "#888" });
  await chrome.action.setBadgeText({ text: enabled ? String(nodeCount) : "off" });
}

// Schema 2: nodes keyed by the shown spot. Schema 3: one storage key per tree.
async function migrate() {
  const { schema, trees } = await chrome.storage.local.get(["schema", "trees"]);
  if (schema === 3) return;
  const out = { schema: 3, nodeCount: 0 };
  if (schema === 2 && trees) {
    for (const [key, tree] of Object.entries(trees)) {
      out[TREE_PREFIX + key] = tree;
      out.nodeCount += Object.keys(tree.nodes).length;
    }
  }
  await chrome.storage.local.set(out);
  await chrome.storage.local.remove("trees");
}

// Trees shipped in seed/ (copied from an earlier profile's downloads) are loaded once, so a
// fresh profile skips nodes that are already captured instead of taking them again.
async function loadSeed() {
  // Runs on every start: trees already in storage are skipped, new seed files are added.
  let names = [];
  try {
    names = await (await fetch(chrome.runtime.getURL("seed/index.json"))).json();
  } catch {
    names = [];
  }
  let { nodeCount = 0 } = await chrome.storage.local.get("nodeCount");
  // seed/complete.json lists seed files of lineups whose crawl ran to the end.
  let completeSet = new Set();
  try {
    completeSet = new Set(await (await fetch(chrome.runtime.getURL("seed/complete.json"))).json());
  } catch {}
  for (const name of names) {
    try {
      const tree = await (await fetch(chrome.runtime.getURL("seed/" + name))).json();
      const key = `${tree.gametype}__${tree.stacks}`;
      const have = await getTree(key);
      if (have) {
        // Already loaded earlier: only add the complete flag if the seed now has it.
        if (completeSet.has(name) && !have.complete) {
          have.complete = true;
          await chrome.storage.local.set({ [TREE_PREFIX + key]: have });
        }
        continue;
      }
      if (completeSet.has(name)) tree.complete = true;
      await chrome.storage.local.set({ [TREE_PREFIX + key]: tree });
      nodeCount += Object.keys(tree.nodes).length;
    } catch (e) {
      console.error("seed", name, e);
    }
  }
  await chrome.storage.local.set({ seeded: true, nodeCount });
}

const ready = migrate().then(loadSeed).then(updateBadge).catch((e) => console.error(e));
chrome.runtime.onInstalled.addListener(() => ready);
chrome.runtime.onStartup.addListener(() => ready);

chrome.action.onClicked.addListener(async () => {
  await chrome.storage.local.set({ enabled: !(await getEnabled()) });
  await updateBadge();
});

function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function nodeKeys(href) {
  const p = new URL(href).searchParams;
  const gametype = p.get("gametype");
  if (!gametype) return null;
  // Heads-up URLs carry no `stacks`, only `depth` (same as content.js nodeInfo).
  const depth = p.get("depth");
  const depthOnly = /HU/.test(gametype) && !/\d+m\d/.test(gametype);
  const stacks = p.get("stacks") || (depth && depthOnly ? `${depth}-${depth}` : "");
  // history_spot says whose decision is on screen: the node is the actions before it.
  const actions = (p.get("preflop_actions") || "").split("-").filter(Boolean);
  const spot = p.get("history_spot") == null ? actions.length : Number(p.get("history_spot"));
  return { gametype, stacks, treeKey: `${gametype}__${stacks}`, nodeKey: actions.slice(0, spot).join("-") || "root" };
}

// Messages are handled one at a time so two quick updates can't overwrite each other.
let queue = ready;
function enqueue(job, sendResponse) {
  queue = queue.then(job).catch((e) => console.error(e));
  queue.then(() => sendResponse({ ok: true }));
  return true;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "node") return enqueue(() => saveNode(msg.snap), sendResponse);
  if (msg?.type === "bubble") return enqueue(() => saveBubble(msg.href, msg.bubble), sendResponse);
  if (msg?.type === "debug") return enqueue(() => saveText(msg.name, msg.text), sendResponse);
  // Saved state of a lineup by format + stacks, whatever solution-set prefix it was saved
  // under (MTTGeneral_ / MTTSimpleTest_ …): legends of its complete nodes and the bubble flag.
  // Which of the given stacks have a saved lineup (with bubble factors) of this format.
  // A lineup file picked in the panel ("Загрузить собранное"): stored unless this profile
  // already has the same lineup with at least as many nodes.
  if (msg?.type === "importTree") {
    (async () => {
      await queue;
      const t = msg.tree;
      const key = TREE_PREFIX + `${t.gametype}__${t.stacks}`;
      const have = (await chrome.storage.local.get(key))[key];
      const count = (x) => Object.keys(x?.nodes || {}).length;
      let added = false;
      if (!have || count(t) > count(have) || (t.complete && !have.complete)) {
        await chrome.storage.local.set({ [key]: { ...have, ...t, complete: !!(t.complete || have?.complete) } });
        const { nodeCount = 0 } = await chrome.storage.local.get("nodeCount");
        await chrome.storage.local.set({ nodeCount: nodeCount + Math.max(0, count(t) - count(have)) });
        added = true;
      }
      await updateBadge();
      sendResponse({ added });
    })();
    return true;
  }
  if (msg?.type === "markComplete") {
    return enqueue(async () => {
      const k = nodeKeys(msg.href);
      const tree = k && (await getTree(k.treeKey));
      if (tree && !tree.complete) {
        tree.complete = true;
        await writeTree(k.treeKey, tree, { now: true });
      }
    }, sendResponse);
  }
  if (msg?.type === "savedStacks") {
    (async () => {
      await queue;
      const all = await chrome.storage.local.get(null);
      const have = new Set();
      for (const [key, tree] of Object.entries(all)) {
        if (!key.startsWith(TREE_PREFIX) || !(tree?.bubble || tree?.complete)) continue;
        const g = tree.gametype || "";
        if (g.slice(g.indexOf("_") + 1) === msg.format) have.add(tree.stacks);
      }
      sendResponse({ stacks: msg.stacks.filter((s) => have.has(s)) });
    })();
    return true;
  }
  if (msg?.type === "lineupState") {
    (async () => {
      await queue;
      const fmt = msg.format;
      const all = await chrome.storage.local.get(null);
      const nodes = {};
      let bubble = false;
      let complete = false;
      for (const [key, tree] of Object.entries(all)) {
        if (!key.startsWith(TREE_PREFIX) || tree?.stacks !== msg.stacks) continue;
        const g = tree.gametype || "";
        if (g.slice(g.indexOf("_") + 1) !== fmt) continue;
        bubble ||= !!tree.bubble;
        complete ||= !!tree.complete;
        for (const [k, node] of Object.entries(tree.nodes || {})) {
          if (isComplete(node)) nodes[k] = node.legend || [];
        }
      }
      sendResponse({ nodes, bubble, complete });
    })();
    return true;
  }
  if (msg?.type === "treeNodes") {
    const k = nodeKeys(msg.href);
    (async () => {
      await queue;
      const tree = k && (await getTree(k.treeKey));
      const nodes = {};
      for (const [key, node] of Object.entries(tree?.nodes || {})) {
        if (isComplete(node)) nodes[key] = node.legend || [];
      }
      sendResponse({ nodes });
    })();
    return true;
  }
  if (msg?.type === "legend") {
    const k = nodeKeys(msg.href);
    (async () => {
      await queue;
      const tree = k && (await getTree(k.treeKey));
      const nodeKey = msg.line ? msg.line.join("-") || "root" : k?.nodeKey;
      sendResponse({ legend: tree?.nodes[nodeKey]?.legend || null });
    })();
    return true;
  }
  // priority/overrides.json: { "<stacks>": "<gametype>" } for lineups that only open under a
  // specific solution-set prefix (taken from links sent for skipped lineups).
  if (msg?.type === "navigate") {
    chrome.tabs
      .update(_sender.tab.id, { url: msg.url })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === "overrides") {
    fetch(chrome.runtime.getURL("priority/overrides.json"))
      .then((r) => (r.ok ? r.json() : {}))
      .then((o) => sendResponse({ overrides: o || {} }))
      .catch(() => sendResponse({ overrides: {} }));
    return true;
  }
  if (msg?.type === "priority") {
    fetch(chrome.runtime.getURL(`priority/${msg.gametype}.txt`))
      .then((r) => (r.ok ? r.text() : ""))
      .then((t) => sendResponse({ list: t.split(/\s+/).filter(Boolean) }))
      .catch(() => sendResponse({ list: null }));
    return true;
  }
  if (msg?.type === "has" || msg?.type === "hasBubble") {
    const k = nodeKeys(msg.href);
    (async () => {
      await queue;
      const tree = k && (await getTree(k.treeKey));
      // An explicit line asks about that node of the current tree instead of the shown one.
      const nodeKey = msg.line ? msg.line.join("-") || "root" : k?.nodeKey;
      sendResponse({ has: !!(msg.type === "has" ? isComplete(tree?.nodes[nodeKey]) : tree?.bubble) });
    })();
    return true;
  }
});

// Nodes captured before EV was collected are taken again so they get it.
const isComplete = (node) => !!node && !!node.ev && Object.keys(node.ev).length > 0;

async function treeFor(k, href) {
  return (await getTree(k.treeKey)) || {
    gametype: k.gametype,
    stacks: k.stacks,
    depth: new URL(href).searchParams.get("depth"),
    nodes: {},
  };
}

async function saveNode(snap) {
  if (!(await getEnabled())) return;
  const k = nodeKeys(snap.url);
  if (!k) return;
  const tree = await treeFor(k, snap.url);
  if (isComplete(tree.nodes[k.nodeKey])) return;
  const isNew = !tree.nodes[k.nodeKey];
  tree.nodes[k.nodeKey] = {
    url: snap.url,
    hspots: snap.hspots,
    legend: snap.legend,
    cells: snap.cells,
    ev: snap.ev,
    saved_at: new Date().toISOString(),
  };
  // PKO: bounty per position ({ POS: { usd, bb } }), kept per tree; the most complete read wins.
  if (snap.bounties) {
    const filled = (b) => Object.values(b || {}).filter((x) => x.usd != null && x.bb != null).length;
    if (filled(snap.bounties) >= filled(tree.bounties)) tree.bounties = { ...tree.bounties, ...snap.bounties };
  }
  if (isNew) {
    const { nodeCount = 0 } = await chrome.storage.local.get("nodeCount");
    await chrome.storage.local.set({ nodeCount: nodeCount + 1 });
  }
  await writeTree(k.treeKey, tree);
}

// Bubble factors are one table per tree (they depend only on the stacks).
async function saveBubble(href, bubble) {
  if (!(await getEnabled())) return;
  const k = nodeKeys(href);
  if (!k) return;
  const tree = await treeFor(k, href);
  if (tree.bubble) return;
  tree.bubble = { ...bubble, saved_at: new Date().toISOString() };
  await writeTree(k.treeKey, tree);
}

// Writes a file into Downloads, first deleting the earlier copy this extension saved under the
// same name: with the old file gone Chrome has nothing to ask about replacing.
async function replaceDownload(filename, url) {
  const base = filename.split("/").pop();
  const prev = await chrome.downloads.search({ query: [base], exists: true });
  for (const d of prev) {
    // Chrome may have renamed an older copy ("name (1).json"); only the exact file is replaced.
    if (!d.filename.split("\\").join("/").endsWith(filename)) continue;
    try {
      await chrome.downloads.removeFile(d.id);
    } catch {}
    await chrome.downloads.erase({ id: d.id });
  }
  await chrome.downloads.download({ url, filename, saveAs: false, conflictAction: "overwrite" });
}

async function saveText(name, text) {
  await replaceDownload("GTOW_capture/" + name, "data:text/plain;charset=utf-8;base64," + toBase64(new TextEncoder().encode(text)));
}

// Storage is updated on every node; the file in Downloads at most every 20 s per lineup and
// right away when the lineup is finished (rewriting one file many times quickly made Chrome
// ask whether to replace it).
const FILE_EVERY_MS = 20000;
const fileTimers = {};

async function writeTree(treeKey, tree, { now = false } = {}) {
  await chrome.storage.local.set({ [TREE_PREFIX + treeKey]: tree });
  await updateBadge();
  clearTimeout(fileTimers[treeKey]);
  if (now) return downloadTree(treeKey);
  fileTimers[treeKey] = setTimeout(() => downloadTree(treeKey).catch((e) => console.error(e)), FILE_EVERY_MS);
}

async function downloadTree(treeKey) {
  delete fileTimers[treeKey];
  const tree = await getTree(treeKey);
  if (!tree) return;
  const json = JSON.stringify(tree);
  const filename = "GTOW_capture/" + treeKey.replace(/[^\w.-]+/g, "_") + ".json";
  await replaceDownload(filename, "data:application/json;base64," + toBase64(new TextEncoder().encode(json)));
}
