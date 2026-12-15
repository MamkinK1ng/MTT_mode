// Runs before the wizard's own code: forces the "strategy + EV" matrix view, which this
// account forgets on every reload. The wizard keeps it in localStorage "switchers".
try {
  const s = JSON.parse(localStorage.getItem("switchers") || "{}");
  if (s.sw_tabs_strategy !== "strategy_ev") {
    s.sw_tabs_strategy = "strategy_ev";
    localStorage.setItem("switchers", JSON.stringify(s));
  }
} catch (e) {
  console.warn("GTOW capture: could not set strategy_ev", e);
}
