import { describeBonuses, formatMetric, progressFor } from "./goals.js";
import { createSheet } from "./sheet.js";
import { button, element, errorMessage } from "./ui.js";
import {
  cmToFtIn, cupsLabel, formatCups, ftInToCm, kgToLb, lbToKg, parseCups, recommendedCups, toLiters, waterToday,
} from "./water.js";

const SVG = "http://www.w3.org/2000/svg";
const QUICK_ADD = [0.25, 0.5, 1, 2, 4];

function svg(tag, attributes = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  return node;
}

export function ring(fraction, { size = 44, stroke = 5, color = "var(--accent)", track = "var(--surface-2)" } = {}) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(1, fraction || 0));
  const node = svg("svg", { viewBox: `0 0 ${size} ${size}`, width: size, height: size, class: "ring", "aria-hidden": "true" });
  node.append(
    svg("circle", { cx: size / 2, cy: size / 2, r: radius, fill: "none", stroke: track, "stroke-width": stroke }),
    svg("circle", { cx: size / 2, cy: size / 2, r: radius, fill: "none", stroke: color, "stroke-width": stroke,
      "stroke-linecap": "round", "stroke-dasharray": `${clamped * circumference} ${circumference}`,
      transform: `rotate(-90 ${size / 2} ${size / 2})`, class: "ring-value" }));
  return node;
}

export function isWaterTask(store, task) {
  return Boolean(task) && store.data.water.settings.some((row) => row.user_id === store.user.id && row.task_id === task.id);
}

export function lockedWaterGoal(store) {
  const row = store.data.goals?.targets.find((goal) => goal.user_id === store.user.id && goal.metric === "water");
  return row ? Number(row.daily_target) : null;
}

export function waterStatus(store) {
  return waterToday(store.data.water, store.user.id, store.data.state.local_date, lockedWaterGoal(store));
}

async function logWater(store, cups, mode) {
  const before = waterStatus(store);
  const result = await store.mutate("log_water", {
    p_local_date: store.data.state.local_date, p_cups: cups, p_mode: mode,
  });
  if (!result) return null;
  const bonuses = describeBonuses(result.bonuses);
  const daily = (result.bonuses || []).find((bonus) => bonus.period === "day");
  if (result.completed && !(before && before.cups >= before.goal)) {
    store.notify(`💧 Goal reached: ${cupsLabel(result.cups)}!${daily?.xp > 0 ? ` +${daily.xp} XP.` : ""}${result.task_active ? " Water task checked off." : ""}${bonuses ? ` ${bonuses}` : ""}`);
  } else {
    store.notify(`💧 ${cupsLabel(result.cups)} of ${formatCups(result.goal_cups)} today.${bonuses ? ` ${bonuses}` : ""}`);
  }
  return result;
}

// Compact progress button that replaces the checkbox on the water task.
export function waterToggle(store, task) {
  const status = waterStatus(store) || { cups: 0, goal: 8 };
  const done = status.cups >= status.goal;
  const node = element("button", { type: "button", className: `water-toggle${done ? " done" : ""}`,
    "aria-label": `Log water for ${task.title}: ${formatCups(status.cups)} of ${formatCups(status.goal)} cups`,
    onClick: () => openWaterSheet(store) },
  ring(status.cups / status.goal, { size: 30, stroke: 4, color: done ? "var(--good)" : "#38b6ff" }),
  element("span", { "aria-hidden": "true" }, done ? "✓" : "💧"));
  return node;
}

export function waterLabel(store) {
  const status = waterStatus(store);
  return status ? `${formatCups(status.cups)} of ${cupsLabel(status.goal)}` : "Set up water in Settings";
}

export function openWaterSheet(store) {
  const sheet = createSheet("💧 Water", { onClose: () => unsubscribe() });
  const body = element("div", { className: "water-sheet" });
  const custom = element("input", { type: "text", inputmode: "decimal", placeholder: "e.g. 1/2, 1.5, 3",
    "aria-label": "Custom amount in cups", autocomplete: "off" });
  let busy = false;

  async function act(cups, mode) {
    if (busy) return;
    busy = true;
    body.classList.add("busy");
    try { await logWater(store, cups, mode); }
    finally { busy = false; body.classList.remove("busy"); }
  }

  function customAmount() {
    const cups = parseCups(custom.value);
    if (cups === null || cups > 60) { store.notify("Enter an amount like 1/2, 1.5, or 3 cups.", true); return null; }
    return cups;
  }

  function render() {
    const status = waterStatus(store);
    if (!status) {
      body.replaceChildren(element("div", { className: "empty-state" },
        element("span", { className: "big-emoji" }, "💧"),
        element("p", {}, "Set a water goal in Settings (or add your weight and height for a recommendation)."),
        button("Open Settings", () => {
          sheet.close();
          store.openSettings?.("water-settings");
        }, "button")));
      return;
    }
    const { cups, goal } = status;
    const fraction = cups / goal;
    const done = cups >= goal;
    const glasses = Math.min(20, Math.ceil(goal));
    const history = store.data.water.logs.filter((row) => row.user_id === store.user.id)
      .sort((a, b) => b.local_date.localeCompare(a.local_date)).slice(0, 7);
    const streak = history.filter((row) => row.local_date < store.data.state.local_date);
    let hit = 0;
    for (const row of streak) { if (Number(row.cups) >= Number(row.goal_cups)) hit += 1; else break; }
    body.replaceChildren(...[
      element("div", { className: `water-hero${done ? " done" : ""}` },
        element("div", { className: "water-ring" }, ring(fraction, { size: 150, stroke: 12, color: done ? "var(--good)" : "#38b6ff" }),
          element("div", { className: "water-ring-label" },
            element("strong", {}, formatCups(cups)),
            element("span", { className: "muted small" }, `of ${cupsLabel(goal)}`))),
        element("p", { className: "muted small" }, done
          ? "🎉 Goal reached! Your water task is checked off."
          : `${cupsLabel(Math.max(0, Math.round((goal - cups) * 100) / 100))} to go · ${toLiters(cups)} L so far`),
        element("div", { className: "glasses", "aria-hidden": "true" }, ...Array.from({ length: glasses }, (_, index) => {
          const fill = Math.max(0, Math.min(1, cups - index));
          const glass = element("span", { className: "glass" }, element("span", { className: "glass-fill" }));
          glass.style.setProperty("--fill", String(fill));
          return glass;
        }))),
      element("div", { className: "quick-add" }, ...QUICK_ADD.map((amount) =>
        button(`+${formatCups(amount)}`, () => act(amount, "add"), "water-add"))),
      element("div", { className: "water-custom" }, custom,
        button("Add", () => { const amount = customAmount(); if (amount !== null) { custom.value = ""; act(amount, "add"); } }, "button"),
        button("Set total", () => { const amount = customAmount(); if (amount !== null) { custom.value = ""; act(amount, "set"); } }, "button secondary")),
      element("div", { className: "controls stretch" },
        button("−½", () => act(-0.5, "add"), "button secondary small-button"),
        button("−1", () => act(-1, "add"), "button secondary small-button"),
        button("Reset today", () => act(0, "set"), "button secondary small-button")),
      periodSummary(),
      history.length > 1 ? element("div", { className: "water-week" },
        element("p", { className: "group-title" }, hit ? `Last 7 days · ${hit}-day goal streak` : "Last 7 days"),
        element("div", { className: "water-bars" }, ...[...history].reverse().map((row) => {
          const share = Math.min(1, Number(row.cups) / Number(row.goal_cups));
          const bar = element("div", { className: `water-bar${share >= 1 ? " met" : ""}`,
            title: `${row.local_date}: ${formatCups(row.cups)} cups` },
          element("span", { style: `height:${Math.max(4, share * 100)}%` }));
          return element("div", { className: "water-day" }, bar,
            element("span", { className: "tiny muted" }, new Date(`${row.local_date}T12:00:00`).toLocaleDateString(undefined, { weekday: "narrow" })));
        }))) : null,
      element("p", { className: "muted tiny" }, "1 cup = 8 fl oz ≈ 237 mL. Water from food and other drinks counts too — this is a general guide, not medical advice."),
    ].filter(Boolean));
  }

  function periodSummary() {
    const rows = ["week", "month"].map((period) => progressFor(store.data, store.user.id, "water", period, store.data.state.local_date))
      .filter(Boolean);
    if (!rows.length) return null;
    return element("div", { className: "period-summary" }, ...rows.map((progress) =>
      element("div", { className: `period-chip${progress.met ? " met" : ""}` },
        element("span", { className: "muted tiny" }, progress.period === "week" ? "This week" : "This month"),
        element("strong", {}, `${formatCups(progress.total)} / ${formatMetric("water", progress.target)}`),
        element("span", { className: "tiny muted" }, progress.bonus ? "🏆 bonus earned"
          : progress.met ? `✓ hit · bonus starts next ${progress.period}` : `${formatCups(progress.remaining)} to go`))));
  }

  const unsubscribe = store.subscribe(render);
  sheet.body.append(body);
  sheet.open();
}

export function waterSettingsCard(store) {
  const { supabase, notify } = store;
  let units = "imperial";
  let loaded = null;
  const status = element("p", { className: "muted small", role: "status" }, "Loading…");
  const unitSwitch = element("div", { className: "segmented" });
  const weight = element("input", { type: "number", inputmode: "decimal", min: 1, step: 0.1, required: "" });
  const feet = element("input", { type: "number", inputmode: "numeric", min: 3, max: 8, step: 1, "aria-label": "Feet" });
  const inches = element("input", { type: "number", inputmode: "numeric", min: 0, max: 11, step: 1, "aria-label": "Inches" });
  const cm = element("input", { type: "number", inputmode: "decimal", min: 100, max: 250, step: 0.5, "aria-label": "Centimeters" });
  const weightLabel = element("span");
  const heightImperial = element("div", { className: "inline-pair" }, feet, element("span", {}, "ft"), inches, element("span", {}, "in"));
  const heightMetric = element("div", { className: "inline-pair" }, cm, element("span", {}, "cm"));
  const useCustom = element("input", { type: "checkbox" });
  const customGoal = element("input", { type: "number", inputmode: "decimal", min: 1, max: 30, step: 0.5, "aria-label": "Custom goal in cups" });
  const customRow = element("label", {}, "Daily goal (cups)", customGoal);
  const recommendation = element("div", { className: "water-recommend" });
  const lockNote = element("p", { className: "muted small", hidden: "" });
  const customToggle = element("label", { className: "checkbox-label" }, useCustom, "Use my own daily goal instead");
  const save = element("button", { type: "submit", className: "button" }, "Save water goal");

  // Once a water goal exists it is locked; weight and height only update the recommendation.
  function drawLock() {
    const locked = lockedWaterGoal(store);
    lockNote.hidden = locked == null;
    customToggle.hidden = locked != null;
    if (locked != null) {
      customRow.hidden = true;
      lockNote.textContent = `🔒 Your goal is locked at ${cupsLabel(locked)}. Change it in Goals above (admin password).`;
      save.textContent = "Save weight & height";
      status.textContent = `Your goal is ${cupsLabel(locked)} a day.`;
    } else {
      save.textContent = "Save water goal";
    }
  }

  function measurements() {
    const rawWeight = Number(weight.value);
    const kg = units === "imperial" ? lbToKg(rawWeight) : rawWeight;
    const heightCm = units === "imperial" ? ftInToCm(feet.value, inches.value) : Number(cm.value);
    return { kg, heightCm };
  }

  function drawUnits() {
    unitSwitch.replaceChildren(...[["imperial", "lb · ft"], ["metric", "kg · cm"]].map(([value, label]) => {
      const choice = button(label, () => switchUnits(value), "segment");
      choice.setAttribute("aria-pressed", String(units === value));
      return choice;
    }));
    weightLabel.textContent = units === "imperial" ? "Weight (lb)" : "Weight (kg)";
    heightImperial.hidden = units !== "imperial";
    heightMetric.hidden = units === "imperial";
  }

  function switchUnits(next) {
    if (next === units) return;
    const { kg, heightCm } = measurements();
    units = next;
    if (kg > 0) weight.value = String(units === "imperial" ? kgToLb(kg) : kg);
    if (heightCm > 0) fillHeight(heightCm);
    drawUnits();
    drawRecommendation();
  }

  function fillHeight(heightCm) {
    const { feet: ft, inches: inch } = cmToFtIn(heightCm);
    feet.value = String(ft);
    inches.value = String(inch);
    cm.value = String(Math.round(heightCm * 2) / 2);
  }

  function drawRecommendation() {
    const { kg, heightCm } = measurements();
    const cups = kg >= 25 && kg <= 350 && heightCm >= 100 && heightCm <= 250 ? recommendedCups(kg, heightCm) : null;
    customRow.hidden = !useCustom.checked || lockedWaterGoal(store) != null;
    recommendation.replaceChildren(cups
      ? element("span", {}, "Recommended: ", element("strong", {}, cupsLabel(cups)), ` a day (≈ ${toLiters(cups)} L)`)
      : element("span", { className: "muted" }, "Enter your weight and height to see a recommendation."));
    if (cups && !customGoal.value) customGoal.placeholder = String(cups);
  }

  const form = element("form", { className: "stack" },
    unitSwitch,
    element("label", {}, weightLabel, weight),
    element("label", {}, "Height", heightImperial, heightMetric),
    recommendation, lockNote, customToggle, customRow, save);
  for (const input of [weight, feet, inches, cm, customGoal]) input.addEventListener("input", drawRecommendation);
  useCustom.addEventListener("change", drawRecommendation);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const { kg, heightCm } = measurements();
    if (!(kg >= 25 && kg <= 350)) { notify("Enter a weight between 55 and 770 lb (25–350 kg).", true); return; }
    if (!(heightCm >= 100 && heightCm <= 250)) { notify("Enter a height between 3'4\" and 8'2\" (100–250 cm).", true); return; }
    const override = useCustom.checked ? parseCups(customGoal.value) : null;
    if (useCustom.checked && lockedWaterGoal(store) == null && !(override >= 1 && override <= 30)) { notify("Choose a custom goal between 1 and 30 cups.", true); return; }
    save.disabled = true;
    try {
      const { data, error } = await supabase.rpc("save_water_settings", {
        p_weight_kg: kg, p_height_cm: heightCm, p_units: units, p_goal_override: override,
      });
      if (error) throw error;
      const created = !loaded;
      loaded = data;
      status.textContent = `Your goal is ${cupsLabel(Number(data.goal_cups))} a day.`;
      notify(created ? "💧 Water goal saved. “Drink water” was added to your daily tasks." : "Water settings updated.");
      try { await store.refresh(); } catch (refreshError) { notify(`Saved, but refresh failed: ${errorMessage(refreshError)}`, true); }
      drawLock();
    } catch (error) { notify(errorMessage(error), true); }
    finally { save.disabled = false; }
  });

  drawUnits();
  drawRecommendation();
  const card = element("div", { className: "card", id: "water-settings" },
    element("h3", {}, "💧 Water"),
    status,
    element("details", { className: "more" }, element("summary", {}, "Weight, height & goal"),
      element("p", { className: "muted tiny" }, "Only you can see your weight and height. Your partner sees your daily goal and progress."),
      form));

  function load() {
    supabase.rpc("my_water_settings").then(({ data, error }) => {
      if (error) {
        status.textContent = /my_water_settings|schema cache|PGRST202/i.test(errorMessage(error) + (error.code || ""))
          ? "Water tracking needs the water database update (see the README)."
          : "Could not load your water settings.";
        save.disabled = true;
        return;
      }
      loaded = data;
      if (!data) {
        status.textContent = "Set your weight and height to get a daily water goal and a “Drink water” task.";
        card.querySelector("details").open = true;
        return;
      }
      units = data.units;
      weight.value = String(units === "imperial" ? kgToLb(Number(data.weight_kg)) : Number(data.weight_kg));
      fillHeight(Number(data.height_cm));
      useCustom.checked = data.goal_override != null;
      customGoal.value = data.goal_override != null ? String(Number(data.goal_override)) : "";
      status.textContent = `Your goal is ${cupsLabel(Number(data.goal_cups))} a day.`;
      drawUnits();
      drawRecommendation();
      drawLock();
    });
  }
  load();
  const unsubscribe = store.subscribe(drawLock);
  card.dispose = unsubscribe;
  return card;
}
