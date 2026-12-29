"use strict";

// `side` is the direction people ask about: highs "or warmer", lows "or colder".
// `measurable` is the smallest amount, in inches, that counts as rain or snow.
// `digits` is the decimal places shown, and so also the finest step when pointing or
// dragging. `keyStep` is the larger step the arrow keys take.
const CHARTS = [
  { key: "low_f", title: "Low temperature", side: "colder", digits: 1, keyStep: 1, steps: [1, 2, 5, 10, 20] },
  { key: "high_f", title: "High temperature", side: "warmer", digits: 1, keyStep: 1, steps: [1, 2, 5, 10, 20] },
  {
    key: "rain_in",
    title: "Rainfall",
    noun: "rain",
    measurable: 0.01,
    minimumRange: 0.5,
    digits: 2,
    keyStep: 0.05,
    steps: [0.1, 0.2, 0.25, 0.5, 1, 2, 5],
    thresholds: [0.01, 0.05, 0.1, 0.25, 0.5, 0.75, 1, 2],
  },
  {
    key: "snow_in",
    title: "Snowfall",
    noun: "snow",
    measurable: 0.1,
    minimumRange: 2,
    digits: 1,
    keyStep: 0.5,
    steps: [0.5, 1, 2, 5, 10, 20],
    thresholds: [0.1, 1, 2, 4, 6, 8, 12, 18],
  },
];

// The vertical lines on the charts, in drawing order. Rain and snow have no peak line:
// small amounts are nearly always the most concentrated, so it would say very little.
const MARKS = [
  { key: "mean", name: "Mean" },
  { key: "median", name: "Median" },
  { key: "peak", name: "Peak density", temperatureOnly: true },
];
const marksFor = (chart) => MARKS.filter((mark) => !(chart.measurable && mark.temperatureOnly));

const byId = (id) => document.getElementById(id);

/** Chances below 0.1% count as zero, since only the smoothing puts them there. */
function percent(share) {
  if (share >= 0.001 && share < 0.005) return "<1%";
  if (share < 1 && share > 0.995) return ">99%";
  return `${Math.round(share * 100)}%`;
}

let forecast;
let selected = 0;

// ---------- Distributions ----------

/** The members a chart uses on a day, and how much each counts. Only the blend has weights. */
function usedMembers(day, key) {
  const weights = day.weights?.[key] ?? day[key].map(() => 1);
  const isUsed = (_, i) => weights[i] > 0;
  return { values: day[key].filter(isUsed), weights: weights.filter(isUsed) };
}

/** Fit every day at once, so each chart's axes can cover all of them and hold still. */
function fitChart(chart) {
  const days = forecast.days.map((day) => usedMembers(day, chart.key));
  const all = days.flatMap((day) => day.values);
  const highest = Math.max(...all);

  if (chart.measurable) {
    chart.fits = days.map((day) => fitAmount(day, chart.measurable));
    chart.marks = chart.fits.map((fit) => {
      if (!fit.chance) return null;
      return { mean: meanOf(fit, 0, highest * 3), median: valueAtChance(fit, 0.5, 0, highest * 3) };
    });
    chart.from = 0;
    chart.to = Math.max(
      chart.minimumRange,
      ...chart.fits.map((fit) => valueAtChance(fit, 0.02, 0, highest * 3))
    );
    return;
  }

  const lowest = Math.min(...all);
  chart.fits = days.map(fitTemperature);
  chart.marks = chart.fits.map((fit) => ({
    mean: meanOf(fit, lowest - 20, highest + 20),
    median: valueAtChance(fit, 0.5, lowest, highest),
    peak: peakOf(fit, lowest, highest),
  }));
  chart.from = Math.min(...chart.fits.map((fit) => valueAtChance(fit, 0.998, lowest - 20, highest)));
  chart.to = Math.max(...chart.fits.map((fit) => valueAtChance(fit, 0.002, lowest, highest + 20)));

  const samples = Array.from({ length: 400 }, (_, i) => chart.from + ((chart.to - chart.from) * i) / 399);
  chart.peak = Math.max(...chart.fits.flatMap((fit) => samples.map(fit.density)));
}

/** The chance shown when pointing at a value, and the words that go with it. */
function readOut(chart, fit, x) {
  const value = x.toFixed(chart.digits);
  if (chart.measurable) return [percent(fit.above(x)), `chance of ${value} in or more`];
  const share = chart.side === "warmer" ? fit.above(x) : 1 - fit.above(x);
  return [percent(share), `chance of ${value}°F or ${chart.side}`];
}

/** The chance of landing inside the selected range, and the words that go with it. */
function readRange(chart, fit) {
  const chance = percent(fit.above(chart.range[0]) - fit.above(chart.range[1]));
  const [from, to] = chart.range.map((value) => value.toFixed(chart.digits));
  return [chance, chart.measurable ? `chance of ${from} to ${to} in` : `chance of ${from}° to ${to}°F`];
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

  const { values } = usedMembers(forecast.days[selected], chart.key);
  const fit = chart.fits[selected];
  const plot = { left: 36, right: width - 14, top: 12, bottom: height - 40 };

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
    parts.push(svg("text", { x: x(value), y: height - 22, "text-anchor": "middle" }, value.toFixed(decimals)));
  }
  const center = { x: (plot.left + plot.right) / 2, y: height - 5, "text-anchor": "middle" };
  parts.push(svg("text", center, chart.measurable ? "in" : "°F"));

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
    showRange(chart, fit);
    return;
  }

  parts.push(
    svg("path", { d: areaPath(start, xTo), class: "area" }),
    ...marksFor(chart).map(({ key }) => {
      const value = chart.marks[selected][key];
      return svg("line", { x1: x(value), x2: x(value), y1: y(curve(value)), y2: plot.bottom, class: `mark ${key}` });
    }),
    svg("path", { d: `M${trace(start, xTo)}`, class: "curve" })
  );
  for (const value of values) {
    if (value < start) continue;
    parts.push(svg("line", { x1: x(value), x2: x(value), y1: plot.bottom, y2: plot.bottom - 8, class: "member" }));
  }

  root.replaceChildren(...parts);
  addReader(chart, root, { fit, plot, x, y, xFrom, xTo, start, curve, areaPath });
}

/**
 * Reads chances off a chart. Pointing at it, or using the arrow keys, gives the chance
 * at one value. Dragging, using two fingers, or holding Shift with the arrow keys gives
 * the chance of a range, which stays selected until it is cleared or another day is chosen.
 */
function addReader(chart, root, view) {
  const { fit, plot, x, y, xFrom, xTo, start, curve, areaPath } = view;
  const selection = svg("g", {});
  const hover = svg("g", {});
  root.append(selection, hover);

  const { digits, keyStep } = chart;
  const limit = (value) => Math.max(start, Math.min(xTo, value));
  const snap = (value) => Number(limit(value).toFixed(digits));
  const middle = chart.measurable ? xTo / 4 : valueAtChance(fit, 0.5, xFrom, xTo);
  let position = snap(Math.round(middle / keyStep) * keyStep);

  const marker = (value) => [
    svg("line", { x1: x(value), x2: x(value), y1: plot.top, y2: plot.bottom, class: "crosshair" }),
    svg("circle", { cx: x(value), cy: y(curve(value)), r: 5, class: "dot" }),
  ];
  const announce = (words) => {
    root.setAttribute("aria-valuenow", position);
    root.setAttribute("aria-valuetext", words.join(" "));
    showTooltip(root, { x: x(position), y: y(curve(position)) }, ...words);
  };

  const drawRange = () => {
    showRange(chart, fit);
    if (!chart.range) return selection.replaceChildren();
    const [from, to] = chart.range.map(limit);
    // Under a density curve the chance is the shaded area. On an "at least" curve it is
    // the drop between the two ends, so a plain band is shaded instead.
    const band = `M${x(from)},${plot.top}H${x(to)}V${plot.bottom}H${x(from)}Z`;
    const shape = svg("path", { d: chart.measurable ? band : areaPath(from, to), class: "shaded" });
    selection.replaceChildren(shape, ...marker(from), ...marker(to));
  };
  const showPoint = () => {
    const parts = marker(position);
    if (chart.side && !chart.range) {
      const ends = chart.side === "warmer" ? [position, xTo] : [xFrom, position];
      parts.unshift(svg("path", { d: areaPath(...ends), class: "shaded" }));
    }
    hover.replaceChildren(...parts);
    announce(readOut(chart, fit, position));
  };
  const selectFrom = (anchor) => {
    chart.range = anchor === position ? null : [Math.min(anchor, position), Math.max(anchor, position)];
    drawRange();
    hover.replaceChildren();
    if (chart.range) announce(readRange(chart, fit));
    else showPoint();
  };
  const hide = () => {
    hover.replaceChildren();
    hideTooltip();
  };

  root.setAttribute("tabindex", 0);
  root.setAttribute("aria-valuemin", start);
  root.setAttribute("aria-valuemax", xTo);
  root.setAttribute("aria-valuenow", position);
  root.setAttribute("aria-valuetext", readOut(chart, fit, position).join(" "));
  drawRange();

  const valueAt = (event) => {
    const across = (event.clientX - root.getBoundingClientRect().left - plot.left) / (plot.right - plot.left);
    return snap(xFrom + across * (xTo - xFrom));
  };

  // A mouse or pen selects a range by dragging. On a touch screen one finger only reads
  // values, and adding a second finger selects the range between the two.
  let press = null;
  const isPressing = (event) => event.pointerId === press.first || event.pointerId === press.second;
  root.onpointerdown = (event) => {
    if (event.button !== 0) return;
    if (press) {
      if (!press.touch || press.second !== null) return;
      press.second = event.pointerId;
      press.done = false;
    } else {
      press = {
        first: event.pointerId,
        second: null,
        touch: event.pointerType === "touch",
        anchor: valueAt(event),
        clientX: event.clientX,
        moved: false,
        done: false,
        earlier: chart.range,
      };
    }
    root.setPointerCapture(event.pointerId);
    position = valueAt(event);
    if (press.second === null) showPoint();
    else selectFrom(press.anchor);
  };
  root.onpointermove = (event) => {
    const value = valueAt(event);
    if (!press) {
      position = value;
      showPoint();
      return;
    }
    if (press.done || !isPressing(event)) return;
    // A few pixels of movement separate a drag from an unsteady click.
    if (Math.abs(event.clientX - press.clientX) > 4) press.moved = true;

    // The first finger holds the start of the range, and the other pointer the end.
    if (press.touch && event.pointerId === press.first) press.anchor = value;
    if (press.second === null || event.pointerId === press.second) position = value;

    const selecting = press.touch ? press.second !== null : press.moved;
    if (selecting) selectFrom(press.anchor);
    else showPoint();
  };
  root.onpointerup = (event) => {
    if (!press || !isPressing(event)) return;
    if (press.second !== null) {
      // One of two fingers lifted. Keep the range, whatever the other finger does next.
      if (event.pointerId === press.first) {
        press.first = press.second;
        press.anchor = position;
      }
      press.second = null;
      press.done = true;
      press.earlier = chart.range;
      hide();
      return;
    }
    if (press.done || press.moved) {
      hide();
    } else {
      chart.range = null;
      drawRange();
    }
    press = null;
  };
  // Stop two fingers from scrolling the page, and a finger held still from opening a menu.
  root.ontouchmove = (event) => {
    if (press?.second != null && event.cancelable) event.preventDefault();
  };
  root.oncontextmenu = (event) => {
    if (press?.touch) event.preventDefault();
  };
  // The browser cancels the press when a touch turns out to be a page scroll.
  root.onpointercancel = () => {
    if (press) chart.range = press.earlier;
    press = null;
    drawRange();
    hide();
  };
  root.onpointerleave = root.onblur = hide;

  let keyAnchor = null;
  root.onfocus = () => {
    if (root.matches(":focus-visible")) showPoint();
  };
  root.onkeydown = (event) => {
    if (event.key === "Escape") {
      keyAnchor = null;
      chart.range = null;
      drawRange();
      hide();
      return;
    }
    const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    keyAnchor = event.shiftKey ? (keyAnchor ?? position) : null;
    position = snap((Math.round(position / keyStep) + direction) * keyStep);
    if (keyAnchor === null) showPoint();
    else selectFrom(keyAnchor);
  };
}

/** The legend for the vertical lines, with their values. */
function showMarks(chart) {
  const marks = chart.marks[selected];
  const unit = chart.measurable ? " in" : "°F";
  chart.legend.replaceChildren(
    ...marksFor(chart).map(({ key, name }) => {
      const item = document.createElement("span");
      const line = document.createElement("i");
      line.className = key;
      const value = document.createElement("strong");
      value.textContent = marks ? `${marks[key].toFixed(chart.digits)}${unit}` : "none";
      item.append(line, `${name} `, value);
      return item;
    })
  );
}

/** The table at the bottom of a card, with an empty row for `showFigures` to fill in. */
function buildFigures(chart) {
  const table = document.createElement("table");
  table.className = "figures";
  if (chart.measurable) table.createCaption().textContent = `Chance of at least this much ${chart.noun}`;
  const headings = chart.measurable
    ? chart.thresholds.map((threshold) => `${threshold}"`)
    : ["10% chance below", "80% range", "10% chance above"];
  const top = table.createTHead().insertRow();
  const bottom = table.createTBody().insertRow();
  for (const heading of headings) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = heading;
    top.append(cell);
    bottom.insertCell();
  }
  return table;
}

/** Chances of set amounts for rain and snow, and the likely range for temperature. */
function showFigures(chart, fit) {
  let figures;
  if (chart.measurable) {
    figures = chart.thresholds.map((threshold) => percent(fit.above(threshold)));
  } else {
    const [low, high] = [0.9, 0.1].map((c) => valueAtChance(fit, c, chart.from, chart.to).toFixed(chart.digits));
    figures = [`${low}°F`, `${low}° to ${high}°F`, `${high}°F`];
  }
  const { cells } = chart.figures.tBodies[0].rows[0];
  figures.forEach((figure, i) => {
    cells[i].textContent = figure;
  });
}

/** The line under each chart: the selected range, or how to select one. */
function showRange(chart, fit) {
  const [text, button] = chart.rangeLine.children;
  button.hidden = !chart.range;
  if (!chart.range) {
    const isEmpty = chart.measurable && !fit.chance;
    const isTouch = matchMedia("(pointer: coarse)").matches;
    const hint = isTouch ? "Use two fingers to select a range." : "Drag to get the chance of a range.";
    text.textContent = isEmpty ? "" : hint;
    return;
  }
  const [chance, detail] = readRange(chart, fit);
  const strong = document.createElement("strong");
  strong.textContent = chance;
  text.replaceChildren(strong, ` ${detail}`);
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

/** The headline number and any words under it, read from the same curve as the chart. */
function describe(chart, fit) {
  if (chart.measurable) return [percent(fit.chance), `Chance of any measurable ${chart.noun}.`];
  return [`${Math.round(valueAtChance(fit, 0.5, chart.from, chart.to))}°F`, ""];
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
    showMarks(chart);
    showFigures(chart, chart.fits[selected]);
    drawChart(chart, card.querySelector("svg"));
  });

  byId("table-day").textContent = formatDate(day.date, { weekday: "long", month: "long", day: "numeric" });
  byId("members").replaceChildren(
    ...forecast.members.map((member, i) => {
      const row = document.createElement("tr");
      const name = document.createElement("th");
      name.scope = "row";
      name.textContent = member;
      row.append(name);
      for (const { key, digits } of CHARTS) row.insertCell().textContent = day[key][i]?.toFixed(digits) ?? "–";
      return row;
    })
  );
}

/** The table of what each model adds to the blend, and how its temperatures were adjusted. */
function showBlend(parts) {
  const share = (value) => (value ? `${Math.round(value * 100)}%` : "–");
  const change = (value) => (value === undefined ? "–" : `${value < 0 ? "−" : "+"}${Math.abs(value).toFixed(1)}°`);
  byId("parts").replaceChildren(
    ...parts.map((part) => {
      const row = document.createElement("tr");
      const name = document.createElement("th");
      name.scope = "row";
      name.textContent = part.model;
      row.append(name);
      const cells = [
        share(part.temperature),
        share(part.water),
        part.elevation.toLocaleString("en-US"),
        change(part.warming),
        change(part.low_f),
        change(part.high_f),
      ];
      for (const text of cells) row.insertCell().textContent = text;
      return row;
    })
  );
  byId("terrain").textContent =
    `Each model’s smoothed terrain is higher than the ${TOWN.elevation} ft this forecast is for, so all its ` +
    `temperatures are raised by the average difference for that height. Its lows and highs are then corrected for ` +
    `how far off they usually were at Hood River’s airport from February to December 2026.`;
}

/** Put a newly loaded forecast on the page, staying on the same date if it has it. */
function showForecast(loaded) {
  const date = forecast?.days[selected].date;
  forecast = loaded;
  selected = Math.max(0, forecast.days.findIndex((day) => day.date === date));
  const { model, run, members, parts } = forecast;

  const runTime = run?.toLocaleString("en-US", {
    timeZone: TOWN.timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    timeZoneName: "short",
  });
  const names = new Intl.ListFormat("en-GB").format((parts ?? [forecast]).map((part) => part.model));
  byId("run").textContent =
    (parts
      ? `${members.length}-member blend of ${names} (adjusted to ${TOWN.elevation} ft)`
      : `${members.length}-member ${model} ensemble (Elev ${forecast.elevation} ft, adjusted to ${TOWN.elevation} ft)`) +
    (run ? `, ${parts ? "newest run" : "run"} started ${runTime} (${run.toISOString().slice(11, 13)}Z)` : "");

  byId("source").textContent = parts
    ? `The blend combines ${members.length} forecasts from ${names}. Each model runs its forecast many times with ` +
      `slightly different starting conditions, and the models that do best here count the most.`
    : `${model} runs the same forecast ${members.length} times with slightly different starting conditions.`;
  byId("blend").hidden = !parts;
  if (parts) showBlend(parts);
  else {
    byId("terrain").textContent =
      `${model}’s smoothed terrain is at ${forecast.elevation.toLocaleString("en-US")} ft here, but this forecast ` +
      `is for ${TOWN.elevation} ft. To make up for that, ${forecast.warming.toFixed(1)}°F is added to every ` +
      `temperature, the average difference for that height. Nothing else is corrected. In 2026, the single models’ ` +
      `lows were usually 2 to 5°F warmer than Hood River’s airport, which only the blend makes up for.`;
  }

  byId("days").replaceChildren(
    ...forecast.days.map((day, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = formatDate(day.date, { weekday: "short", month: "short", day: "numeric" });
      button.addEventListener("click", () => {
        if (i === selected) return;
        selected = i;
        for (const chart of CHARTS) chart.range = null;
        render();
      });
      return button;
    })
  );

  for (const chart of CHARTS) {
    chart.range = null;
    fitChart(chart);
  }
  render();
}

/** The parts of the page that stay the same whichever model is shown. */
function buildPage() {
  byId("model").append(...MODELS.map(({ name }) => new Option(name)));
  byId("all-snow").textContent = ALL_SNOW;
  byId("all-rain").textContent = ALL_RAIN;
  byId("snow-ratio").textContent = SNOW_RATIO;

  for (const chart of CHARTS) {
    const card = document.createElement("section");
    card.className = "card";
    const title = document.createElement("h2");
    title.textContent = chart.title;
    const headline = document.createElement("p");
    headline.className = "headline";
    const detail = document.createElement("p");
    detail.className = "detail";
    const label =
      `${chart.title} distribution. Use the arrow keys to read the chance at each value, ` +
      `and hold Shift to select a range.`;
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = "Clear";
    clear.addEventListener("click", () => {
      chart.range = null;
      render();
    });
    chart.rangeLine = document.createElement("div");
    chart.rangeLine.className = "range";
    chart.rangeLine.append(document.createElement("span"), clear);
    chart.legend = document.createElement("div");
    chart.legend.className = "legend";
    const plot = svg("svg", { role: "slider", "aria-label": label });
    chart.figures = buildFigures(chart);
    card.append(title, headline, detail, plot, chart.legend, chart.rangeLine, chart.figures);
    byId("charts").append(card);
  }
}

/** Load the model chosen in the menu. If that fails, say so and show no charts. */
async function loadModel() {
  const chosen = () => MODELS[byId("model").selectedIndex];
  const model = chosen();
  byId("run").textContent = `Loading the ${model.name} forecast…`;

  let loaded = null;
  try {
    loaded = await fetchForecast(model);
  } catch (error) {
    console.error(error);
  }
  // Someone may have picked another model while this one was loading.
  if (model !== chosen()) return;

  byId("forecast").hidden = !loaded;
  if (loaded) showForecast(loaded);
  else byId("run").textContent = `The ${model.name} forecast could not be loaded. Try refreshing the page.`;
}

buildPage();
loadModel();
byId("model").addEventListener("change", loadModel);
window.addEventListener("resize", () => {
  if (forecast) render();
});
