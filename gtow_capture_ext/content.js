// Runs on app.gtowizard.com.
// The panel button collects every position's open range and every later seat's response
// to it (see crawlOpens), clicking the history cards with random pauses between clicks.

const CELL_ID_RE = /^\d+_((?:[AKQJT2-9]{2})[so]?)$/;
const LEGEND_RE = /(Fold|Check|Call|Raise\s+[\d.]+|Allin\s+[\d.]+|Bet\s+[\d.]+)\s+([\d.]+)%\s+([\d.]+)\s+combos/g;

const DELAY_MIN_MS = 300;
const DELAY_MAX_MS = 700;
const POLL_MS = 100;
const RENDER_TIMEOUT_MS = 20000;
// Responses are not collected to actions the position takes less often than this.
const MIN_ACTION_PCT = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const humanPause = () => sleep(DELAY_MIN_MS + Math.random() * (DELAY_MAX_MS - DELAY_MIN_MS));
// Short random wait before every click so no two clicks follow at the same interval.
const jitter = () => sleep(80 + Math.random() * 320);

// ---------- reading the page ----------

// Formats whose lineup is just one depth (heads-up: gametype=MTTHUGeneral, no `stacks` in the URL).
const isDepthOnly = (g) => /HU/.test(g || "") && !/\d+m\d/.test(g || "");

function nodeInfo(href = location.href) {
  const p = new URL(href).searchParams;
  const actions = (p.get("preflop_actions") || "").split("-").filter(Boolean);
  const spotParam = p.get("history_spot");
  const spot = spotParam == null ? actions.length : Number(spotParam);
  // Heads-up URLs carry no `stacks`, only `depth` (both players sit with it): "60.125-60.125".
  const depth = p.get("depth");
  const stacks = p.get("stacks") || (depth && isDepthOnly(p.get("gametype")) ? `${depth}-${depth}` : null);
  return { gametype: p.get("gametype"), stacks, line: actions.slice(0, spot), spot };
}

function readCells() {
  const cells = {};
  for (const el of document.querySelectorAll(".ra_table_cell[id]")) {
    const m = CELL_ID_RE.exec(el.id);
    if (!m || cells[m[1]]) continue;
    const st = el.style;
    const colors = (st.backgroundImage.match(/rgba?\([^)]*\)/g) || []).filter((_, i) => i % 2 === 0);
    const widths = st.backgroundSize
      .split(",")
      .map((s) => parseFloat(s))
      .filter((n) => !Number.isNaN(n));
    cells[m[1]] = colors.map((c, i) => [c, widths[i] ?? 0]);
  }
  return cells;
}

// EV per hand, shown in the cells in the wizard's "стратегия + EV" view (empty otherwise).
function readEv() {
  const ev = {};
  for (const el of document.querySelectorAll(".ra_table_cell[id]")) {
    const m = CELL_ID_RE.exec(el.id);
    if (!m || m[1] in ev) continue;
    const rest = (el.innerText || "").replace(m[1], "");
    const v = /(-?\d+(?:\.\d+)?)/.exec(rest);
    if (v) ev[m[1]] = Number(v[1]);
  }
  return ev;
}

// ---------- "strategy + EV" view ----------
// This account forgets the view on reload, so pick it in the matrix view menu by its text.
// Menu items: стратегия / стратегия + EV / EV / Сравнить EV / диапазон / все. The closed menu
// shows the current item as a label just above the matrix's left edge; the open menu drops
// down under that label. Only that area is searched ("EV" also appears in the hand tiles).

const hasEv = () => Object.keys(readEv()).length >= 100;
const VIEW_RE = /^(стратегия|стратегия \+ ev|ev|сравнить ev|диапазон|все|strategy|strategy \+ ev|compare ev|range|all)$/i;
const STRAT_EV_RE = /^(стратегия|strategy) \+ ev$/i;
const textOf = (el) => (el.innerText || "").replace(/\s+/g, " ").trim();

function matrixRect() {
  const cell = document.querySelector('.ra_table_cell[id$="_AA"]') || document.querySelector(".ra_table_cell[id]");
  return cell ? cell.getBoundingClientRect() : null;
}

function visibleByText(re, inArea) {
  const out = [];
  for (const el of document.querySelectorAll("body *")) {
    if (!el.offsetParent || !re.test(textOf(el))) continue;
    if (!inArea(el.getBoundingClientRect())) continue;
    out.push(el);
  }
  return out.filter((el) => !out.some((o) => o !== el && el.contains(o)));
}

// The closed label: above the matrix, at its left edge.
function viewLabel() {
  const m = matrixRect();
  if (!m) return null;
  return visibleByText(VIEW_RE, (r) => r.bottom <= m.top + 2 && r.top >= m.top - 80 && r.left < m.left + 250)[0] || null;
}

// Open menu items: under the label, near the matrix's left edge.
function menuItems(label) {
  const l = label.getBoundingClientRect();
  return visibleByText(VIEW_RE, (r) => r.top >= l.bottom - 2 && r.top <= l.bottom + 400 && r.left < l.left + 250 && r.left > l.left - 100);
}

const isStratEv = () => {
  const label = viewLabel();
  return !!label && STRAT_EV_RE.test(textOf(label)) && hasEv();
};

const labelIsStratEv = () => {
  const label = viewLabel();
  return !!label && STRAT_EV_RE.test(textOf(label));
};
async function waitEv(ms) {
  for (let t = 0; t < ms && !isStratEv(); t += POLL_MS) await sleep(POLL_MS);
  return isStratEv();
}
const closeMenu = () =>
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));

// The view menu is only touched when the label shows another view. When it already reads
// "стратегия + EV" but the cells have no EV yet (slow load, or the page sits on a spot without
// data), clicking the menu again used to end up in another view (Сравнить EV, диапазон), so
// then it only waits and goes to the first open.
async function ensureEv() {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (isStratEv()) return true;
    if (labelIsStratEv()) {
      if (await waitEv(8000)) return true;
      if (await waitForCard(0)) {
        await jitter();
        cardTitle(0)?.click();
      }
      return waitEv(8000);
    }
    const label = viewLabel();
    if (!label) return false;
    await jitter();
    label.click();
    let option = null;
    for (let i = 0; i < 20 && !option; i++) {
      await sleep(POLL_MS);
      option = menuItems(label).find((el) => STRAT_EV_RE.test(textOf(el)));
    }
    if (!option) {
      closeMenu();
      await sleep(500);
      continue;
    }
    await jitter();
    option.click();
    for (let i = 0; i < 30 && !labelIsStratEv(); i++) await sleep(POLL_MS);
    if (labelIsStratEv() && (await waitEv(8000))) return true;
    closeMenu();
    await sleep(300);
  }
  return isStratEv();
}

// Saved as _ev_debug.txt when "strategy + EV" can't be set, so the next fix isn't guesswork.
async function sendEvDebug(reason) {
  const m = matrixRect();
  const rect = (r) => `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
  const views = visibleByText(VIEW_RE, () => true).map((el) => `  "${textOf(el)}" <${el.tagName.toLowerCase()} class="${el.className}"> @ ${rect(el.getBoundingClientRect())}`);
  const cards = [...document.querySelectorAll('[data-tst^="hs_"]')].slice(0, 12).map((el) => `  ${el.dataset.tst} "${textOf(el).slice(0, 60)}"`);
  const text = [
    `time: ${new Date().toLocaleString()}`,
    `reason: ${reason}`,
    `url: ${location.href}`,
    `matrix: ${m ? rect(m) : "none"}`,
    `label: ${viewLabel() ? `"${textOf(viewLabel())}"` : "none"}`,
    `ev cells: ${Object.keys(readEv()).length}, cells: ${Object.keys(readCells()).length}, no-solution box: ${noSolution()}`,
    `view texts on page:`,
    ...views,
    `history cards:`,
    ...cards,
  ].join("\n");
  await chrome.runtime.sendMessage({ type: "debug", name: "_ev_debug.txt", text }).catch(() => {});
}

function readLegend() {
  const legend = [];
  for (const m of document.body.innerText.matchAll(LEGEND_RE)) {
    legend.push({ action: m[1].replace(/\s+/g, " "), pct: Number(m[2]), combos: Number(m[3]) });
  }
  return legend;
}

// Waits for the legend to stop changing (the previous node's may still be on screen).
async function readLegendWhenSettled() {
  let prev = null;
  for (let i = 0; i < 100; i++) {
    await sleep(POLL_MS);
    const cur = JSON.stringify(readLegend());
    if (i >= 2 && cur === prev && cur !== "[]") return JSON.parse(cur);
    prev = cur;
  }
  return readLegend();
}

// Frequency of a history-card action code (C, R2, RAI = all-in…) in the node's legend.
// Unknown codes return Infinity so they are never skipped by mistake.
function actionPct(legend, code) {
  if (!legend?.length) return Infinity;
  if (code === "C") return legend.find((l) => l.action === "Call")?.pct ?? Infinity;
  if (code === "RAI") return legend.find((l) => l.action.startsWith("Allin"))?.pct ?? Infinity;
  const size = /^R([\d.]+)$/.exec(code)?.[1];
  if (!size) return Infinity;
  const hit = legend.find((l) => /^(Raise|Allin|Bet) /.test(l.action) && Number(l.action.split(" ")[1]) === Number(size));
  return hit ? hit.pct : Infinity;
}

// PKO bounties from the history cards' text: "UTG 58 $175 (~9.94bb) Fold Raise 2 …".
// The wizard shows a bounty as "$175", "~9.94bb" or "$175 (~9.94bb)" (a click on it switches);
// both numbers are only there in the last mode. Returns { POS: { usd, bb } } or null.
const BOUNTY_RE = /(?:^|\s)(UTG1|UTG2|UTG|LJ|HJ|CO|BTN|SB|BB)\s+[\d.]+\s+(?:[^\s$\d~(]{1,2}\s*)?(?:\$([\d.,]+)\s*)?(?:\(?~?([\d.]+)\s*bb\)?)?/g;
function parseBounties(text) {
  const out = {};
  for (const m of text.matchAll(BOUNTY_RE)) {
    if (!m[2] && !m[3]) continue;
    out[m[1]] = {
      usd: m[2] ? Number(m[2].replace(/,/g, "")) : null,
      bb: m[3] ? Number(m[3]) : null,
    };
  }
  return Object.keys(out).length ? out : null;
}
const hspotsText = () => (document.getElementById("hspotscont")?.innerText || "").replace(/\s+/g, " ").trim();
const isPko = () => /KO/.test(nodeInfo().gametype || "");

function snapshot() {
  const cells = readCells();
  if (Object.keys(cells).length < 169) return null;
  const legend = readLegend();
  const ev = readEv();
  const hspots = hspotsText();
  const snap = {
    url: location.href,
    title: document.title,
    hspots,
    legend,
    cells,
    ev,
  };
  const bounties = parseBounties(hspots);
  if (bounties) snap.bounties = bounties;
  return snap;
}

const sigOf = (snap) => snap && JSON.stringify(snap.cells) + JSON.stringify(snap.legend) + JSON.stringify(snap.ev);

// Right after a navigation the previous node's matrix is still on screen; we wait until
// the matrix differs from the last one sent so it never gets saved under the new node.
let lastSentSig = null;

// Resolves with a snapshot once the matrix for `href` has rendered and held still for
// two ticks, or null on timeout / if the page moved on.
// The wizard's "Для этого спота нет решения" box: the spot has no solution, its matrix stays empty.
const NO_SOLUTION_RE = /Для этого спота нет решения|No solution for this spot/i;
const noSolution = () => NO_SOLUTION_RE.test(document.body.innerText);

async function waitForSnap(href, notSig = null) {
  let prev = null;
  let stable = 0;
  let noSol = 0;
  const deadline = Date.now() + RENDER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    if (location.href !== href) return null;
    if (noSolution()) {
      if (++noSol >= 5) return null;
      continue;
    }
    noSol = 0;
    const snap = snapshot();
    const sig = sigOf(snap);
    if (sig && sig === prev && sig !== lastSentSig && sig !== notSig) stable++;
    else stable = 0;
    prev = sig;
    if (stable >= 1) {
      lastSentSig = sig;
      return snap;
    }
  }
  return null;
}

const DRIFT_MSG = "Страница ушла с нужного лайнапа";
// During an auto run only nodes of the target lineup may be saved: if the page left it
// (e.g. the wizard went back to the previous lineup) the crawl stops instead.
function sendSnap(snap) {
  if (crawl.expect && nodeInfo(snap.url).stacks !== crawl.expect) {
    Object.assign(crawl, { stop: true, stopMsg: DRIFT_MSG });
    return Promise.resolve();
  }
  return chrome.runtime.sendMessage({ type: "node", snap });
}

// ---------- history cards ----------

function cardAt(index) {
  return document.querySelector(`[data-tst^="hs_${index}_preflop_"]`);
}

function actionCodes(card) {
  return [...card.querySelectorAll('[data-tst^="hspotcrd_action_"]')]
    .map((el) => /^hspotcrd_action_(.+)_\d+$/.exec(el.dataset.tst)?.[1])
    .filter(Boolean);
}

function clickAction(cardIndex, code) {
  const card = cardAt(cardIndex);
  const btn = card && [...card.querySelectorAll('[data-tst^="hspotcrd_action_"]')].find(
    (el) => el.dataset.tst.startsWith(`hspotcrd_action_${code}_`)
  );
  if (!btn) return false;
  btn.click();
  return true;
}

async function waitForNode(line) {
  const want = line.join("-");
  const deadline = Date.now() + RENDER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    if (nodeInfo().line.join("-") === want) return true;
  }
  return false;
}

// ---------- opens + responses crawl ----------
//
// For every position except BB: the node where everyone before it folded (its
// open/push/limp range), and for each non-fold action it has, the node of every later seat
// facing that action with everyone in between folding, up to BB. Nobody acts after BB, so the
// flop-card picker that opens after a closing call is never reached.

const crawl = { running: false, stop: false, done: 0, skipped: 0 };

function playerCount() {
  const info = nodeInfo();
  const m = /(\d+)m\d/.exec(info.gametype || "");
  if (m) return Number(m[1]);
  // Formats without "<N>m" in the name (heads-up, chipEV …): one stack per seat.
  const k = (info.stacks || "").split("-").filter(Boolean).length;
  return k >= 2 ? k : null;
}

// Bubble factors exist only in ICM formats; chipEV/heads-up lineups are complete without them.
const hasIcm = (g = nodeInfo().gametype) => /ICM/i.test(g || "");

function cardTitle(index) {
  return cardAt(index)?.querySelector(".hspotcrd_title");
}

// The flop picker (or any other dialog) blocks clicks; close it with Escape.
function dismissDialogs() {
  if (!document.querySelector('[role="dialog"], .modal, .v-dialog--active')) return;
  for (const type of ["keydown", "keyup"]) {
    document.dispatchEvent(new KeyboardEvent(type, { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
  }
}

async function waitForCard(index) {
  for (let i = 0; i < 40; i++) {
    if (cardAt(index)) return cardAt(index);
    await sleep(POLL_MS);
  }
  return null;
}

// Makes the page show the node reached by `line` (history card #line.length),
// clicking only the cards that differ from what is already selected.
async function goTo(line) {
  const cur = nodeInfo().line;
  let k = 0;
  while (k < line.length && k < cur.length && cur[k] === line[k]) k++;
  for (; k < line.length; k++) {
    dismissDialogs();
    if (!(await waitForCard(k))) return false;
    await jitter();
    await jitter();
    if (!clickAction(k, line[k])) return false;
    if (!(await waitForNode(line.slice(0, k + 1)))) return false;
    if (k < line.length - 1) await sleep(150 + Math.random() * 250);
  }
  if (nodeInfo().line.join("-") !== line.join("-")) {
    const title = (await waitForCard(line.length)) && cardTitle(line.length);
    if (!title) return false;
    await jitter();
    title.click();
    if (!(await waitForNode(line))) return false;
  }
  return !!(await waitForCard(line.length));
}

// skipIfSaved: for nodes we only need saved (responses), an already saved one is skipped
// without navigating to it at all. Opens are always visited: their actions drive the crawl.
async function captureNode(line, { skipIfSaved = false } = {}) {
  if (crawl.stop) return null;
  if (skipIfSaved) {
    const { has } = await chrome.runtime.sendMessage({ type: "has", href: location.href, line });
    if (has) {
      crawl.skipped++;
      return null;
    }
  }
  await humanPause();
  // Matrix on screen before moving: the new node must show something else.
  const hrefBefore = location.href;
  const sigBefore = sigOf(snapshot());
  if (crawl.stop || !(await goTo(line))) return null;
  const card = cardAt(line.length);
  let legend = null;
  const { has } = await chrome.runtime.sendMessage({ type: "has", href: location.href });
  if (has) {
    crawl.skipped++;
  } else {
    const snap = await waitForSnap(location.href, location.href !== hrefBefore ? sigBefore : null);
    if (snap) {
      await sendSnap(snap);
      crawl.done++;
      legend = snap.legend;
    } else if (noSolution()) {
      // No solution for this spot: nothing to save and no responses to follow.
      crawl.noSol = (crawl.noSol || 0) + 1;
      return null;
    }
  }
  // Already-saved node: take the legend saved with it; the page's may be stale or missing,
  // and an unreadable legend would make the crawl follow 0% lines (e.g. a 0% all-in).
  if (!legend) {
    const saved = await chrome.runtime.sendMessage({ type: "legend", href: location.href, line });
    legend = saved?.legend?.length ? saved.legend : await readLegendWhenSettled();
  }
  setStatus(`Собираю… новых: ${crawl.done}, уже были: ${crawl.skipped}`);
  return { card, legend };
}

// ---------- bubble factors ----------

const POS_RE = "UTG1|UTG2|UTG|LJ|HJ|CO|BTN|SB|BB";

// Parses the table text of the wizard's bubble-factor box (.bblfctr). Its order is: n column
// headers "POS stack", then n row headers "POS stack", then the n·(n-1) cells row by row as
// "+risk% factor" (the diagonal has no cell).
function parseBubble(text, n) {
  const heads = [...text.matchAll(new RegExp(`(?:^|\\s)(${POS_RE})\\s+([\\d.]+)(?=\\s|$)`, "g"))].map((m) => ({
    pos: m[1],
    stack: Number(m[2]),
  }));
  const vals = [...text.matchAll(/([+-]?[\d.]+)%\s+([\d.]+)/g)].map((m) => ({ risk: Number(m[1]), bf: Number(m[2]) }));
  if (heads.length !== 2 * n || vals.length !== n * (n - 1)) return null;
  const cols = heads.slice(0, n);
  const rows = heads.slice(n);
  const table = {};
  let k = 0;
  for (const r of rows) {
    table[r.pos] = {};
    for (const c of cols) if (c.pos !== r.pos) table[r.pos][c.pos] = vals[k++];
  }
  return { players: cols, table };
}

const bubbleBox = () => document.querySelector(".bblfctr");
const bubbleButton = () => document.querySelector('[data-tst="compare"], .mdi-chart-bubble');

// When the table can't be read, saves what the page showed so the parser can be fixed:
// Downloads/GTOW_capture/_bubble_debug.txt.
async function sendBubbleDebug(n, reason) {
  const strip = (el) => el.outerHTML.replace(/<svg[\s\S]*?<\/svg>/g, "");
  const btn = bubbleButton();
  const box = bubbleBox();
  const parts = [
    `reason: ${reason}`,
    `url: ${location.href}`,
    `players: ${n}`,
    "button: " + (btn ? strip(btn).slice(0, 500) : "none"),
    "box text:\n" + (box ? box.innerText.slice(0, 4000) : "none"),
    "box html:\n" + (box ? strip(box).slice(0, 8000) : "none"),
  ];
  await chrome.runtime.sendMessage({ type: "debug", name: "_bubble_debug.txt", text: parts.join("\n\n") });
}

async function captureBubble(n) {
  const wasOpen = !!bubbleBox();
  if (!wasOpen) {
    const btn = bubbleButton();
    if (!btn) {
      await sendBubbleDebug(n, "кнопка фактора бабла не найдена");
      return null;
    }
    btn.click();
  }
  let result = null;
  for (let i = 0; i < 100 && !result; i++) {
    await sleep(POLL_MS);
    const box = bubbleBox();
    if (box) result = parseBubble(box.innerText, n);
  }
  if (!result) await sendBubbleDebug(n, "таблица не найдена или не разобралась");
  // Leave the box the way the user had it.
  if (!wasOpen) document.querySelector(".fltbbl_close")?.click();
  await sleep(300);
  return result;
}

// An open is complete when it is saved and every action of it that is played 2%+ has its
// responses saved for every later seat. `saved` maps node keys to their saved legends.
function openComplete(saved, folds, n) {
  const key = (line) => line.join("-") || "root";
  const legend = saved[key(folds)];
  if (!legend?.length) return false;
  const wanted = legend.filter((a) => a.action !== "Fold" && a.pct >= MIN_ACTION_PCT).length;
  const prefix = folds.length ? key(folds) + "-" : "";
  const codes = new Set();
  for (const k of Object.keys(saved)) {
    if (!k.startsWith(prefix)) continue;
    const c = k.slice(prefix.length).split("-")[0];
    if (c && c !== "F" && c !== "root" && k.slice(prefix.length) === c) codes.add(c);
  }
  if (codes.size < wanted) return false;
  for (const c of codes) {
    for (let m = 0; m <= n - 2 - folds.length; m++) {
      if (!saved[key([...folds, c, ...Array(m).fill("F")])]) return false;
    }
    if (n === 2) {
      // Heads-up: every BB raise / all-in played 2%+ needs SB's answer saved.
      const raises = saved[c].filter((a) => /^(Raise|Allin|Bet) /.test(a.action) && a.pct >= MIN_ACTION_PCT).length;
      const answered = Object.keys(saved).filter((k) => k.startsWith(c + "-R") && k.split("-").length === 2).length;
      if (answered < raises) return false;
    }
  }
  return true;
}

async function crawlOpens() {
  if (crawl.running) return;
  const n = playerCount();
  if (!nodeInfo().gametype || !n) {
    setStatus("Открой ситуацию с матрицей ренжа");
    return;
  }
  Object.assign(crawl, { running: true, stop: false, stopMsg: "", done: 0, skipped: 0, noSol: 0 });
  renderPanel();
  try {
    const { has: hasBubble } = await chrome.runtime.sendMessage({ type: "hasBubble", href: location.href });
    if (!hasBubble && hasIcm()) {
      setStatus("Читаю факторы бабла…");
      const bubble = await captureBubble(n);
      if (bubble) await chrome.runtime.sendMessage({ type: "bubble", href: location.href, bubble });
      else setStatus("Факторы бабла не прочитались, собираю ренжи");
      await humanPause();
    }
    // Saved nodes of this lineup: opens whose whole branch is already saved aren't visited.
    const { nodes: saved = {} } = await chrome.runtime.sendMessage({ type: "treeNodes", href: location.href });
    for (let i = 0; i < n - 1 && !crawl.stop; i++) {
      const folds = Array(i).fill("F");
      if (openComplete(saved, folds, n)) {
        crawl.skipped++;
        continue;
      }
      const node = await captureNode(folds);
      if (!node) continue;
      const codes = actionCodes(node.card).filter(
        (c) => c !== "F" && actionPct(node.legend, c) >= MIN_ACTION_PCT
      );
      // Every seat after the opener facing that action (everyone between them folds),
      // ending with BB; we click through these seats anyway on the way to BB.
      if (n === 2) {
        // Heads-up: SB open → BB's answer → SB's answer to BB's raise / all-in (the last
        // decision captured; a call or check ends preflop).
        for (const code of codes) {
          if (crawl.stop) break;
          const bb = await captureNode([code]);
          if (!bb) continue;
          const raises = actionCodes(bb.card).filter((c) => /^R/.test(c) && actionPct(bb.legend, c) >= MIN_ACTION_PCT);
          for (const r of raises) {
            if (crawl.stop) break;
            await captureNode([code, r], { skipIfSaved: true });
          }
        }
        continue;
      }
      for (const code of codes) {
        for (let m = 0; m <= n - 2 - i && !crawl.stop; m++) {
          await captureNode([...folds, code, ...Array(m).fill("F")], { skipIfSaved: true });
        }
      }
    }
    setStatus(crawl.stop ? `${crawl.stopMsg || "Остановлено"}. Новых узлов: ${crawl.done}` : `Готово. Новых узлов: ${crawl.done}, уже были: ${crawl.skipped}`);
    return !crawl.stop;
  } catch (e) {
    setStatus("Ошибка: " + e.message);
    return false;
  } finally {
    crawl.running = false;
    renderPanel();
  }
}

// ---------- lineup list + auto run ----------
//
// "Собрать список" opens the situation selector, scrolls its stacks table to the end and
// stores every lineup (stacks per position). "Авто по списку" then opens each lineup by URL
// (a row click only changes `stacks` and `depth` = first seat's stack), runs crawlOpens on it,
// marks it done and moves on. State lives in chrome.storage so it survives the page reloads.

// No per-run limit: the auto run goes until the list is done or it is stopped.
const LINEUPS_PER_RUN = Infinity;
const LINEUP_PAUSE_MIN_MS = 2000;
const LINEUP_PAUSE_MAX_MS = 4000;

// Done marks ignore the solution-set prefix (MTTGeneral_ / MTTSimpleTest_ …): the wizard swaps it.
const lineupKey = (gametype, stacks) => `${formatOf(gametype)}__${stacks}`;

// Seat names by table size, as the wizard labels the stacks table columns.
const SEATS = {
  2: ["SB", "BB"],
  3: ["BTN", "SB", "BB"],
  4: ["CO", "BTN", "SB", "BB"],
  5: ["HJ", "CO", "BTN", "SB", "BB"],
  6: ["LJ", "HJ", "CO", "BTN", "SB", "BB"],
  7: ["UTG1", "LJ", "HJ", "CO", "BTN", "SB", "BB"],
  8: ["UTG", "UTG1", "LJ", "HJ", "CO", "BTN", "SB", "BB"],
  9: ["UTG", "UTG1", "UTG2", "LJ", "HJ", "CO", "BTN", "SB", "BB"],
};

async function getAuto() {
  // "V2": done marks from before bubble factors were read correctly are dropped.
  const { auto = null, lineups = {}, doneLineupsV2: doneLineups = {} } = await chrome.storage.local.get(["auto", "lineups", "doneLineupsV2"]);
  return { auto, lineups, doneLineups };
}

// Reads the visible rows of the (virtualised) stacks table.
function readStackRows(positions) {
  const out = [];
  for (const row of document.querySelectorAll(".inftable_body_row")) {
    const vals = rowStacks(row, positions);
    if (vals) out.push(vals);
  }
  return out;
}

// Stacks of one table row, seat cells in column order (first seat … BB). Seat columns are
// taken by order, not by name: the wizard names them inconsistently (7-max calls the first
// seat "UTG" in the table, 8-max "UTG+1" for UTG1 …). A cell may carry more than the stack
// (e.g. a bounty line): its first number is taken.
function rowStacks(row, positions) {
  const cells = [...row.children].filter((c) =>
    [...c.classList].some((k) => k.startsWith("gmfstckstbl_table_td_") && k !== "gmfstckstbl_table_td_avg_stack")
  );
  if (cells.length !== positions.length) return null;
  const vals = cells.map((cell) => {
    const m = /\d+(?:\.\d+)?/.exec(cell.textContent);
    return m ? Number(m[0]) : NaN;
  });
  return vals.some((v) => Number.isNaN(v)) ? null : vals;
}

// Saved when no lineup could be read, so the table layout can be checked:
// Downloads/GTOW_capture/_lineups_debug.txt.
async function sendLineupsDebug(positions, scroller) {
  const strip = (el) => el.outerHTML.replace(/<svg[\s\S]*?<\/svg>/g, "");
  const rows = [...document.querySelectorAll(".inftable_body_row")];
  const table = document.querySelector(".gmfstckstbl_table") || document.querySelector(".inftable");
  const parts = [
    `url: ${location.href}`,
    `positions: ${positions.join(",")}`,
    `scroller: ${scroller ? `${scroller.className} h=${scroller.clientHeight} sh=${scroller.scrollHeight}` : "none"}`,
    `rows found: ${rows.length}`,
    "first rows:\n" + rows.slice(0, 3).map(strip).join("\n\n").slice(0, 6000),
    "table:\n" + (table ? strip(table).slice(0, 8000) : "none"),
  ];
  await chrome.runtime.sendMessage({ type: "debug", name: "_lineups_debug.txt", text: parts.join("\n\n") });
}

async function collectLineups() {
  const info = nodeInfo();
  const n = playerCount();
  if (!info.gametype || !n) return setStatus("Открой ситуацию визарда");
  const positions = SEATS[n];
  if (!positions) return setStatus(`Неизвестное число игроков: ${n}`);
  setStatus("Открываю выбор ситуации…");

  const opener = document.querySelector('[data-tst="gmf_selector_opener"]');
  if (!opener) return setStatus("Не нашёл кнопку «изменить»");
  await jitter();
  opener.click();
  let scroller = null;
  for (let i = 0; i < 100 && !scroller; i++) {
    await sleep(POLL_MS);
    scroller = document.querySelector(".gmfstckstbl_table .inftable_scroller");
  }
  if (!scroller) return setStatus("Таблица стеков не открылась");
  // The table fills in after the box opens; wait for the first readable rows.
  for (let i = 0; i < 100 && !readStackRows(positions).length; i++) await sleep(POLL_MS);

  const seen = new Map();
  let still = 0;
  scroller.scrollTop = 0;
  while (still < 6) {
    await sleep(500);
    const before = seen.size;
    for (const vals of readStackRows(positions)) {
      const stacks = vals.map((v) => `${v}.125`).join("-");
      if (!seen.has(stacks)) seen.set(stacks, vals);
    }
    const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
    still = seen.size === before && atEnd ? still + 1 : 0;
    scroller.scrollTop += Math.max(60, scroller.clientHeight * 0.5);
    setStatus(`Читаю список… ${seen.size}`);
  }

  if (!seen.size) {
    await sendLineupsDebug(positions, scroller);
    return setStatus("0 лайнапов — сохранил _lineups_debug.txt, пришли его");
  }

  // Close the selector the way the user would.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));

  const { lineups } = await getAuto();
  lineups[info.gametype] = [...seen.keys()];
  // Also save it as a file so the list can be inspected and prioritised outside the browser.
  const csv = [positions.join(","), ...[...seen.values()].map((v) => v.join(","))].join("\n");
  await chrome.runtime.sendMessage({ type: "debug", name: `_lineups_${info.gametype}.csv`, text: csv });
  await chrome.storage.local.set({ lineups });
  setStatus(`Список сохранён: ${seen.size} лайнапов`);
}

// A priority list shipped in priority/<gametype>.txt (picked lineups, best first) replaces
// the full list of that format; without one the whole collected list is used.
// Keyed by the format part only ("ICM8m200PTFT"): the wizard swaps the solution-set prefix
// (MTTGeneral_ / MTTSimpleTest_) per lineup, so the prefix must not pick the list.
const formatOf = (g) => (g ? g.slice(g.indexOf("_") + 1) : "");
async function listFor(gametype, lineups) {
  const { list } = await chrome.runtime.sendMessage({ type: "priority", gametype: formatOf(gametype) });
  if (list?.length) return list;
  if (lineups[gametype]?.length) return lineups[gametype];
  const sibling = Object.keys(lineups).find((g) => formatOf(g) === formatOf(gametype));
  return (sibling && lineups[sibling]) || [];
}

// Switches to another lineup the way the user does: opens the situation selector, scrolls
// its stacks table to the row and clicks it. No page reload, so it is much faster than
// opening the lineup's URL. Returns false if the row couldn't be found or didn't apply.
let switchFail = "";

// The full table list of a format, whichever solution-set prefix it was collected under.
function lineupsFull(lineups, gametype) {
  if (lineups[gametype]?.length) return lineups[gametype];
  const g = Object.keys(lineups).find((k) => formatOf(k) === formatOf(gametype));
  return (g && lineups[g]) || [];
}

async function switchLineupUi(target, fullList) {
  const n = playerCount();
  const positions = SEATS[n];
  const opener = document.querySelector('[data-tst="gmf_selector_opener"]');
  if (!positions || !opener) return ((switchFail = "нет кнопки «изменить» или позиций"), false);
  const want = target.split("-").map((s) => Math.round(Number(s) - 0.125)).join(",");

  await jitter();
  opener.click();
  let scroller = null;
  for (let i = 0; i < 100 && !scroller; i++) {
    await sleep(POLL_MS);
    scroller = document.querySelector(".gmfstckstbl_table .inftable_scroller");
  }
  if (!scroller) return ((switchFail = "таблица стеков не открылась"), false);
  for (let i = 0; i < 100 && !readStackRows(positions).length; i++) await sleep(POLL_MS);

  const findRow = () => {
    for (const row of document.querySelectorAll(".gmfstckstbl_table .inftable_body_row")) {
      const vals = rowStacks(row, positions);
      if (vals && vals.join(",") === want) return row;
    }
    return null;
  };

  // The collected list is in table order. Aim by the rows actually on screen: see which
  // list rows are rendered, scroll by the difference in rows, repeat until the target shows.
  const toKey = (stacks) => stacks.split("-").map((s) => Math.round(Number(s) - 0.125)).join(",");
  const listKeys = fullList.map(toKey);
  const idx = listKeys.indexOf(want);
  let row = findRow();
  if (!row && idx >= 0) {
    for (let step = 0; step < 15 && !row; step++) {
      const before = readStackRows(positions).map((v) => v.join(",")).join("|");
      const shown = readStackRows(positions).map((v) => listKeys.indexOf(v.join(","))).filter((i) => i >= 0);
      const rowEl = document.querySelector(".gmfstckstbl_table .inftable_body_row");
      const rowH = rowEl?.offsetHeight || 30;
      if (shown.length) {
        const mid = shown[Math.floor(shown.length / 2)];
        scroller.scrollTop += (idx - mid) * rowH;
      } else {
        scroller.scrollTop = Math.max(0, idx * rowH - scroller.clientHeight / 2);
      }
      // Wait until the rendered rows actually change (this table re-renders slowly).
      for (let i = 0; i < 20 && !row; i++) {
        await sleep(POLL_MS);
        row = findRow();
        if (readStackRows(positions).map((v) => v.join(",")).join("|") !== before && i >= 2) break;
      }
      if (!row) await sleep(300);
      row = row || findRow();
    }
  }
  if (!row) {
    // Fallback: scan the whole table slowly enough for the virtual list to render.
    scroller.scrollTop = 0;
    let still = 0;
    while (!row && still < 4) {
      await sleep(500);
      row = findRow();
      if (row) break;
      const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      still = atEnd ? still + 1 : 0;
      scroller.scrollTop += Math.max(60, scroller.clientHeight * 0.5);
    }
  }
  if (!row) {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
    return ((switchFail = "строка лайнапа не найдена в таблице"), false);
  }

  row.scrollIntoView({ block: "center" });
  await jitter();
  const cell = row.querySelector('[class*="gmfstckstbl_table_td_"]') || row;
  cell.click();
  for (let i = 0; i < 100 && nodeInfo().stacks !== target; i++) await sleep(POLL_MS);
  if (nodeInfo().stacks !== target) {
    row.click();
    for (let i = 0; i < 50 && nodeInfo().stacks !== target; i++) await sleep(POLL_MS);
  }
  if (nodeInfo().stacks !== target) return ((switchFail = `клик по строке не сменил адрес (стеки в адресе: ${nodeInfo().stacks})`), false);
  // Close the selector only if the click left it open, then make sure the switch held
  // (closing it the wrong way could take the page back to the previous lineup).
  await sleep(600);
  if (document.querySelector(".gmfstckstbl_table")) {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
  }
  await sleep(1500);
  if (nodeInfo().stacks !== target) switchFail = `после закрытия таблицы адрес вернулся: ${nodeInfo().stacks}`;
  return nodeInfo().stacks === target;
}

// The wizard may serve a lineup from a sibling solution set (e.g. MTTSimpleTest_… instead of
// MTTGeneral_… for equal stacks): same format if everything after the first "_" matches.
const sameFormat = (a, b) => !!a && !!b && a.slice(a.indexOf("_")) === b.slice(b.indexOf("_"));
// Opens a URL in this tab the way typing it into the address bar does (browser-initiated,
// via the background page) instead of the page navigating itself: by hand the same links
// open fine, while page-initiated loads sometimes fell back to the previous lineup.
// The page unloads before the reply can arrive, so the reply isn't awaited: a missing reply is
// not a failure (treating it as one loaded the page a second time). Only if the page is still
// here after 10 s does it navigate itself.
async function openUrl(url) {
  chrome.runtime.sendMessage({ type: "navigate", url }).catch(() => {});
  await sleep(10000);
  location.assign(url);
}

function lineupUrl(stacks, gametype) {
  const u = new URL(location.href);
  if (gametype) u.searchParams.set("gametype", gametype);
  if (isDepthOnly(gametype || nodeInfo().gametype)) u.searchParams.delete("stacks");
  else u.searchParams.set("stacks", stacks);
  u.searchParams.set("depth", stacks.split("-")[0]);
  u.searchParams.delete("preflop_actions");
  u.searchParams.set("history_spot", "0");
  u.searchParams.set("stratab", "strategy_ev");
  // The selector's filters ("Тип стека", "Тип", …) are gmff_* params, also kept in the
  // wizard's saved copy of the URL. A filter that excludes the lineup makes the wizard fall
  // back to another one, so clear them all (the favourites flag just goes back to false).
  const isFilter = (k) => k.startsWith("gmff_") && k !== "gmff_favorite";
  for (const k of [...u.searchParams.keys()]) if (isFilter(k)) u.searchParams.delete(k);
  u.searchParams.set("gmff_favorite", "false");
  try {
    const key = "StudySolutions__NLHOLDEM";
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    // Only the selector filters are removed from the wizard's saved copy; writing the lineup
    // itself there made the wizard fall back to its default Cash page.
    if (saved && Object.keys(saved).some(isFilter)) {
      for (const k of Object.keys(saved)) if (isFilter(k)) delete saved[k];
      saved.gmff_favorite = "false";
      localStorage.setItem(key, JSON.stringify(saved));
    }
  } catch {}
  return u.toString();
}

async function startAuto() {
  const info = nodeInfo();
  const { lineups } = await getAuto();
  const list = await listFor(info.gametype, lineups);
  if (!list?.length) return setStatus("Сначала «Собрать список»");
  // A lineup counts as done only if it is really saved: drop "done" marks without data
  // (they could be left by an interrupted run) so those lineups are taken again.
  const { doneLineups } = await getAuto();
  const { stacks: saved = [] } = await chrome.runtime.sendMessage({ type: "savedStacks", format: formatOf(info.gametype), stacks: list });
  const savedSet = new Set(saved);
  let unmarked = 0;
  for (const s of list) {
    const k = lineupKey(info.gametype, s);
    if (doneLineups[k] && !savedSet.has(s)) {
      delete doneLineups[k];
      unmarked++;
    }
  }
  if (unmarked) await chrome.storage.local.set({ doneLineupsV2: doneLineups });
  const { goodPrefix = {} } = await chrome.storage.local.get("goodPrefix");
  const { overrides = {} } = await chrome.runtime.sendMessage({ type: "overrides" });
  await chrome.storage.local.set({ auto: { gametype: info.gametype, left: LINEUPS_PER_RUN, gtFor: overrides, firstG: goodPrefix[formatOf(info.gametype)] || null } });
  await autoStep();
}

async function stopAuto(msg) {
  await alog(`СТОП: ${msg}`).catch(() => {});
  saveAutoLog().catch(() => {});
  await chrome.storage.local.set({ auto: null });
  crawl.stop = true;
  crawl.stopMsg = msg;
  setStatus(msg);
}

// One step of the auto run; called on start and after every page load while auto is on.
// Auto-run journal: every decision with its reason, saved as _auto_log.txt (last 400 lines).
async function alog(text) {
  const { autoLog = [] } = await chrome.storage.local.get("autoLog");
  autoLog.push(`${new Date().toLocaleTimeString()}  ${text}`);
  const tail = autoLog.slice(-400);
  await chrome.storage.local.set({ autoLog: tail });
}

// The journal is written to disk only when a run stops (each write is a download). Rewriting
// it every 20 s during a run made Chrome open "Save as" dialogs now and then.
async function saveAutoLog() {
  const { autoLog = [] } = await chrome.storage.local.get("autoLog");
  if (autoLog.length) await chrome.runtime.sendMessage({ type: "debug", name: "_auto_log.txt", text: autoLog.join("\n") + "\n" });
  await saveSkipped();
}

// Lineups the auto run had to skip, kept across runs until captured and written to
// _skipped.txt. A working link for one (from the selector table) goes into
// priority/overrides.json as { stacks: gametype } and is used on the next run.
// Last resort before skipping: pick the lineup in the selector table, the way the user does
// (some lineups don't hold when the page is loaded by URL but open fine from the table).
// Tried once per lineup and run.
async function tryUiSwitch(auto, target, lineups) {
  if ((auto.uiTried || []).includes(target) || !cardAt(0)) return false;
  // Without a collected list of this format the row would be searched through the whole
  // table (15k rows for some formats): skip this step then.
  if (!lineupsFull(lineups, auto.gametype).length) {
    await alog(`  список этого формата не собран — таблицу не листаю`);
    return false;
  }
  await chrome.storage.local.set({ auto: { ...auto, uiTried: [...(auto.uiTried || []), target], navTarget: null, forceUrl: false } });
  await alog(`  пробую выбрать ${target} в таблице «изменить»`);
  const sigPrev = sigOf(snapshot());
  switchFail = "";
  if (await switchLineupUi(target, lineupsFull(lineups, auto.gametype))) {
    for (let i = 0; i < 300 && sigOf(snapshot()) === sigPrev; i++) await sleep(POLL_MS);
    await sleep(1500);
    if (nodeInfo().stacks === target) {
      await alog(`  через таблицу открылся ${target}`);
      return true;
    }
    switchFail = `после выбора в таблице визард ушёл на ${nodeInfo().stacks}`;
  }
  await alog(`  через таблицу не вышло: ${switchFail}`);
  return false;
}

async function markSkipped(auto, stacks, reason) {
  // Several lineups in a row not opening means the wizard stopped serving new ones (e.g. a
  // view limit): stop instead of running through the whole list.
  const cur = (await chrome.storage.local.get("auto")).auto;
  if (cur) await chrome.storage.local.set({ auto: { ...cur, skipRun: (cur.skipRun || 0) + 1 } });
  const { skippedLineups = {} } = await chrome.storage.local.get("skippedLineups");
  skippedLineups[lineupKey(auto.gametype, stacks)] = {
    stacks,
    format: formatOf(auto.gametype),
    tried: gtFor(auto, stacks),
    reason,
    at: new Date().toLocaleString(),
  };
  await chrome.storage.local.set({ skippedLineups });
  saveSkipped().catch(() => {});
}

async function unmarkSkipped(gametype, stacks) {
  const { skippedLineups = {} } = await chrome.storage.local.get("skippedLineups");
  const k = lineupKey(gametype, stacks);
  if (!skippedLineups[k]) return;
  delete skippedLineups[k];
  await chrome.storage.local.set({ skippedLineups });
}

let lastSkippedText = null;
async function saveSkipped() {
  const { skippedLineups = {} } = await chrome.storage.local.get("skippedLineups");
  const rows = Object.values(skippedLineups);
  const text = rows.length
    ? rows
        .map((r, i) => {
          const short = r.stacks.split("-").map((s) => Math.floor(parseFloat(s))).join(" / ");
          return `${i + 1}. ${r.format}   стеки ${short}\n   ${r.stacks}\n   причина: ${r.reason} (пробовал ${r.tried}, ${r.at})`;
        })
        .join("\n\n") + "\n"
    : "Пропущенных лайнапов нет\n";
  // Rewritten only when the list changed (it was rewritten with every log flush).
  if (text === lastSkippedText) return;
  lastSkippedText = text;
  await chrome.runtime.sendMessage({ type: "debug", name: "_skipped.txt", text });
}

// The wizard keeps a lineup under one solution-set prefix only (MTTGeneral_ or MTTSimpleTest_).
// gtFor: the gametype to open a lineup with; altGametype: the untried other prefix, or null.
const GT_PREFIXES = ["MTTGeneral", "MTTSimpleTest"];
// First try: an explicit override, else the prefix the last captured lineup of this format
// opened under (most lineups of a format share one), else the page's.
const gtFor = (auto, stacks) => auto.gtFor?.[stacks] || auto.firstG || auto.gametype;
function altGametype(auto, stacks) {
  if (auto.gtFor?.[stacks]) return null; // the other prefix was tried already
  const g = gtFor(auto, stacks);
  if (!g.includes("_")) return null; // e.g. MTTHUGeneral: no solution-set prefix to swap
  const p = g.slice(0, g.indexOf("_"));
  const other = GT_PREFIXES.find((x) => x !== p);
  return other ? other + g.slice(g.indexOf("_")) : null;
}

async function autoStep() {
  const { auto, lineups, doneLineups } = await getAuto();
  if (!auto) return;
  const list = await listFor(auto.gametype, lineups);
  const todo = list.filter((s) => !doneLineups[lineupKey(auto.gametype, s)] && !(auto.skip || []).includes(s));
  const doneCount = list.length - todo.length;
  if (!todo.length) return stopAuto(`Весь список собран: ${list.length}`);
  // (no per-run limit any more)
  if ((auto.skipRun || 0) >= 3) return stopAuto("3 лайнапа подряд не открылись — похоже, визард не отдаёт новые решения (лимит?). Проверь вручную");
  await alog(`шаг: готово ${doneCount}/${list.length}, следующий ${todo[0]}, на странице ${nodeInfo().gametype} ${nodeInfo().stacks}`);

  // A lineup already fully saved (e.g. loaded from seed/ in a fresh profile) is marked done
  // straight away, without opening it.
  const n = playerCount();
  if (n) {
    const st = await chrome.runtime.sendMessage({ type: "lineupState", format: formatOf(auto.gametype), stacks: todo[0] });
    const complete =
      st?.complete || (st?.bubble || !hasIcm(auto.gametype)) && Array.from({ length: n - 1 }, (_, i) => Array(i).fill("F")).every((folds) => openComplete(st.nodes, folds, n));
    await alog(`  проверка сохранённого: complete=${!!st?.complete} bubble=${!!st?.bubble} узлов=${Object.keys(st?.nodes || {}).length} -> ${complete ? "засчитан без открытия" : "надо открывать"}`);
    if (complete) {
      doneLineups[lineupKey(auto.gametype, todo[0])] = true;
      await chrome.storage.local.set({ doneLineupsV2: doneLineups });
      return autoStep();
    }
  }

  const info = nodeInfo();
  const target = todo[0];
  if (!sameFormat(info.gametype, auto.gametype) || info.stacks !== target) {
    // Opened this lineup's URL already and still not on it: stop instead of reloading forever.
    if (auto.navTarget === target) {
      await chrome.runtime.sendMessage({
        type: "debug",
        name: "_nav_debug.txt",
        text: `want gametype: ${auto.gametype}\nwant stacks:   ${target}\n\npage url: ${location.href}\npage gametype: ${info.gametype}\npage stacks:   ${info.stacks}\n`,
      });
      // Not kept under this solution-set prefix: try the other one (MTTGeneral_ <-> MTTSimpleTest_).
      const alt = altGametype(auto, target);
      if (alt) {
        await alog(`  визард не открыл ${target} как ${gtFor(auto, target)} — пробую ${alt}`);
        await chrome.storage.local.set({ auto: { ...auto, navTarget: null, gtFor: { ...(auto.gtFor || {}), [target]: alt } } });
        return autoStep();
      }
      if (await tryUiSwitch(auto, target, lineups)) return autoStep();
      // The wizard doesn't keep this lineup when opened by URL: skip it for this run.
      await alog(`  визард не открыл ${target} (на странице ${info.gametype} ${info.stacks}) — пропускаю`);
      await markSkipped(auto, target, `визард не открыл (на странице ${info.gametype} ${info.stacks})`);
      await chrome.storage.local.set({ auto: { ...auto, navTarget: null, skip: [...(auto.skip || []), target] } });
      return autoStep();
    }
    setStatus(`Открываю лайнап ${doneCount + 1}/${list.length}…`);
    await sleep(LINEUP_PAUSE_MIN_MS + Math.random() * (LINEUP_PAUSE_MAX_MS - LINEUP_PAUSE_MIN_MS));
    if (!(await getAuto()).auto) return; // stopped during the pause
    // Lineups are opened by URL (the selector-table switch was unreliable on slow re-renders;
    // switchLineupUi is kept but no longer used).
    await chrome.storage.local.set({ auto: { ...auto, navTarget: target } });
    await alog(`  открываю по адресу ${target}`);
    await openUrl(lineupUrl(target, gtFor(auto, target)));
    return; // the next step runs after the reload
  }

  // On the target lineup: wait (up to a minute) for the first history card and the matrix.
  let loaded = false;
  for (let i = 0; i < 600 && !loaded; i++) {
    loaded = !!cardAt(0) && Object.keys(readCells()).length >= 169;
    if (!loaded) await sleep(POLL_MS);
  }
  if (!loaded) {
    // One automatic reload before giving up.
    if (!auto.reloaded) {
      await chrome.storage.local.set({ auto: { ...auto, reloaded: true } });
      await openUrl(location.href);
      return;
    }
    return stopAuto("Страница лайнапа не загрузилась");
  }
  if (auto.forceUrl) {
    auto.forceUrl = false;
    await chrome.storage.local.set({ auto });
  }
  if (auto.reloaded) {
    auto.reloaded = false;
    await chrome.storage.local.set({ auto });
  }
  // Let the page settle before any click: the wizard may still be loading the new lineup's
  // solution, and a click during that applies to the previous lineup and sends the page back
  // to it. Wait at least 3 s and until the matrix has held still for 2 s (max 30 s).
  {
    const t0 = Date.now();
    let prev = sigOf(snapshot());
    let stillSince = Date.now();
    while (Date.now() - t0 < 30000) {
      await sleep(POLL_MS * 2);
      if (nodeInfo().stacks !== target) break;
      const cur = sigOf(snapshot());
      if (cur !== prev) {
        prev = cur;
        stillSince = Date.now();
      }
      if (Date.now() - t0 >= 3000 && Date.now() - stillSince >= 2000) break;
    }
    if (nodeInfo().stacks !== target) {
      // Not our doing: the "opened but not kept" path (other prefix, table, then skip) handles it.
      await alog(`  визард ушёл с ${target} ещё до первого клика (страница ${nodeInfo().stacks})`);
      // One immediate retry of the same link before the other fallbacks.
      if (auto.retryFor !== target) {
        await alog(`  открываю ту же ссылку ещё раз`);
        await chrome.storage.local.set({ auto: { ...auto, retryFor: target, navTarget: target } });
        await openUrl(lineupUrl(target, gtFor(auto, target)));
        return;
      }
      return autoStep();
    }
  }
  await alog(`  страница успокоилась, начинаю`);
  // The page may land on a spot without a solution (empty matrix): go to the first open.
  if (noSolution()) {
    await alog(`  на странице «нет решения» — перехожу к первому открытию`);
    if (nodeInfo().line.length) await goTo([]);
    else if (await waitForCard(0)) {
      await jitter();
      cardTitle(0)?.click();
    }
    await sleep(2000);
    if (noSolution()) {
      await alog(`  у ${target} нет решения даже для первого открытия — пропускаю`);
      await markSkipped(auto, target, "визард: «Для этого спота нет решения»");
      await chrome.storage.local.set({ auto: { ...auto, navTarget: null, skip: [...(auto.skip || []), target] } });
      return autoStep();
    }
  }
  // Without the "strategy + EV" view the cells carry no EV and every node would be wasted.
  if (!(await ensureEv())) {
    await sendEvDebug("auto: ensureEv failed");
    // Right view but no EV in the cells: this lineup doesn't show EV, skip it for this run.
    if (labelIsStratEv()) {
      await alog(`  вид «стратегия + EV», но EV в клетках так и нет — пропускаю ${target} (_ev_debug.txt)`);
      await markSkipped(auto, target, "нет EV в клетках при виде «стратегия + EV»");
      await chrome.storage.local.set({ auto: { ...auto, navTarget: null, skip: [...(auto.skip || []), target] } });
      return autoStep();
    }
    await alog(`  не удалось включить «стратегия + EV», вид: ${viewLabel() ? textOf(viewLabel()) : "?"} (_ev_debug.txt)`);
    return stopAuto("Нет EV в клетках: включи «стратегия + EV» и снова «Авто по списку»");
  }
  // PKO: the bounties are read from the history cards, which must show "$ (~bb)".
  if (isPko()) {
    const b = parseBounties(hspotsText()) || {};
    const both = Object.values(b).filter((x) => x.usd != null && x.bb != null).length;
    await alog(`  баунти: ${Object.entries(b).map(([p, x]) => `${p} $${x.usd ?? "?"} ${x.bb ?? "?"}bb`).join(", ") || "не прочитались"}`);
    if (both < n - 1)
      return stopAuto("Баунти читаются не полностью: кликни по баунти в карточке, чтобы было «$175 (~9.94bb)», и снова «Авто по списку»");
  }
  crawl.expect = target;
  let ok;
  try {
    ok = await crawlOpens();
  } finally {
    crawl.expect = null;
  }
  // The wizard may have switched back to the previous lineup during the crawl.
  if (nodeInfo().stacks !== target && crawl.stopMsg !== DRIFT_MSG) crawl.stopMsg = DRIFT_MSG;
  await alog(`  обход: ok=${ok} новых=${crawl.done} уже были=${crawl.skipped} без решения=${crawl.noSol || 0} стоп=${crawl.stopMsg || "-"} страница=${nodeInfo().stacks}`);
  if (crawl.stopMsg === DRIFT_MSG) {
    // The page left the lineup mid-crawl: open it by URL once (saved nodes are kept).
    // A second drift on the same lineup stops the run instead of reloading forever.
    if (!(await getAuto()).auto) return;
    const altG = altGametype(auto, target);
    if (altG) {
      await alog(`  визард ушёл с ${target} (${gtFor(auto, target)}) — пробую ${altG}`);
      await chrome.storage.local.set({ auto: { ...auto, forceUrl: true, gtFor: { ...(auto.gtFor || {}), [target]: altG } } });
      return autoStep();
    }
    if (auto.forceUrlFor === target) {
      if (await tryUiSwitch(auto, target, lineups)) return autoStep();
      // Bounced twice: skip this lineup for now (not marked done) and go on with the next.
      await alog(`  визард дважды ушёл с ${target} — пропускаю до следующего запуска`);
      await markSkipped(auto, target, "визард дважды ушёл с лайнапа во время обхода");
      await chrome.storage.local.set({ auto: { ...auto, forceUrl: false, forceUrlFor: null, skip: [...(auto.skip || []), target] } });
      return autoStep();
    }
    await chrome.storage.local.set({ auto: { ...auto, forceUrl: true, forceUrlFor: target } });
    return autoStep();
  }
  if (!(await getAuto()).auto) return; // stopped by the user meanwhile
  if (!ok) return stopAuto(`Остановлено на лайнапе ${doneCount + 1}/${list.length}`);
  // A lineup only counts as done with its bubble factors; without them stop so it's noticed.
  const { has: hasBubble } = await chrome.runtime.sendMessage({ type: "hasBubble", href: location.href });
  if (nodeInfo().stacks !== target) return autoStep();
  if (!hasBubble && hasIcm()) return stopAuto(`Бабл-факторы не прочитались на лайнапе ${doneCount + 1}/${list.length}`);
  await alog(`  отмечаю готовым ${target}`);
  await chrome.runtime.sendMessage({ type: "markComplete", href: location.href });
  // Remember which prefix worked, so the next lineups of this format try it first.
  {
    const g = nodeInfo().gametype;
    const { goodPrefix = {} } = await chrome.storage.local.get("goodPrefix");
    goodPrefix[formatOf(g)] = g;
    await chrome.storage.local.set({ goodPrefix });
    auto.firstG = g;
  }
  doneLineups[lineupKey(auto.gametype, target)] = true;
  await unmarkSkipped(auto.gametype, target);
  const afterDone = (await chrome.storage.local.get("auto")).auto;
  if (afterDone) await chrome.storage.local.set({ auto: { ...afterDone, skipRun: 0 } });
  await chrome.storage.local.set({ doneLineupsV2: doneLineups, auto: { ...auto, left: auto.left - 1 } });
  await autoStep();
}

async function autoProgress() {
  const { auto, lineups, doneLineups } = await getAuto();
  const g = auto?.gametype || nodeInfo().gametype;
  const list = g ? await listFor(g, lineups) : [];
  const done = list.filter((s) => doneLineups[lineupKey(g, s)]).length;
  return { running: !!auto, total: list.length, done };
}

// Resume an auto run after the page reloaded on the next lineup.
setTimeout(() => autoStep().catch((e) => setStatus("Ошибка авто: " + e.message)), 1500);

// ---------- panel ----------

let panel = null;
let statusText = "";

function setStatus(t) {
  statusText = t;
  renderPanel();
}

function renderPanel() {
  if (!panel) {
    panel = document.createElement("div");
    panel.style.cssText =
      "position:fixed;right:12px;bottom:12px;z-index:2147483647;background:#1b1f26;color:#e6e9ef;" +
      "border:1px solid #313945;border-radius:8px;padding:8px 10px;font:12px sans-serif;" +
      "display:flex;gap:8px;align-items:center;box-shadow:0 4px 16px rgba(0,0,0,.4)";
    document.body.appendChild(panel);
  }
  panel.innerHTML = "";
  const btn = document.createElement("button");
  btn.textContent = crawl.running ? "Стоп" : "Собрать открытия + ответы";
  btn.style.cssText =
    "border:0;border-radius:5px;padding:5px 10px;cursor:pointer;font:600 12px sans-serif;color:#fff;" +
    `background:${crawl.running ? "#d9534f" : "#2e9e55"}`;
  btn.onclick = () => (crawl.running ? Object.assign(crawl, { stop: true, stopMsg: "Остановлено кнопкой «Стоп»" }) : crawlOpens());
  const rec = document.createElement("button");
  rec.textContent = recorder.on ? `● Стоп записи (${recorder.events.length})` : "Запись";
  rec.style.cssText =
    "border:0;border-radius:5px;padding:5px 10px;cursor:pointer;font:600 12px sans-serif;color:#fff;" +
    `background:${recorder.on ? "#d9534f" : "#3a4250"}`;
  rec.onclick = toggleRecorder;
  const list = document.createElement("button");
  list.textContent = "Собрать список";
  list.style.cssText = rec.style.cssText.replace(/background:[^;]*/, "background:#3a4250");
  list.onclick = () => {
    setStatus("Собираю список…");
    collectLineups().catch((e) => setStatus("Ошибка: " + e.message));
  };
  const auto = document.createElement("button");
  auto.textContent = autoUi.running ? `Стоп авто (${autoUi.done}/${autoUi.total})` : `Авто по списку (${autoUi.done}/${autoUi.total})`;
  auto.style.cssText = rec.style.cssText.replace(/background:[^;]*/, `background:${autoUi.running ? "#d9534f" : "#2e6e9e"}`);
  auto.onclick = () =>
    autoUi.running ? stopAuto("Авто остановлено") : startAuto().catch((e) => setStatus("Ошибка: " + e.message));
  // Loads already captured lineups (Downloads/GTOW_capture) into this profile's storage, so a
  // fresh Chrome profile skips them instead of capturing them again.
  const imp = document.createElement("button");
  imp.textContent = "Загрузить собранное";
  imp.title = "Выбери папку Загрузки\\GTOW_capture";
  imp.style.cssText = rec.style.cssText.replace(/background:[^;]*/, "background:#3a4250");
  imp.onclick = () => importCaptured().catch((e) => setStatus("Ошибка импорта: " + e.message));
  const status = document.createElement("span");
  status.textContent = statusText || "GTOW Capture";
  panel.append(btn, list, auto, imp, rec, status);
}

function importCaptured() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.webkitdirectory = true;
    input.multiple = true;
    input.onchange = async () => {
      const files = [...input.files].filter((f) => f.name.endsWith(".json") && !f.name.startsWith("_"));
      let added = 0;
      let i = 0;
      for (const f of files) {
        i++;
        setStatus(`Загружаю собранное… ${i}/${files.length}`);
        try {
          const tree = JSON.parse(await f.text());
          if (!tree?.gametype || !tree?.nodes) continue;
          const { added: a } = await chrome.runtime.sendMessage({ type: "importTree", tree });
          if (a) added++;
        } catch {}
      }
      autoUi = await autoProgress();
      setStatus(`Загружено лайнапов: ${added} новых из ${files.length} файлов`);
      resolve();
    };
    input.click();
  });
}

let autoUi = { running: false, total: 0, done: 0 };
async function refreshAutoUi() {
  autoUi = await autoProgress();
  renderPanel();
}
chrome.storage.onChanged.addListener((changes) => {
  if (changes.auto || changes.lineups || changes.doneLineupsV2) refreshAutoUi();
});
refreshAutoUi();

// ---------- click recorder ----------
// Logs what the user clicks (element, its classes/data-tst, its ancestors, URL before and
// after) so the crawl can learn to repeat it. Saved as Downloads/GTOW_capture/_clicks_log.txt.

const recorder = { on: false, events: [] };

function describeEl(el) {
  const strip = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const one = (e) =>
    `<${e.tagName.toLowerCase()}` +
    (e.id ? ` id="${e.id}"` : "") +
    (e.className && typeof e.className === "string" ? ` class="${strip(e.className)}"` : "") +
    (e.dataset?.tst ? ` data-tst="${e.dataset.tst}"` : "") +
    `> "${strip(e.innerText).slice(0, 80)}"`;
  const chain = [];
  for (let e = el, i = 0; e && e !== document.body && i < 8; e = e.parentElement, i++) chain.push(one(e));
  return chain.join("\n      ↑ ");
}

function onRecordClick(e) {
  if (panel?.contains(e.target)) return;
  const entry = { t: new Date().toISOString(), before: location.href, el: describeEl(e.target) };
  recorder.events.push(entry);
  setTimeout(() => {
    entry.after = location.href;
    const dialogs = [...document.querySelectorAll('[class*="floatbox"], [class*="modal"], [role="dialog"]')]
      .filter((d) => d.offsetParent !== null)
      .map((d) => strip2(d.className));
    entry.openDialogs = dialogs;
  }, 1500);
  renderPanel();
}
const strip2 = (s) => String(s || "").replace(/\s+/g, " ").trim();

async function toggleRecorder() {
  if (!recorder.on) {
    recorder.on = true;
    recorder.events = [];
    document.addEventListener("click", onRecordClick, true);
    setStatus("Записываю клики…");
    return;
  }
  recorder.on = false;
  document.removeEventListener("click", onRecordClick, true);
  await sleep(1600); // let the last click's "after" fill in
  const text = recorder.events
    .map(
      (ev, i) =>
        `#${i + 1} ${ev.t}\n  before: ${ev.before}\n  after:  ${ev.after || "?"}\n` +
        `  dialogs: ${(ev.openDialogs || []).join(" | ") || "-"}\n  clicked: ${ev.el}`
    )
    .join("\n\n");
  await chrome.runtime.sendMessage({ type: "debug", name: "_clicks_log.txt", text });
  setStatus(`Запись сохранена: ${recorder.events.length} кликов`);
}

if (document.body) renderPanel();
else addEventListener("DOMContentLoaded", renderPanel);
