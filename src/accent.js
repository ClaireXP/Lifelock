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

export function applyAccent(color = currentAccent()) {
  const value = normalizeColor(color) || ACCENTS[0].color;
  const [r, g, b] = [1, 3, 5].map((index) => parseInt(value.slice(index, index + 2), 16));
  // Dark text on light accents keeps buttons readable.
  const light = (0.299 * r + 0.587 * g + 0.114 * b) > 170;
  const style = document.documentElement.style;
  style.setProperty("--accent", value);
  style.setProperty("--accent-rgb", `${r}, ${g}, ${b}`);
  style.setProperty("--on-accent", light ? "#151a22" : "#ffffff");
  return value;
}

export function saveAccent(color) {
  const value = applyAccent(color);
  localStorage.setItem(KEY, value);
  return value;
}
