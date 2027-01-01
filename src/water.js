export const CUP_ML = 236.588;
const LB_PER_KG = 2.20462;
const CM_PER_IN = 2.54;

// Matches lifelock_private.water_goal: average of 35 mL/kg and 1,500 mL per m² of body surface area.
export function recommendedCups(weightKg, heightCm) {
  if (!(weightKg > 0) || !(heightCm > 0)) return null;
  const bodySurface = Math.sqrt((heightCm * weightKg) / 3600);
  const ml = (35 * weightKg + 1500 * bodySurface) / 2;
  return Math.min(20, Math.max(4, Math.round((ml / CUP_ML) * 2) / 2));
}

export const kgToLb = (kg) => Math.round(kg * LB_PER_KG * 10) / 10;
export const lbToKg = (lb) => Math.round((lb / LB_PER_KG) * 10) / 10;
export const ftInToCm = (feet, inches) => Math.round(((Number(feet) || 0) * 12 + (Number(inches) || 0)) * CM_PER_IN * 10) / 10;
export function cmToFtIn(cm) {
  const total = Math.round(cm / CM_PER_IN);
  return { feet: Math.floor(total / 12), inches: total % 12 };
}

const FRACTIONS = { 0.25: "¼", 0.5: "½", 0.75: "¾" };

export function formatCups(value) {
  const cups = Math.round(Number(value || 0) * 100) / 100;
  const whole = Math.floor(cups);
  const fraction = Math.round((cups - whole) * 100) / 100;
  if (fraction === 0) return String(whole);
  if (FRACTIONS[fraction]) return whole ? `${whole}${FRACTIONS[fraction]}` : FRACTIONS[fraction];
  return String(cups);
}

export function cupsLabel(value) {
  return `${formatCups(value)} ${Number(value) === 1 ? "cup" : "cups"}`;
}

export function toLiters(cups) {
  return Math.round((cups * CUP_ML) / 100) / 10;
}

// Accepts "2", "1.5", ".5", "1/2", "1 1/2", "½", "1½"; returns null when unreadable.
export function parseCups(text) {
  let value = String(text ?? "").trim().replace(",", ".");
  for (const [amount, glyph] of Object.entries(FRACTIONS)) {
    value = value.replace(glyph, (match, offset) => `${offset ? " " : ""}${Number(amount) * 4}/4`);
  }
  const match = value.match(/^(?:(\d+)\s+)?(\d+)\s*\/\s*(\d+)$/);
  let cups;
  if (match) {
    if (Number(match[3]) === 0) return null;
    cups = Number(match[1] || 0) + Number(match[2]) / Number(match[3]);
  } else if (/^(\d+\.?\d*|\.\d+)$/.test(value)) {
    cups = Number(value);
  } else return null;
  return Number.isFinite(cups) ? Math.round(cups * 100) / 100 : null;
}

export function waterTaskId(water, userId) {
  return water?.settings.find((row) => row.user_id === userId)?.task_id ?? null;
}

// goalCups (the locked health goal) wins over the water settings' copy when given.
export function waterToday(water, userId, day, goalCups = null) {
  const settings = water?.settings.find((row) => row.user_id === userId);
  const log = water?.logs.find((row) => row.user_id === userId && row.local_date === day);
  if (!settings && goalCups == null) return null;
  return { cups: Number(log?.cups ?? 0), goal: Number(goalCups ?? settings.goal_cups) };
}
