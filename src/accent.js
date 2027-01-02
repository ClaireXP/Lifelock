export const ACCENTS = [
  { name: "Periwinkle", color: "#728aff" },
  { name: "Rose", color: "#ff6b9a" },
  { name: "Mint", color: "#35c98f" },
  { name: "Sunset", color: "#ff8a4c" },
  { name: "Lavender", color: "#b084ff" },
  { name: "Sky", color: "#38b6ff" },
  { name: "Gold", color: "#f5b942" },
];
const KEY = "lifelock:accent";

export function normalizeColor(value) {
  return /^#[0-9a-f]{6}$/i.test(value || "") ? value.toLowerCase() : null;
}

export function currentAccent() {
  return normalizeColor(localStorage.getItem(KEY)) || ACCENTS[0].color;
}

function accentParts(color) {
  const value = normalizeColor(color) || ACCENTS[0].color;
  const [r, g, b] = [1, 3, 5].map((index) => parseInt(value.slice(index, index + 2), 16));
  // Dark text on light accents keeps buttons readable.
  const light = (0.299 * r + 0.587 * g + 0.114 * b) > 170;
  return { value, rgb: `${r}, ${g}, ${b}`, on: light ? "#151a22" : "#ffffff" };
}

// CSS variables that re-tint one element (and its children) with someone else's accent.
// Someone who never picked a color sees the default, so show them in it too.
export function accentStyle(color) {
  const { value, rgb, on } = accentParts(color);
  return `--accent:${value};--accent-rgb:${rgb};--on-accent:${on};`;
}

export function partnerStyle(color) {
  const { value, rgb } = accentParts(color);
  return `--partner:${value};--partner-rgb:${rgb};`;
}

export function applyAccent(color = currentAccent()) {
  const { value, rgb, on } = accentParts(color);
  const style = document.documentElement.style;
  style.setProperty("--accent", value);
  style.setProperty("--accent-rgb", rgb);
  style.setProperty("--on-accent", on);
  return value;
}

export function saveAccent(color) {
  const value = applyAccent(color);
  localStorage.setItem(KEY, value);
  return value;
}

// Keeps this device and the profile in step: a profile color from another device wins on load;
// otherwise this device's color is shared so the partner sees it.
let pushTimer = null;
export function pushAccent(store, color = currentAccent()) {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    const { error } = await store.supabase.rpc("set_accent", { p_color: color });
    if (error) return;
    const mine = store.data.profiles.find((profile) => profile.id === store.user.id);
    if (mine) mine.accent = color;
  }, 600);
}

export function syncAccentOnce(store) {
  let done = false;
  return (data) => {
    if (done) return;
    const mine = data.profiles.find((profile) => profile.id === store.user.id);
    // Without the accent column (migration not run yet) keep checking on later loads.
    if (!mine || !("accent" in mine)) return;
    done = true;
    const saved = normalizeColor(mine.accent);
    if (saved && saved !== currentAccent()) saveAccent(saved);
    else if (!saved) pushAccent(store);
  };
}
