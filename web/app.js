"use strict";

const state = {
  config: null,
  charts: {},
  ttype: null,
  field: null,
  phase: null,
  tableSize: null,
  stackSetId: null,
  hero: null,
  line: null,
  view: "chart",
  bf: false, // showing the stack set's bubble-factor table instead of a hero chart
  modalOpen: false,
  sort: { col: null, dir: 0 },
  editingStackId: null,
};

let zoom = { scale: 1, tx: 0, ty: 0 };
let panDrag = null;

function genId(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function positionsForTableSize(tableSize) {
  if (!state.config) return [];
  return state.config.positions_by_table_size[String(tableSize)] || [];
}

// Table can only shrink below full ring at the final table — everywhere else it's 8-handed.
const FINAL_TABLE_PHASE_ID = "final_table";

// AoF (all-in or fold) charts don't depend on the tournament's field size or phase: an AoF
// stack-set lives under any "Турнирные игроки"/"Фаза" and at any table size.
const AOF_TTYPE_ID = "aof";
const isAof = () => state.ttype === AOF_TTYPE_ID;

function tableSizesForPhase(phase) {
  if (!state.config) return [8];
  if (isAof()) return state.config.table_sizes;
  return phase === FINAL_TABLE_PHASE_ID ? state.config.table_sizes : [8];
}

// Phase as it goes into chart keys: AoF charts are shared across every phase.
function effectivePhase() {
  return isAof() ? "any" : state.phase;
}

// Chart keys normally embed the exact "Турнирные игроки" value, but 2-max final-table
// charts are pooled across all of them (see stackSetsForCurrentAxes) — so the key has to
// collapse to one shared placeholder there too, or the same stack-set would need a
// separate pasted screenshot per field-size chip, defeating the whole point of merging.
function effectiveField() {
  const merged = isAof() || (state.tableSize === 2 && state.phase === FINAL_TABLE_PHASE_ID);
  return merged ? "any" : state.field;
}

function stackSetsForCurrentAxes() {
  if (!state.config) return [];
  // Heads-up at the final table is the one spot where the original tournament size
  // stops mattering — only stack depth does. So 2-max final-table stack-sets are pooled
  // across every "Турнирные игроки" value instead of being split per field size.
  if (isAof()) {
    return state.config.stack_sets.filter((s) => s.ttype === AOF_TTYPE_ID && s.table_size === state.tableSize);
  }
  const mergeFieldSizes = state.tableSize === 2 && state.phase === FINAL_TABLE_PHASE_ID;
  return state.config.stack_sets.filter(
    (s) =>
      s.ttype === state.ttype &&
      (mergeFieldSizes || s.field === state.field) &&
      s.phase === state.phase &&
      s.table_size === state.tableSize
  );
}

function currentStackSet() {
  if (!state.config || !state.stackSetId) return null;
  return state.config.stack_sets.find((s) => s.id === state.stackSetId) || null;
}

function buildKey(ttype, field, phase, tableSize, stackSetId, hero, line) {
  return [ttype, field, phase, tableSize + "p", stackSetId, hero, line]
    .join("__")
    .toLowerCase();
}

function currentKey() {
  if (!state.ttype || !state.field || !state.phase || !state.tableSize) return null;
  if (!state.stackSetId) return null;
  if (state.bf) return buildKey(state.ttype, effectiveField(), effectivePhase(), state.tableSize, state.stackSetId, "bf", "bf");
  if (!state.hero || !state.line) return null;
  return buildKey(
    state.ttype,
    effectiveField(),
    effectivePhase(),
    state.tableSize,
    state.stackSetId,
    state.hero,
    state.line
  );
}

function phaseLabel(id) {
  const p = state.config.phases.find((x) => x.id === id);
  return p ? p.label : id;
}

function ttypeLabel(id) {
  const t = state.config.tournament_types.find((x) => x.id === id);
  return t ? t.label : id;
}

// ---------- action tree (facing lines) ----------
//
// A line is either "open" (hero is first to act) or a chain of every LIVE action taken
// so far, encoded as "vs_{pos1}_{action1}_{pos2}_{action2}_...". Folds never get appended
// to the chain — a fold doesn't change what money/commitment the next player is facing,
// it just passes the exact same chain forward. This is what makes
// "CO raise, BTN call, SB push" (line vs_co_raise_btn_call_sb_push) a genuinely different
// chart from "SB push, nobody acted before" (line vs_sb_push) — the two must never collapse
// to the same key, since they're different ranges/ICM situations for BB.

const ACTION_LABELS = { raise: "Рейз", call: "Колл", push: "Пуш", fold: "Фолд" };

// SB always gets the extra Call (limping into BB). At a 2-max table the button posts the
// small blind and is itself named "SB" in positions_by_table_size["2"], so this needs no
// table-size special-casing — the name alone already identifies it.
function isSmallBlindLike(pos) {
  return pos === "SB";
}

// What a position can do when it's the one opening the pot (nobody has acted yet).
// SB (or heads-up BTN) always gets Call too — everyone else only Raise/Push, since
// there's nothing to call when opening.
function openingActionsForPosition(pos) {
  return isSmallBlindLike(pos) ? ["raise", "call", "push"] : ["raise", "push"];
}

// What a position can do when it's reacting to `facedAction` from someone earlier.
// SB (or heads-up BTN) always keeps its extra Call regardless of what it's facing.
// Everyone else gets Call whenever there's an actual raise to call — either facing it
// directly, or facing a raise that someone already called (a squeeze spot, still just
// "calling the raise and the caller(s)"), or facing a push (calling the all-in). Not on
// BB (which never reaches here anyway — see the nextPos check in renderActionButtons,
// BB is always last to act). Facing a push there's no non-all-in raise available —
// re-shoving is the Push button — so the Raise button is dropped for that branch.
function facingActionsForPosition(pos, facedAction) {
  if (isSmallBlindLike(pos)) {
    return facedAction === "push" ? ["call", "push"] : ["raise", "call", "push"];
  }
  if (facedAction === "push") return ["call", "push"];
  return facedAction === "raise" || facedAction === "call" ? ["raise", "call", "push"] : ["raise", "push"];
}

function openLineId() {
  return state.config.lines[0]?.id || "open";
}

// A push is an all-in, so a pusher's push size equals their own stack. For hero to have
// a real "push" option over earlier push(es), hero's stack must be strictly bigger than
// the largest push already on the table — otherwise hero going all-in isn't a raise,
// it's just a call (or a short call-off) and the Push button should be hidden. Without
// stack data loaded we default to allowing Push, so the UI doesn't get artificially
// locked out.
function canOverPushPushesInChain(hero, chain) {
  if (!chain) return true;
  const pushSteps = chain.filter((step) => step.action === "push");
  if (pushSteps.length === 0) return true;
  const ss = currentStackSet();
  if (!ss || !ss.stacks) return true;
  const heroStack = ss.stacks[hero];
  if (heroStack == null) return true;
  const maxPush = pushSteps.reduce((m, step) => {
    const pusherPos = Object.keys(ss.stacks).find((p) => p.toLowerCase() === step.pos);
    const amt = pusherPos ? ss.stacks[pusherPos] : null;
    return amt != null && amt > m ? amt : m;
  }, 0);
  return heroStack > maxPush;
}

// "vs_co_raise_btn_call" -> [{pos:"co", action:"raise"}, {pos:"btn", action:"call"}]
// Returns null if the string isn't shaped like a facing-line at all.
function parseLineChain(line) {
  if (!line || !line.startsWith("vs_")) return null;
  const parts = line.slice(3).split("_");
  if (!parts.length || parts.length % 2 !== 0) return null;
  const chain = [];
  for (let i = 0; i < parts.length; i += 2) {
    chain.push({ pos: parts[i], action: parts[i + 1] });
  }
  return chain;
}

function extendLine(currentLine, actingPos, action) {
  const segment = `${actingPos.toLowerCase()}_${action}`;
  return currentLine === openLineId() ? `vs_${segment}` : `${currentLine}_${segment}`;
}

function facedActionOf(line) {
  const chain = parseLineChain(line);
  return chain && chain.length ? chain[chain.length - 1].action : null;
}

// How many raises have already happened in this hand, so the Raise button can be
// labelled correctly: the very first raise is just "Рейз" (an open), the next one is a
// 3-бет, the one after that a 4-бет, and so on. Calls/pushes in between don't reset or
// advance the count — only actual raises do.
function raiseCountInLine(line) {
  const chain = parseLineChain(line);
  if (!chain) return 0;
  return chain.filter((step) => step.action === "raise").length;
}

function isFourBetReopenLine(line, hero) {
  // Reopen lines are single-step "vs_{pos}_raise" chains where the raiser sits AFTER
  // hero — the hand came back to the original opener after someone later 3-бет and
  // everyone between folded. Storage-wise it looks like a first raise, but in the real
  // hand it's always the 4th bet (their open, the 3-бет, this re-raise). "bbsqz" is
  // the same story encoded with a marker (BB squeezed over opener + caller). A chain
  // whose raiser sits BEFORE hero is just a normal open that hero is facing — raising
  // it is a plain 3-бет. "bbiso" is BB's iso-raise over a pure limp; the limper's next
  // raise there really is a 3-бет, not a 4-бет.
  const chain = parseLineChain(line);
  if (!chain || chain.length !== 1) return false;
  const step = chain[0];
  if (step.action !== "raise" || step.pos === "bbiso") return false;
  if (step.pos === "bbsqz") return true;
  if (!hero) return false;
  const positions = positionsForTableSize(state.tableSize);
  const stepIdx = positions.findIndex((p) => p.toLowerCase() === step.pos);
  const heroIdx = positions.indexOf(hero);
  return stepIdx !== -1 && heroIdx !== -1 && stepIdx > heroIdx;
}

function raiseButtonLabel(line) {
  if (isFourBetReopenLine(line, state.hero)) return "4-бет";
  const count = raiseCountInLine(line);
  if (count === 0) return "Рейз";
  // Raise, then a call behind it (so two+ players are already committed) — re-raising
  // over both of them is a squeeze, not a plain 3-бет, even though it's still the first
  // re-raise of the hand (count === 1).
  if (count === 1 && facedActionOf(line) === "call") return "Сквиз";
  return `${count + 2}-бет`;
}

// A chain is valid for hero if every step is a real position seated strictly before the
// next one (and before hero), and each step's action was actually available to that
// position given what IT was facing at that point (the previous step, or "opening" for
// the first step). Gaps between consecutive positions are fine — that's just folded
// players, who never leave a mark on the chain.
function isValidLine(hero, line) {
  if (line === openLineId()) return true;
  const chain = parseLineChain(line);
  if (!chain) return false;

  // Special case: action looping back to an earlier seat after a reopen. Every other
  // line only ever flows forward, but when a later position re-raises/pushes over the
  // opener and everyone between folds (including BB), the opener gets the hand back
  // and now legitimately faces a "later" position. Line shapes:
  //  - vs_{pos}_{raise|push}: pos (a real later seat) 3-бет/сквиз or pushes — loops back
  //    to the original raiser. Covers both the direct BB-reopen (vs_bb_raise/push) and
  //    the SB/CO/etc re-raise + BB fold cases.
  //  - vs_bbiso_{raise|push}: BB isolates a pure limp (only SB, or heads-up BTN, can
  //    open with Call) — loops back to that limper. "bbiso" isn't a real seat, it's a
  //    marker distinguishing this from vs_bb_raise so the two never collide on the same
  //    key even when they'd loop back to the same position.
  if (chain.length === 1) {
    const step = chain[0];
    if (step.action === "raise" || step.action === "push") {
      // "bbiso" / "bbsqz" are non-seat markers for BB's iso-raise over a limp and BB's
      // squeeze over a raise+call — distinguishing those from the plain BB 3-бет reopen
      // keyed by "bb". All three loop back to an earlier seat.
      if (step.pos === "bbiso" || step.pos === "bbsqz") return hero !== "BB";
      const positions = positionsForTableSize(state.tableSize);
      const stepIdx = positions.findIndex((p) => p.toLowerCase() === step.pos);
      const heroIdx = positions.indexOf(hero);
      if (stepIdx !== -1 && heroIdx !== -1 && stepIdx > heroIdx) return true;
    }
  }

  const positions = positionsForTableSize(state.tableSize);
  const heroIdx = positions.indexOf(hero);
  let prevIdx = -1;
  let prevAction = null;
  for (const step of chain) {
    const posIdx = positions.findIndex((p) => p.toLowerCase() === step.pos);
    if (posIdx === -1 || posIdx <= prevIdx || posIdx >= heroIdx) return false;
    const allowed =
      prevAction === null
        ? openingActionsForPosition(positions[posIdx])
        : facingActionsForPosition(positions[posIdx], prevAction);
    if (!allowed.includes(step.action)) return false;
    prevIdx = posIdx;
    prevAction = step.action;
  }
  return true;
}

function setHeroAndLine(hero, line) {
  state.bf = false;
  state.hero = hero;
  state.line = line === openLineId() || isValidLine(hero, line) ? line : openLineId();
}

// ---------- hash routing ----------

function encodeHash() {
  const p = new URLSearchParams();
  if (state.ttype) p.set("ttype", state.ttype);
  if (state.field) p.set("field", state.field);
  if (state.phase) p.set("phase", state.phase);
  if (state.tableSize) p.set("table", state.tableSize);
  if (state.stackSetId) p.set("stack", state.stackSetId);
  if (state.hero) p.set("hero", state.hero);
  if (state.line) p.set("line", state.line);
  if (state.bf) p.set("bf", "1");
  if (state.view !== "chart") p.set("view", state.view);
  return p.toString();
}

function applyHash() {
  history.replaceState(null, "", "#" + encodeHash());
}

function parseHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  return {
    ttype: p.get("ttype"),
    field: p.get("field") ? Number(p.get("field")) : null,
    phase: p.get("phase"),
    tableSize: p.get("table") ? Number(p.get("table")) : null,
    stackSetId: p.get("stack"),
    hero: p.get("hero"),
    line: p.get("line"),
    view: p.get("view") || "chart",
    bf: p.get("bf") === "1",
  };
}

function resolveStateFromHash(fromHash) {
  const cfg = state.config;
  state.ttype =
    fromHash.ttype && cfg.tournament_types.some((t) => t.id === fromHash.ttype)
      ? fromHash.ttype
      : cfg.tournament_types[0]?.id || null;
  state.field =
    fromHash.field && cfg.field_sizes.includes(fromHash.field)
      ? fromHash.field
      : cfg.field_sizes[0] || null;
  state.phase =
    fromHash.phase && cfg.phases.some((p) => p.id === fromHash.phase)
      ? fromHash.phase
      : cfg.phases[0]?.id || null;
  const allowedSizes = tableSizesForPhase(state.phase);
  state.tableSize =
    fromHash.tableSize && allowedSizes.includes(fromHash.tableSize)
      ? fromHash.tableSize
      : allowedSizes.includes(8)
        ? 8
        : allowedSizes[0] || null;
  state.view = fromHash.view === "coverage" ? "coverage" : "chart";

  const matchingSets = stackSetsForCurrentAxes();
  state.stackSetId =
    fromHash.stackSetId && matchingSets.some((s) => s.id === fromHash.stackSetId)
      ? fromHash.stackSetId
      : matchingSets[0]?.id || null;

  const positions = positionsForTableSize(state.tableSize);
  const hero =
    fromHash.hero && positions.includes(fromHash.hero) ? fromHash.hero : positions[0] || null;
  setHeroAndLine(hero, fromHash.line);
  state.bf = fromHash.bf;
}

function reconcileAfterAxisChange() {
  const allowedSizes = tableSizesForPhase(state.phase);
  if (!allowedSizes.includes(state.tableSize)) {
    state.tableSize = allowedSizes.includes(8) ? 8 : allowedSizes[0] || null;
  }
  const matchingSets = stackSetsForCurrentAxes();
  if (!matchingSets.some((s) => s.id === state.stackSetId)) {
    state.stackSetId = matchingSets[0]?.id || null;
  }
  const positions = positionsForTableSize(state.tableSize);
  const hero = positions.includes(state.hero) ? state.hero : positions[0] || null;
  setHeroAndLine(hero, state.line);
}

// ---------- rendering ----------

function renderAll() {
  renderContextCard();
  renderPositionCards();
  renderViewTabs();
  renderActionButtons();
  renderMainView();
  if (state.modalOpen) {
    renderModalFilters();
    renderStackTable();
  }
  applyHash();
}

function renderContextCard() {
  const el = document.getElementById("contextCard");
  const ss = currentStackSet();
  if (!ss) {
    el.innerHTML = `
      <div class="meta">Нет стек-сета для этих осей</div>
      <button id="openModalBtn">+ добавить стек-сет</button>
    `;
  } else {
    el.innerHTML = `
      <div class="avg">MTT Avg. ${ss.avg}bb</div>
      ${isAof()
        ? `<div class="meta">AoF · ${state.tableSize} игроков</div>`
        : `<div class="meta">ICM ${escapeHtml(ttypeLabel(state.ttype))}</div>
      <div class="meta">${escapeHtml(phaseLabel(state.phase))}</div>`}
      <button id="openModalBtn">изменить</button>
    `;
  }
  document.getElementById("openModalBtn").addEventListener("click", openModal);
}

function renderPositionCards() {
  const el = document.getElementById("positionCards");
  const positions = positionsForTableSize(state.tableSize);
  const ss = currentStackSet();
  el.innerHTML = positions
    .map((pos) => {
      const stack = ss ? ss.stacks[pos] : null;
      const bounty = ss ? ss.bounties?.[pos] : null;
      const hasChart = ss
        ? !!state.charts[buildKey(state.ttype, effectiveField(), effectivePhase(), state.tableSize, state.stackSetId, pos, openLineId())]
        : false;
      const active = !state.bf && pos === state.hero;
      return `
        <button class="position-card${active ? " active" : ""}${hasChart ? " has-chart" : ""}" data-pos="${pos}">
          <span class="chart-dot"></span>
          <span class="pos-name">${pos}</span>
          <span class="pos-stack">${stack != null ? stack + "bb" : "—"}</span>
          ${bounty ? `<span class="pos-bounty">◎ $${bounty}</span>` : ""}
        </button>
      `;
    })
    .join("") + bfCardHtml(ss);
  el.querySelectorAll(".position-card[data-pos]").forEach((card) => {
    card.addEventListener("click", () => {
      setHeroAndLine(card.dataset.pos, openLineId());
      renderAll();
    });
  });
  document.getElementById("bfCard").addEventListener("click", () => {
    state.bf = true;
    renderAll();
  });
}

function bfCardHtml(ss) {
  const hasChart = ss
    ? !!state.charts[buildKey(state.ttype, effectiveField(), effectivePhase(), state.tableSize, state.stackSetId, "bf", "bf")]
    : false;
  return `
    <button class="position-card bf-card${state.bf ? " active" : ""}${hasChart ? " has-chart" : ""}" id="bfCard">
      <span class="chart-dot"></span>
      <span class="pos-name">BF</span>
      <span class="pos-stack">бабл-факторы</span>
    </button>
  `;
}

function renderViewTabs() {
  document.querySelectorAll("#viewTabs button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === state.view);
  });
  document.getElementById("mainArea").style.display = state.view === "chart" ? "flex" : "none";
  document.getElementById("coverageArea").style.display = state.view === "coverage" ? "block" : "none";
  if (state.view === "coverage") renderCoverage();
}

// BB is always last to act, so normally it gets no buttons at all — there's no next seat
// to hand the hand off to. Three exceptions loop the action back to an earlier seat instead:
//  - Facing exactly one aggressive action (a raise, possibly with calls behind it — a
//    squeeze spot) and nothing re-raised over it: BB can 3-бет/сквиз OR push, reopening
//    whoever originally raised under "vs_bb_raise" / "vs_bb_push".
//  - Someone raised, then someone ELSE 3-бет or pushed over that raise before it reached
//    BB (two or more aggressive actions in the chain): the hand only really resolves once
//    the original raiser has responded to that re-raise, so BB's only real option is Fold
//    — which loops back to the original raiser under the same "vs_bb_raise" reopen chart
//    (we don't distinguish who exactly made the second aggressive move).
//  - Facing a pure limp (only SB, or heads-up BTN, can open with Call, so this chain is
//    always exactly one Call step): BB can isolate with a Raise or a Push, reopening the
//    limper under "vs_bbiso_raise"/"vs_bbiso_push".
function renderBbReopenButton(el) {
  const positions = positionsForTableSize(state.tableSize);
  const chain = parseLineChain(state.line);
  const aggressionSteps = chain ? chain.filter((step) => step.action === "raise" || step.action === "push") : [];

  if (aggressionSteps.length === 1 && aggressionSteps[0].action === "raise") {
    const raiserPos = positions.find((p) => p.toLowerCase() === aggressionSteps[0].pos);
    if (!raiserPos) {
      el.innerHTML = "";
      return;
    }
    // A caller sitting between the opener and BB turns BB's re-raise/push into a squeeze
    // — different spot, different chart — so tag the reopen line with "bbsqz" instead of
    // "bb" to keep the two apart ("vs_bbsqz_raise" / "vs_bbsqz_push" vs the plain
    // "vs_bb_raise" / "vs_bb_push" with no caller behind).
    const hasCallerBehind = chain.some((step) => step.action === "call");
    const reopenTag = hasCallerBehind ? "bbsqz" : "bb";
    // At or below ~18bb, a 3-бет/сквиз from BB is never a real non-all-in raise — it's
    // just a push, which is already its own button. Hide the raise button in that case.
    const ss = currentStackSet();
    const bbStack = ss && ss.stacks ? ss.stacks["BB"] : null;
    const noRaiseOption = bbStack != null && bbStack <= 18;
    const raiseBtn = noRaiseOption
      ? ""
      : `<button class="action-btn action-raise" data-action="raise">${raiseButtonLabel(state.line)}</button>`;
    el.innerHTML = `
      ${raiseBtn}
      <button class="action-btn action-push" data-action="push">${ACTION_LABELS.push}</button>
    `;
    el.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        setHeroAndLine(raiserPos, `vs_${reopenTag}_${btn.dataset.action}`);
        renderAll();
      });
    });
    return;
  }

  if (aggressionSteps.length >= 2 && aggressionSteps[0].action === "raise") {
    const raiserPos = positions.find((p) => p.toLowerCase() === aggressionSteps[0].pos);
    if (!raiserPos) {
      el.innerHTML = "";
      return;
    }
    // The second aggressive step is who actually 3-бет/pushed over the opener. Loop the
    // opener back facing THAT seat, so a BTN open + SB 3-бет + BB fold goes to
    // "vs_sb_raise", not "vs_bb_raise" (which is reserved for BB's own 3-бет).
    const reraiser = aggressionSteps[1];
    el.innerHTML = `<button class="action-btn action-fold" data-action="fold">Фолд</button>`;
    el.querySelector("button").addEventListener("click", () => {
      setHeroAndLine(raiserPos, `vs_${reraiser.pos}_${reraiser.action}`);
      renderAll();
    });
    return;
  }

  // Facing push(es) with no raise in the chain: lone shove, or multiple shoves, with or
  // without callers behind. BB's choices are Fold or Call (match the shove). Push only
  // makes sense when the chain has EXACTLY ONE push AND a caller behind it — only then
  // does BB over-shoving create a fresh decision for that caller (fold or call the
  // small extra). If someone has already re-pushed over the first push, any caller is
  // already facing that bigger shove on their own — BB's push adds nothing new, so
  // hide the button. When shown, Push routes to the caller under "vs_bb_push".
  if (aggressionSteps.length >= 1 && aggressionSteps.every((step) => step.action === "push")) {
    const firstCallStep = chain.find((step) => step.action === "call");
    const canPush = canOverPushPushesInChain("BB", chain);
    const callerPos =
      canPush && aggressionSteps.length === 1 && firstCallStep
        ? positions.find((p) => p.toLowerCase() === firstCallStep.pos)
        : null;
    const pushButton = callerPos
      ? `<button class="action-btn action-push" data-action="push">${ACTION_LABELS.push}</button>`
      : "";
    el.innerHTML = `
      <button class="action-btn action-fold" data-action="fold">Фолд</button>
      <button class="action-btn action-call" data-action="call">Колл</button>
      ${pushButton}
    `;
    if (callerPos) {
      el.querySelector('[data-action="push"]').addEventListener("click", () => {
        setHeroAndLine(callerPos, "vs_bb_push");
        renderAll();
      });
    }
    return;
  }

  if (aggressionSteps.length === 0 && chain && chain.length === 1 && chain[0].action === "call") {
    const limperPos = positions.find((p) => p.toLowerCase() === chain[0].pos);
    if (!limperPos) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML = ["raise", "push"]
      .map((a) => `<button class="action-btn action-${a}" data-action="${a}">${ACTION_LABELS[a]}</button>`)
      .join("");
    el.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        setHeroAndLine(limperPos, `vs_bbiso_${btn.dataset.action}`);
        renderAll();
      });
    });
    return;
  }

  el.innerHTML = "";
}

function renderActionButtons() {
  const el = document.getElementById("actionButtons");
  if (state.bf) {
    el.innerHTML = "";
    return;
  }
  const positions = positionsForTableSize(state.tableSize);
  const idx = positions.indexOf(state.hero);
  const nextPos = idx >= 0 ? positions[idx + 1] : null;
  if (!nextPos) {
    renderBbReopenButton(el);
    return;
  }
  const actingPos = state.hero;
  const facingAction = state.line !== openLineId();
  const baseActions = facingAction
    ? facingActionsForPosition(actingPos, facedActionOf(state.line))
    : openingActionsForPosition(actingPos);
  // Below ~50bb a re-raise over a 3-бет is never a real non-all-in raise — it's just a
  // push, which is already offered as its own button. So once hero is facing a 3-бет
  // (two raises already happened), the Raise button disappears entirely; there's no
  // path left to ever reach a 4-бет/5-бет button. Same reasoning at ~35bb effective for
  // the reopened "vs_bb_raise" spot specifically — the original raiser facing BB's
  // 3-бет/сквиз only ever pushes over it, no separate 4-бет button.
  const raiseCount = raiseCountInLine(state.line);
  const noRaiseOption =
    raiseCount >= 2 || state.line === "vs_bb_raise" || state.line === "vs_bbsqz_raise";
  // If someone has already pushed and hero's stack is <= that push, going all-in isn't
  // a raise — it's just a (short) call, so hide the Push button.
  const chainForStacks = parseLineChain(state.line);
  const noPushOption = !canOverPushPushesInChain(actingPos, chainForStacks);
  let allowedActions = noRaiseOption ? baseActions.filter((a) => a !== "raise") : baseActions;
  if (noPushOption) allowedActions = allowedActions.filter((a) => a !== "push");
  const actions = facingAction ? ["fold", ...allowedActions] : allowedActions;
  const labelFor = (a) => (a === "raise" ? raiseButtonLabel(state.line) : ACTION_LABELS[a]);
  el.innerHTML = actions
    .map((a) => `<button class="action-btn action-${a}" data-action="${a}">${labelFor(a)}</button>`)
    .join("");
  el.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.action;
      if (action === "fold") {
        setHeroAndLine(nextPos, state.line);
      } else {
        setHeroAndLine(nextPos, extendLine(state.line, actingPos, action));
      }
      renderAll();
    });
  });
}

function renderMainView() {
  const key = currentKey();
  const img = document.getElementById("chartImage");
  const dropzone = document.getElementById("dropzone");
  const entry = key ? state.charts[key] : null;

  if (entry) {
    img.style.display = "block";
    dropzone.style.display = "none";
    const stamp = key + "@" + entry.updated_at;
    if (img.dataset.src !== stamp) {
      img.dataset.src = stamp;
      img.onload = () => {
        const saved = loadZoomFromStorage();
        if (saved) {
          zoom = saved;
          applyZoom();
        } else {
          fitToWidth();
        }
      };
      chartImageUrl(key, entry)
        .then((url) => {
          if (img.dataset.src === stamp) img.src = url;
        })
        .catch((e) => console.error(e));
    }
  } else {
    img.style.display = "none";
    img.removeAttribute("src");
    img.dataset.src = "";
    dropzone.style.display = "flex";
    dropzone.textContent = state.stackSetId
      ? "Ctrl+V чтобы вставить скрин, или перетащи файл сюда"
      : "Сначала выбери или создай стек-сет («изменить» вверху)";
  }
}

function renderCoverage() {
  const el = document.getElementById("coverageArea");
  const sets = stackSetsForCurrentAxes();
  const positions = positionsForTableSize(state.tableSize);
  if (!sets.length) {
    el.innerHTML = `<div class="empty-state">Нет стек-сетов для текущих осей</div>`;
    return;
  }
  let html = `<table><thead><tr><th>Avg</th>${positions.map((p) => `<th>${p}</th>`).join("")}</tr></thead><tbody>`;
  for (const s of sets) {
    html += `<tr><td class="first-generation-avg-col">${s.avg}</td>`;
    for (const pos of positions) {
      const key = buildKey(state.ttype, effectiveField(), effectivePhase(), state.tableSize, s.id, pos, openLineId());
      const filled = !!state.charts[key];
      const isCurrent = s.id === state.stackSetId && pos === state.hero;
      html += `<td><div class="coverage-cell${filled ? " filled" : ""}${isCurrent ? " current" : ""}" data-stack="${s.id}" data-pos="${pos}"></div></td>`;
    }
    html += `</tr>`;
  }
  html += `</tbody></table>`;
  el.innerHTML = html;
  el.querySelectorAll(".coverage-cell").forEach((cell) => {
    cell.addEventListener("click", () => {
      state.stackSetId = cell.dataset.stack;
      setHeroAndLine(cell.dataset.pos, openLineId());
      state.view = "chart";
      renderAll();
    });
  });
}

// ---------- zoom / pan ----------

function fitToWidth() {
  const viewport = document.getElementById("viewport");
  const img = document.getElementById("chartImage");
  if (!img.naturalWidth) return;
  zoom.scale = viewport.clientWidth / img.naturalWidth;
  zoom.tx = 0;
  zoom.ty = 0;
  applyZoom();
  saveZoomToStorage();
}

function applyZoom() {
  const img = document.getElementById("chartImage");
  img.style.transform = `translate(${zoom.tx}px, ${zoom.ty}px) scale(${zoom.scale})`;
}

function saveZoomToStorage() {
  localStorage.setItem("mtt_chart_zoom", JSON.stringify(zoom));
}

function loadZoomFromStorage() {
  try {
    const raw = localStorage.getItem("mtt_chart_zoom");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed.scale === "number" && typeof parsed.tx === "number" && typeof parsed.ty === "number") {
      return parsed;
    }
  } catch (e) {
    /* ignore */
  }
  return null;
}

function setupViewportInteractions() {
  const viewport = document.getElementById("viewport");

  viewport.addEventListener(
    "wheel",
    (e) => {
      const img = document.getElementById("chartImage");
      if (img.style.display === "none") return;
      e.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const imgX = (mx - zoom.tx) / zoom.scale;
      const imgY = (my - zoom.ty) / zoom.scale;
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      zoom.scale = Math.min(8, Math.max(0.05, zoom.scale * factor));
      zoom.tx = mx - imgX * zoom.scale;
      zoom.ty = my - imgY * zoom.scale;
      applyZoom();
      saveZoomToStorage();
    },
    { passive: false }
  );

  viewport.addEventListener("mousedown", (e) => {
    const img = document.getElementById("chartImage");
    if (img.style.display === "none") return;
    panDrag = { startX: e.clientX, startY: e.clientY, tx: zoom.tx, ty: zoom.ty };
    viewport.classList.add("dragging");
  });
  window.addEventListener("mousemove", (e) => {
    if (!panDrag) return;
    zoom.tx = panDrag.tx + (e.clientX - panDrag.startX);
    zoom.ty = panDrag.ty + (e.clientY - panDrag.startY);
    applyZoom();
  });
  window.addEventListener("mouseup", () => {
    if (panDrag) saveZoomToStorage();
    panDrag = null;
    viewport.classList.remove("dragging");
  });

  viewport.addEventListener("dragover", (e) => {
    e.preventDefault();
    viewport.classList.add("drag-over");
  });
  viewport.addEventListener("dragleave", () => {
    viewport.classList.remove("drag-over");
  });
  viewport.addEventListener("drop", async (e) => {
    e.preventDefault();
    viewport.classList.remove("drag-over");
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file && file.type.startsWith("image/")) {
      await insertChartFromBlob(file);
    }
  });
}

// ---------- clipboard paste ----------

async function toPngBlob(blob) {
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  return await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

async function insertChartFromBlob(blob) {
  const key = currentKey();
  if (!key) {
    alert("Сначала выбери тип турнира, фазу, стек-сет и позицию.");
    return;
  }
  if (state.charts[key] && !confirm("Для этой ситуации уже есть чарт. Заменить?")) {
    return;
  }
  try {
    const pngBlob = await toPngBlob(blob);
    const entry = await api.putChart(key, pngBlob);
    state.charts[key] = entry;
    renderAll();
    renderPositionCards();
  } catch (err) {
    alert(err.message);
  }
}

function setupPasteHandler() {
  window.addEventListener("paste", async (e) => {
    if (state.modalOpen) return;
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        const blob = item.getAsFile();
        await insertChartFromBlob(blob);
        return;
      }
    }
  });
}

function setupDeleteKeyHandler() {
  window.addEventListener("keydown", (e) => {
    const tag = document.activeElement.tagName;
    const typing = tag === "INPUT" || tag === "TEXTAREA";
    if (typing) return;

    if (e.key === "0" && !state.modalOpen) {
      fitToWidth();
      return;
    }
    if (e.key === "Delete" && !state.modalOpen) {
      const key = currentKey();
      if (key && state.charts[key]) {
        if (confirm("Удалить чарт для текущей ситуации?")) {
          api.deleteChart(key).then(() => {
            delete state.charts[key];
            renderAll();
            renderPositionCards();
          });
        }
      }
      return;
    }
    if (e.key === "Escape" && state.modalOpen) {
      closeModal();
    }
  });
}

// ---------- modal ----------

function openModal() {
  state.modalOpen = true;
  state.editingStackId = null;
  document.getElementById("modalOverlay").style.display = "flex";
  renderModalFilters();
  renderStackTable();
}

function closeModal() {
  state.modalOpen = false;
  document.getElementById("modalOverlay").style.display = "none";
  renderAll();
}

function renderModalFilters() {
  const el = document.getElementById("modalFilters");
  const cfg = state.config;
  el.innerHTML = `
    <div class="filter-group">
      <label class="group-title">Тип турнира</label>
      <div class="chip-row" id="filterTtype">
        ${cfg.tournament_types
          .map(
            (t) =>
              `<button class="chip${t.id === state.ttype ? " active" : ""}" data-id="${t.id}">${escapeHtml(t.label)}</button>`
          )
          .join("")}
      </div>
    </div>
    <div class="filter-group"${isAof() ? ' style="display:none"' : ""}>
      <label class="group-title">Турнирные игроки</label>
      <div class="chip-row" id="filterField">
        ${cfg.field_sizes
          .map(
            (f) =>
              `<button class="chip${f === state.field ? " active" : ""}" data-id="${f}">${f} игроков</button>`
          )
          .join("")}
      </div>
    </div>
    <div class="filter-group"${isAof() ? ' style="display:none"' : ""}>
      <label class="group-title">Фаза турнира</label>
      <div class="chip-row" id="filterPhase">
        ${cfg.phases
          .map(
            (p) =>
              `<button class="chip${p.id === state.phase ? " active" : ""}" data-id="${p.id}">${escapeHtml(p.label)}</button>`
          )
          .join("")}
      </div>
    </div>
    <div class="filter-group">
      <label class="group-title">Игроки за столом</label>
      <div class="chip-row" id="filterTableSize">
        ${tableSizesForPhase(state.phase)
          .map(
            (n) =>
              `<button class="chip${n === state.tableSize ? " active" : ""}" data-id="${n}">${n}</button>`
          )
          .join("")}
      </div>
    </div>
  `;

  el.querySelector("#filterTtype").addEventListener("click", (e) => {
    const btn = e.target.closest(".chip");
    if (!btn) return;
    state.ttype = btn.dataset.id;
    onAxisChangedInModal();
  });
  el.querySelector("#filterField").addEventListener("click", (e) => {
    const btn = e.target.closest(".chip");
    if (!btn) return;
    state.field = Number(btn.dataset.id);
    onAxisChangedInModal();
  });
  el.querySelector("#filterPhase").addEventListener("click", (e) => {
    const btn = e.target.closest(".chip");
    if (!btn) return;
    state.phase = btn.dataset.id;
    onAxisChangedInModal();
  });
  el.querySelector("#filterTableSize").addEventListener("click", (e) => {
    const btn = e.target.closest(".chip");
    if (!btn) return;
    state.tableSize = Number(btn.dataset.id);
    onAxisChangedInModal();
  });
}

function onAxisChangedInModal() {
  reconcileAfterAxisChange();
  state.editingStackId = null;
  renderModalFilters();
  renderStackTable();
}

function loadSortFromStorage() {
  try {
    const raw = localStorage.getItem("mtt_chart_sort");
    if (raw) state.sort = JSON.parse(raw);
  } catch (e) {
    /* ignore */
  }
}

function saveSortToStorage() {
  localStorage.setItem("mtt_chart_sort", JSON.stringify(state.sort));
}

function sortColumns() {
  const positions = positionsForTableSize(state.tableSize);
  return ["avg", ...positions];
}

function valueForCol(stackSet, col) {
  return col === "avg" ? stackSet.avg : stackSet.stacks[col];
}

function getFilteredSortedStackSets() {
  let sets = stackSetsForCurrentAxes();

  if (state.sort.col && state.sort.dir !== 0) {
    sets = sets.slice().sort((a, b) => {
      const va = valueForCol(a, state.sort.col) ?? 0;
      const vb = valueForCol(b, state.sort.col) ?? 0;
      return state.sort.dir === 1 ? va - vb : vb - va;
    });
  }

  return sets;
}

function onHeaderClick(col) {
  if (state.sort.col !== col) {
    state.sort = { col, dir: 1 };
  } else if (state.sort.dir === 1) {
    state.sort.dir = -1;
  } else {
    state.sort = { col: null, dir: 0 };
  }
  saveSortToStorage();
  renderStackTable();
}

function renderStackTable() {
  const positions = positionsForTableSize(state.tableSize);
  const cols = sortColumns();
  const sets = getFilteredSortedStackSets();

  document.getElementById("stackCount").textContent = `${sets.length} ситуаций`;

  const colLabel = (c) => (c === "avg" ? "Avg" : c);

  let headHtml = "<tr><th>★</th>";
  for (const c of cols) {
    const active = state.sort.col === c;
    const arrow = active ? (state.sort.dir === 1 ? " ↑" : " ↓") : "";
    headHtml += `<th class="${active ? "sort-col" : ""}" data-col="${c}">${colLabel(c)}${arrow}</th>`;
  }
  headHtml += "<th>Действия</th></tr>";

  let bodyHtml = "";
  if (!sets.length) {
    bodyHtml = `<tr><td colspan="${cols.length + 2}" class="empty-state">Нет подходящих стек-сетов</td></tr>`;
  }
  for (const s of sets) {
    const selected = s.id === state.stackSetId;
    bodyHtml += `<tr class="${selected ? "selected" : ""}" data-id="${s.id}">`;
    bodyHtml += `<td class="star ${s.starred ? "on" : ""}" data-action="star">${s.starred ? "★" : "☆"}</td>`;
    for (const c of cols) {
      bodyHtml += `<td class="${state.sort.col === c ? "sort-col" : ""}">${valueForCol(s, c) ?? "—"}</td>`;
    }
    bodyHtml += `<td class="row-actions">
        <button data-action="edit" title="Редактировать">✎</button>
        <button data-action="delete" title="Удалить">🗑</button>
      </td>`;
    bodyHtml += `</tr>`;
  }

  const container = document.getElementById("tableScroll");
  container.innerHTML = `
    ${renderAddForm()}
    <table class="stack-table">
      <thead>${headHtml}</thead>
      <tbody>${bodyHtml}</tbody>
    </table>
  `;

  container.querySelectorAll("thead th[data-col]").forEach((th) => {
    th.addEventListener("click", () => onHeaderClick(th.dataset.col));
  });
  container.querySelectorAll("tbody tr[data-id]").forEach((tr) => {
    tr.addEventListener("click", (e) => {
      const actionEl = e.target.closest("[data-action]");
      const id = tr.dataset.id;
      if (actionEl) {
        const action = actionEl.dataset.action;
        if (action === "star") toggleStar(id);
        else if (action === "edit") startEditStackSet(id);
        else if (action === "delete") deleteStackSet(id);
        return;
      }
      state.stackSetId = id;
      closeModal();
    });
  });

  wireAddForm();
}

function renderAddForm() {
  const positions = positionsForTableSize(state.tableSize);
  const editing = state.editingStackId
    ? state.config.stack_sets.find((s) => s.id === state.editingStackId)
    : null;

  const avgVal = editing ? editing.avg : "";
  const fields = positions
    .map((pos) => {
      const stackVal = editing ? editing.stacks[pos] ?? "" : "";
      const bountyVal = editing ? editing.bounties?.[pos] ?? "" : "";
      return `
        <div class="field">
          <label>${pos}</label>
          <input type="number" data-stack-pos="${pos}" placeholder="bb" value="${stackVal}">
          <input type="number" data-bounty-pos="${pos}" placeholder="$" value="${bountyVal}">
        </div>
      `;
    })
    .join("");

  return `
    <div class="add-form" id="addForm">
      <div class="field avg">
        <label>Avg</label>
        <input type="number" id="avgInput" placeholder="avg bb" value="${avgVal}">
      </div>
      ${fields}
      <button class="btn primary" id="saveStackBtn">${editing ? "Сохранить" : "Добавить"}</button>
      ${editing ? `<button class="btn" id="cancelEditBtn">Отмена</button>` : ""}
    </div>
  `;
}

function wireAddForm() {
  document.getElementById("saveStackBtn").addEventListener("click", saveStackSetFromForm);
  const cancelBtn = document.getElementById("cancelEditBtn");
  if (cancelBtn) {
    cancelBtn.addEventListener("click", () => {
      state.editingStackId = null;
      renderStackTable();
    });
  }
  document.getElementById("addStackBtn").onclick = () => {
    state.editingStackId = null;
    renderStackTable();
    document.getElementById("avgInput").focus();
  };
}

async function saveStackSetFromForm() {
  const positions = positionsForTableSize(state.tableSize);
  let avg = Number(document.getElementById("avgInput").value);
  const stacks = {};
  for (const pos of positions) {
    const input = document.querySelector(`input[data-stack-pos="${pos}"]`);
    const v = Number(input.value);
    if (!input.value || Number.isNaN(v)) {
      alert(`Укажи стек для ${pos}`);
      return;
    }
    stacks[pos] = v;
  }
  // Avg left empty: the mean of the stacks.
  if (!avg) {
    const vals = Object.values(stacks);
    avg = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
  }
  const bounties = {};
  for (const pos of positions) {
    const input = document.querySelector(`input[data-bounty-pos="${pos}"]`);
    if (input.value) bounties[pos] = Number(input.value);
  }

  const cfg = state.config;
  if (state.editingStackId) {
    const entry = cfg.stack_sets.find((s) => s.id === state.editingStackId);
    entry.avg = avg;
    entry.stacks = stacks;
    entry.bounties = bounties;
  } else {
    cfg.stack_sets.push({
      id: genId("s"),
      ttype: state.ttype,
      field: isAof() ? "any" : state.field,
      phase: isAof() ? "any" : state.phase,
      table_size: state.tableSize,
      avg,
      stacks,
      bounties,
      starred: false,
    });
  }

  try {
    state.config = await api.putConfig(cfg);
  } catch (err) {
    alert(err.message);
    return;
  }

  if (!state.editingStackId) {
    const created = state.config.stack_sets[state.config.stack_sets.length - 1];
    state.stackSetId = created.id;
  }
  state.editingStackId = null;
  renderStackTable();
}

function startEditStackSet(id) {
  state.editingStackId = id;
  renderStackTable();
}

async function toggleStar(id) {
  const entry = state.config.stack_sets.find((s) => s.id === id);
  entry.starred = !entry.starred;
  state.config = await api.putConfig(state.config);
  renderStackTable();
}

async function deleteStackSet(id) {
  // Keys embed the stack-set id between double underscores (see buildKey), so matching
  // on "__{id}__" picks every chart belonging to this set without touching other sets
  // that happen to share a prefix.
  const marker = `__${id.toLowerCase()}__`;
  const chartKeys = Object.keys(state.charts).filter((k) => k.includes(marker));
  const prompt = chartKeys.length
    ? `Удалить этот стек-сет и ${chartKeys.length} связанных чартов с диска?`
    : "Удалить этот стек-сет?";
  if (!confirm(prompt)) return;
  for (const key of chartKeys) {
    try {
      await api.deleteChart(key);
      delete state.charts[key];
    } catch (e) {
      console.error("Не удалось удалить чарт", key, e);
    }
  }
  const cfg = state.config;
  cfg.stack_sets = cfg.stack_sets.filter((s) => s.id !== id);
  state.config = await api.putConfig(cfg);
  if (state.stackSetId === id) {
    reconcileAfterAxisChange();
  }
  renderStackTable();
  renderAll();
}

// ---------- utils ----------

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[c]);
}

// ---------- boot ----------

async function boot() {
  await connectDataDir();
  loadSortFromStorage();
  const [config, charts] = await Promise.all([api.getConfig(), api.getCharts()]);
  state.config = config;
  // Configs made before AoF existed: add the type once.
  if (!config.tournament_types.some((t) => t.id === AOF_TTYPE_ID)) {
    config.tournament_types.push({ id: AOF_TTYPE_ID, label: "AoF" });
    state.config = await api.putConfig(config);
  }
  state.charts = charts;
  resolveStateFromHash(parseHash());

  document.getElementById("modalClose").addEventListener("click", closeModal);
  document.getElementById("modalOverlay").addEventListener("click", (e) => {
    if (e.target.id === "modalOverlay") closeModal();
  });
  document.querySelectorAll("#viewTabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.view = btn.dataset.view;
      renderAll();
    });
  });

  setupViewportInteractions();
  setupPasteHandler();
  setupDeleteKeyHandler();

  window.addEventListener("hashchange", () => {
    resolveStateFromHash(parseHash());
    renderAll();
  });

  renderAll();
}

boot();
