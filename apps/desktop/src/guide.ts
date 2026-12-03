// The Get started guide at run time: ticks steps off as the person does them,
// and draws the checklist card on the Hosts screen (see guide-model.ts).

import { el } from "./dom";
import { enabled, type FlagId } from "./features";
import { guideHost, guideState, guideSteps, progressWords, withDone, type GuideStepId } from "./guide-model";
import { icon } from "./icons";
import { settings, updateSettings } from "./settings";

let recentHost: string | null = null;

/** Notes that a step was done. Cheap to call often: it saves only the first time. */
export function markGuideStep(id: GuideStepId, host?: string) {
  if (host) recentHost = host;
  const g = settings().guide;
  if (g.done.includes(id)) return;
  updateSettings({ guide: { ...g, done: withDone(g.done, id) } });
}

/** Shows the guide again after it was hidden. */
export function showGuide() {
  updateSettings({ guide: { ...settings().guide, hidden: false } });
}

export function guideVisible() {
  return enabled("gettingStarted") && !settings().guide.hidden;
}

/**
 * The checklist card, or null when the guide is off or hidden.
 * `run` is called with the step and the host its button names.
 */
export function guideCard(hostNames: readonly string[], run: (id: GuideStepId, host: string | null) => void): HTMLElement | null {
  if (!guideVisible()) return null;
  const host = guideHost(hostNames, recentHost);
  const state = guideState(
    guideSteps((flag) => enabled(flag as FlagId)),
    settings().guide.done,
    host,
  );
  const hide = el("button", { type: "button", className: "guide-hide" }, state.complete ? "Close" : "Hide");
  hide.title = "Hide the guide (bring it back with “Show the get started guide” in the command palette)";
  hide.onclick = () => updateSettings({ guide: { ...settings().guide, hidden: true } });

  const bar = el("div", { className: "guide-bar" }, el("span", { className: "guide-bar-fill" }));
  (bar.firstElementChild as HTMLElement).style.width = `${state.total ? Math.round((state.doneCount / state.total) * 100) : 0}%`;
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", String(state.total));
  bar.setAttribute("aria-valuenow", String(state.doneCount));

  const rows = state.items.map((item) => {
    const button = el("button", { type: "button", className: item.step.id === state.next ? "primary" : "" }, item.action);
    button.disabled = !item.ready;
    if (!item.ready) button.title = "Save a host first";
    button.onclick = () => run(item.step.id, host);
    const check = el("span", { className: "guide-check" }, item.done ? icon("check", 14) : "");
    check.setAttribute("aria-hidden", "true");
    return el(
      "li",
      { className: "guide-step" + (item.done ? " done" : "") + (item.step.id === state.next ? " next" : "") + (item.ready ? "" : " waiting") },
      check,
      el(
        "span",
        { className: "guide-text" },
        el("strong", {}, item.step.title, item.done ? el("span", { className: "visually-hidden" }, " (done)") : ""),
        el("small", { className: "muted" }, item.step.detail),
      ),
      item.done ? el("span", { className: "guide-again" }, button) : button,
    );
  });

  const card = el(
    "section",
    { className: "guide-card" + (state.complete ? " complete" : "") },
    el(
      "header",
      { className: "guide-head" },
      el(
        "div",
        {},
        el("h2", {}, state.complete ? "You're all set" : "Get started with Setu"),
        el(
          "p",
          { className: "muted" },
          state.complete
            ? "You've tried the main tools. The user guide on the website has the rest, and the command palette finds every command."
            : "A few steps to find your way around. Each one ticks itself off when you've done it.",
        ),
      ),
      el("span", { className: "guide-progress" }, progressWords(state)),
      hide,
    ),
    bar,
    el("ol", { className: "guide-steps" }, ...rows),
  );
  card.setAttribute("aria-label", "Get started");
  return card;
}
