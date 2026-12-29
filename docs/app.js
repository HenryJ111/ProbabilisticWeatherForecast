"use strict";

const DATA_URL = "data/gefs.json";

// `side` is the direction people ask about: highs "or warmer", lows "or colder".
// `measurable` is the smallest amount, in inches, that counts as rain or snow.
const CHARTS = [
  { key: "high_f", title: "High temperature", side: "warmer", steps: [1, 2, 5, 10, 20] },
  { key: "low_f", title: "Low temperature", side: "colder", steps: [1, 2, 5, 10, 20] },
  {
    key: "rain_in",
    title: "Rainfall",
    noun: "rain",
    measurable: 0.01,
    minimumRange: 0.5,
    snap: 0.05,
    digits: 2,
    steps: [0.1, 0.2, 0.25, 0.5, 1, 2, 5],
  },
  {
    key: "snow_in",
    title: "Snowfall",
    noun: "snow",
    measurable: 0.1,
    minimumRange: 2,
    snap: 0.5,
    digits: 1,
    steps: [0.5, 1, 2, 5, 10, 20],
  },
];

const byId = (id) => document.getElementById(id);

function percent(share) {
  if (share > 0 && share < 0.005) return "<1%";
  if (share < 1 && share > 0.995) return ">99%";
  return `${Math.round(share * 100)}%`;
}

let forecast;
let selected = 0;

// ---------- Distributions ----------

/** Fit every day at once, so each chart's axes can cover all of them and hold still. */
function fitChart(chart) {
  const days = forecast.days.map((day) => day[chart.key]);
  const highest = Math.max(...days.flat());

  if (chart.measurable) {
    chart.fits = days.map((values) => fitAmount(values, chart.measurable));
    chart.from = 0;
    chart.to = Math.max(
      chart.minimumRange,
      ...chart.fits.map((fit) => valueAtChance(fit, 0.02, 0, highest * 3))
    );
    return;
  }

  const lowest = Math.min(...days.flat());
  chart.fits = days.map(fitTemperature);
  chart.from = Math.min(...chart.fits.map((fit) => valueAtChance(fit, 0.998, lowest - 20, highest)));
  chart.to = Math.max(...chart.fits.map((fit) => valueAtChance(fit, 0.002, lowest, highest + 20)));

  const samples = Array.from({ length: 400 }, (_, i) => chart.from + ((chart.to - chart.from) * i) / 399);
  chart.peak = Math.max(...chart.fits.flatMap((fit) => samples.map(fit.density)));
}

/** The chance shown when pointing at a value, and the words that go with it. */
function readOut(chart, fit, x) {
  if (chart.measurable) {
    const amount = Number(x.toFixed(2));
    return [percent(fit.above(x)), `chance of ${amount} in or more`];
  }
  const share = chart.side === "warmer" ? fit.above(x) : 1 - fit.above(x);
  return [percent(share), `chance of ${x}°F or ${chart.side}`];
}

// ---------- Drawing ----------

function svg(tag, attributes, text) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

function drawChart(chart, root) {
  const width = root.clientWidth;
  const height = root.clientHeight;
  if (!width) return;

  const values = forecast.days[selected][chart.key];
  const fit = chart.fits[selected];
  const plot = { left: 36, right: width - 14, top: 12, bottom: height - 24 };

  // Horizontal axis: the smallest step whose labels fit side by side.
  const spaces = (plot.right - plot.left) / 32;
  const xStep = chart.steps.find((s) => (chart.to - chart.from) / s <= spaces) ?? chart.steps.at(-1);
  const xFrom = Math.floor(chart.from / xStep + 1e-9) * xStep;
  const xTo = Math.ceil(chart.to / xStep - 1e-9) * xStep;
  const x = (value) => plot.left + ((value - xFrom) / (xTo - xFrom)) * (plot.right - plot.left);

  // Vertical axis: chance per degree for temperature, chance of exceeding for amounts.
  const curve = chart.measurable ? fit.above : fit.density;
  const yStep = chart.measurable ? 0.25 : [0.05, 0.1, 0.2].find((s) => chart.peak / s <= 5) ?? 0.25;
  const yTo = chart.measurable ? 1 : Math.ceil(chart.peak / yStep) * yStep;
  const y = (share) => plot.bottom - (share / yTo) * (plot.bottom - plot.top);

  const parts = [];
  for (let i = 0; i * yStep <= yTo + 1e-9; i++) {
    const at = y(i * yStep);
    parts.push(
      svg("line", { x1: plot.left, x2: plot.right, y1: at, y2: at, class: i ? "grid" : "axis" }),
      svg("text", { x: plot.left - 6, y: at + 4, "text-anchor": "end" }, percent(i * yStep))
    );
  }
  const decimals = (String(xStep).split(".")[1] ?? "").length;
  for (let i = 0; xFrom + i * xStep <= xTo + 1e-9; i++) {
    const value = xFrom + i * xStep;
    const text = chart.measurable ? value.toFixed(decimals) : `${value}°`;
    parts.push(svg("text", { x: x(value), y: height - 6, "text-anchor": "middle" }, text));
  }

  const start = chart.measurable ?? xFrom;
  const trace = (from, to) => {
    const count = Math.max(2, Math.ceil((x(to) - x(from)) / 2));
    return Array.from({ length: count + 1 }, (_, i) => {
      const value = from + ((to - from) * i) / count;
      return `${x(value).toFixed(1)},${y(curve(value)).toFixed(1)}`;
    }).join("L");
  };
  const areaPath = (from, to) => `M${x(from)},${plot.bottom}L${trace(from, to)}L${x(to)},${plot.bottom}Z`;

  if (chart.measurable && !fit.chance) {
    const middle = { x: (plot.left + plot.right) / 2, y: (plot.top + plot.bottom) / 2, "text-anchor": "middle" };
    parts.push(svg("text", { ...middle, class: "empty" }, `No members show measurable ${chart.noun}`));
    root.replaceChildren(...parts);
    root.onpointermove = root.onpointerdown = root.onkeydown = root.onfocus = null;
    root.removeAttribute("tabindex");
    return;
  }

  parts.push(
    svg("path", { d: areaPath(start, xTo), class: "area" }),
    svg("path", { d: `M${trace(start, xTo)}`, class: "curve" })
  );
  for (const value of values) {
    if (value < start) continue;
    parts.push(svg("line", { x1: x(value), x2: x(value), y1: plot.bottom, y2: plot.bottom - 8, class: "member" }));
  }

  // Pointing at the chart, or using the arrow keys, reads the chance at that value.
  const shaded = svg("path", { class: "shaded" });
  const crosshair = svg("line", { y1: plot.top, y2: plot.bottom, class: "crosshair" });
  const dot = svg("circle", { r: 5, class: "dot" });
  const reader = svg("g", { visibility: "hidden" });
  reader.append(shaded, crosshair, dot);
  parts.push(reader);
  root.replaceChildren(...parts);

  const snap = chart.snap ?? 1;
  const limit = (value) => Math.max(start, Math.min(xTo, value));
  let position = limit(Math.round((chart.measurable ? xTo / 4 : valueAtChance(fit, 0.5, xFrom, xTo)) / snap) * snap);

  const show = () => {
    const [chance, detail] = readOut(chart, fit, position);
    const at = { x: x(position), y: y(curve(position)) };
    // Under a density curve, the chance is the area to one side of the value.
    if (chart.side) {
      const ends = chart.side === "warmer" ? [position, xTo] : [xFrom, position];
      shaded.setAttribute("d", areaPath(...ends));
    }
    crosshair.setAttribute("x1", at.x);
    crosshair.setAttribute("x2", at.x);
    dot.setAttribute("cx", at.x);
    dot.setAttribute("cy", at.y);
    reader.setAttribute("visibility", "visible");
    root.setAttribute("aria-valuenow", position);
    root.setAttribute("aria-valuetext", `${chance} ${detail}`);
    showTooltip(root, at, chance, detail);
  };
  const hide = () => {
    reader.setAttribute("visibility", "hidden");
    hideTooltip();
  };

  root.setAttribute("tabindex", 0);
  root.setAttribute("aria-valuemin", start);
  root.setAttribute("aria-valuemax", xTo);
  root.setAttribute("aria-valuenow", position);
  root.setAttribute("aria-valuetext", readOut(chart, fit, position).join(" "));

  root.onpointermove = root.onpointerdown = (event) => {
    const across = (event.clientX - root.getBoundingClientRect().left - plot.left) / (plot.right - plot.left);
    position = limit(Math.round((xFrom + across * (xTo - xFrom)) / snap) * snap);
    show();
  };
  root.onpointerleave = root.onblur = hide;
  root.onfocus = () => {
    if (root.matches(":focus-visible")) show();
  };
  root.onkeydown = (event) => {
    const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    position = limit((Math.round(position / snap) + direction) * snap);
    show();
  };
}

function showTooltip(root, at, value, detail) {
  const tooltip = byId("tooltip");
  tooltip.querySelector("strong").textContent = value;
  tooltip.querySelector("span").textContent = detail;
  tooltip.hidden = false;
  const box = root.getBoundingClientRect();
  const left = box.left + at.x - tooltip.offsetWidth / 2;
  const maxLeft = document.documentElement.clientWidth - tooltip.offsetWidth - 8;
  tooltip.style.left = `${Math.max(8, Math.min(left, maxLeft))}px`;
  tooltip.style.top = `${Math.max(8, box.top + at.y - tooltip.offsetHeight - 14)}px`;
}

function hideTooltip() {
  byId("tooltip").hidden = true;
}

// ---------- Page ----------

/** The headline number and the sentence under it, read from the same curve as the chart. */
function describe(chart, fit) {
  const { from, to } = chart;
  if (!chart.measurable) {
    const [low, middle, high] = [0.9, 0.5, 0.1].map((c) => Math.round(valueAtChance(fit, c, from, to)));
    return [`${middle}°F`, `Middle of the range. 80% chance of ${low}° to ${high}°F.`];
  }
  const amounts = [0.5, 0.1]
    .filter((chance) => fit.chance > chance)
    .map((chance) => `${percent(chance)} chance of at least ${valueAtChance(fit, chance, from, to).toFixed(chart.digits)} in`);
  const detail = [`Chance of any measurable ${chart.noun}`, amounts.join(", ")].filter(Boolean);
  return [percent(fit.chance), `${detail.join(". ")}.`];
}

function formatDate(date, options) {
  return new Date(`${date}T12:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...options });
}

function render() {
  const day = forecast.days[selected];
  hideTooltip();

  [...byId("days").children].forEach((button, i) => {
    button.setAttribute("aria-pressed", i === selected);
  });

  CHARTS.forEach((chart, i) => {
    const card = byId("charts").children[i];
    const [headline, detail] = describe(chart, chart.fits[selected]);
    card.querySelector(".headline").textContent = headline;
    card.querySelector(".detail").textContent = detail;
    drawChart(chart, card.querySelector("svg"));
  });

  byId("table-day").textContent = formatDate(day.date, { weekday: "long", month: "long", day: "numeric" });
  byId("members").replaceChildren(
    ...forecast.members.map((member, i) => {
      const row = document.createElement("tr");
      const name = document.createElement("th");
      name.scope = "row";
      name.textContent = member === 0 ? "Control" : member;
      row.append(name);
      const cells = [
        day.high_f[i].toFixed(1),
        day.low_f[i].toFixed(1),
        day.rain_in[i].toFixed(2),
        day.snow_in[i].toFixed(1),
      ];
      for (const text of cells) row.insertCell().textContent = text;
      return row;
    })
  );
}

function buildPage() {
  const { location, grid_point: grid, members, snow_ratio: snowRatio } = forecast;

  const runTime = new Date(forecast.run).toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    timeZoneName: "short",
  });
  byId("run").textContent =
    `${members.length}-member ${forecast.model} ensemble, run started ${runTime} (${forecast.run.slice(11, 13)}Z)`;

  byId("member-count").textContent = members.length;
  byId("snow-ratio").textContent = snowRatio;
  byId("terrain").textContent =
    `The nearest model grid point (${grid.lat.toFixed(2)}, ${grid.lon.toFixed(2)}) sits at ` +
    `${grid.elevation_ft.toLocaleString("en-US")} ft in the model’s smoothed terrain, while town is near ` +
    `${location.elevation_ft} ft. Expect temperatures to usually read too cold and snowfall too high. ` +
    `No correction is applied yet.`;

  forecast.days.forEach((day, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = formatDate(day.date, { weekday: "short", month: "short", day: "numeric" });
    button.addEventListener("click", () => {
      selected = i;
      render();
    });
    byId("days").append(button);
  });

  for (const chart of CHARTS) {
    fitChart(chart);
    const card = document.createElement("section");
    card.className = "card";
    const title = document.createElement("h2");
    title.textContent = chart.title;
    const headline = document.createElement("p");
    headline.className = "headline";
    const detail = document.createElement("p");
    detail.className = "detail";
    const caption = document.createElement("p");
    caption.className = "caption";
    caption.textContent = chart.measurable ? "Chance of at least this many inches" : "Chance per degree";
    const label = `${chart.title} distribution. Use the arrow keys to read the chance at each value.`;
    card.append(title, headline, detail, caption, svg("svg", { role: "slider", "aria-label": label }));
    byId("charts").append(card);
  }

  byId("forecast").hidden = false;
  render();
  window.addEventListener("resize", render);
}

async function start() {
  try {
    const response = await fetch(DATA_URL, { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    forecast = await response.json();
  } catch (error) {
    console.error(error);
    byId("run").textContent = "The forecast data could not be loaded. Try refreshing the page.";
    return;
  }
  buildPage();
}

start();
