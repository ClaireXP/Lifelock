const SVG = "http://www.w3.org/2000/svg";

function svg(tag, attributes = {}, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  node.append(...children.filter(Boolean));
  return node;
}

function bounds(series, goal) {
  const values = series.flatMap((item) => item.values).filter((value) => value != null);
  if (goal != null) values.push(goal);
  const max = Math.max(1, ...values);
  const min = Math.min(0, ...values);
  return { min, max: max === min ? min + 1 : max };
}

function linePath(values, x, y) {
  let path = "";
  let pen = false;
  values.forEach((value, index) => {
    if (value == null) { pen = false; return; }
    path += `${pen ? "L" : "M"}${x(index).toFixed(1)},${y(value).toFixed(1)}`;
    pen = true;
  });
  return path;
}

export function sparkline(values, color = "var(--accent)", type = "line") {
  const width = 96;
  const height = 32;
  const { min, max } = bounds([{ values }]);
  const y = (value) => height - 2 - ((value - min) / (max - min)) * (height - 4);
  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, class: "sparkline", "aria-hidden": "true" });
  if (type === "bar") {
    const step = width / values.length;
    values.forEach((value, index) => {
      if (!value) return;
      root.append(svg("rect", { x: index * step + step * 0.15, y: y(value), width: step * 0.7,
        height: Math.max(1, height - 2 - y(value)), rx: 1, fill: color }));
    });
  } else {
    const x = (index) => values.length < 2 ? width / 2 : (index / (values.length - 1)) * width;
    root.append(svg("path", { d: linePath(values, x, y), fill: "none", stroke: color, "stroke-width": 2,
      "stroke-linecap": "round", "stroke-linejoin": "round" }));
  }
  return root;
}

// series: [{ label, values, color, axis?: "right", dashed?, type?, faded? }], type "line" or "bar" (per series or overall); goal draws a dashed
// reference line on the left axis. Series on the right axis (e.g. % of goal) get their own scale.
export function chart({ dates, series, type = "line", goal = null, goalLabel = "", format = String, rightFormat = String }) {
  const width = 340;
  const height = 170;
  const leftSeries = series.filter((item) => item.axis !== "right");
  const rightSeries = series.filter((item) => item.axis === "right");
  const hasLeft = leftSeries.length > 0 || !rightSeries.length;
  const pad = { left: hasLeft ? 38 : 8, right: rightSeries.length ? 38 : 8, top: 10, bottom: 22 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const scaleFor = ({ min, max }) => (value) => pad.top + innerH - ((value - min) / (max - min)) * innerH;
  const leftBounds = bounds(leftSeries, hasLeft ? goal : null);
  const rightBounds = bounds(rightSeries);
  const yLeft = scaleFor(leftBounds);
  const yRight = scaleFor(rightBounds);
  const yOf = (item) => (item.axis === "right" ? yRight : yLeft);
  const fmtOf = (item) => (item.axis === "right" ? rightFormat : format);
  const step = innerW / dates.length;
  const x = (index) => pad.left + step * index + step / 2;
  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, class: "chart", role: "img",
    "aria-label": series.map((item) => item.label).join(" vs ") });
  const ticks = ({ min, max }) => [min, (min + max) / 2, max];
  ticks(hasLeft ? leftBounds : rightBounds).forEach((tick, index) => {
    const y = hasLeft ? yLeft(tick) : yRight(tick);
    root.append(svg("line", { x1: pad.left, x2: width - pad.right, y1: y, y2: y, class: "grid" }));
    if (hasLeft) root.append(svg("text", { x: pad.left - 6, y: y + 4, "text-anchor": "end", class: "axis" }, format(Math.round(tick))));
    if (rightSeries.length) {
      const right = ticks(rightBounds)[index];
      root.append(svg("text", { x: width - pad.right + 6, y: yRight(right) + 4, "text-anchor": "start", class: "axis" }, rightFormat(Math.round(right))));
    }
  });
  const labelEvery = Math.ceil(dates.length / 5);
  dates.forEach((date, index) => {
    if ((dates.length - 1 - index) % labelEvery) return;
    const [, month, day] = date.split("-").map(Number);
    root.append(svg("text", { x: x(index), y: height - 6, "text-anchor": "middle", class: "axis" }, `${month}/${day}`));
  });
  const isBar = (item) => (item.type || type) === "bar";
  const bars = series.filter(isBar);
  const barWidth = (step * 0.75) / Math.max(bars.length, 1);
  bars.forEach((item, seriesIndex) => item.values.forEach((value, index) => {
    if (value == null || value === 0) return;
    const y = yOf(item);
    const top = y(Math.max(value, 0));
    root.append(svg("rect", { x: x(index) - (step * 0.75) / 2 + barWidth * seriesIndex, y: top,
      width: Math.max(barWidth - 1, 1), height: Math.max(Math.abs(y(value) - y(0)), 1), rx: 2, fill: item.color,
      ...(item.faded ? { opacity: 0.35 } : {}) },
    svg("title", {}, `${item.label} ${date(dates[index])}: ${fmtOf(item)(value)}`)));
  }));
  {
    for (const item of series.filter((entry) => !isBar(entry))) {
      const y = yOf(item);
      root.append(svg("path", { d: linePath(item.values, x, y), fill: "none", stroke: item.color,
        "stroke-width": item.dashed ? 2 : 2.5, "stroke-linecap": "round", "stroke-linejoin": "round",
        ...(item.dashed ? { "stroke-dasharray": "5 4", opacity: 0.85 } : {}) }));
      item.values.forEach((value, index) => {
        if (value == null) return;
        root.append(svg("circle", { cx: x(index), cy: y(value), r: item.dashed ? 2 : 2.5, fill: item.color },
          svg("title", {}, `${item.label} ${date(dates[index])}: ${fmtOf(item)(value)}`)));
      });
    }
  }
  if (goal != null && hasLeft && leftSeries.length) {
    root.append(svg("line", { x1: pad.left, x2: width - pad.right, y1: yLeft(goal), y2: yLeft(goal), class: "goal" }),
      svg("text", { x: width - pad.right, y: yLeft(goal) - 4, "text-anchor": "end", class: "goal-label" }, goalLabel));
  }
  return root;
}
function date(value) {
  const [, month, day] = value.split("-").map(Number);
  return `${month}/${day}`;
}
