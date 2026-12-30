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

// The weekly charts cover the whole forecast at once. They work like the daily ones, but
// amounts add up to more.
const WEEK_CHARTS = CHARTS.map((chart) => ({
  ...chart,
  isWeekly: true,
  ...{
    low_f: { title: "Lowest temperature" },
    high_f: { title: "Highest temperature" },
    rain_in: {
      title: "Total rainfall",
      minimumRange: 1,
      keyStep: 0.1,
      thresholds: [0.01, 0.25, 0.5, 1, 2, 3, 4, 6],
    },
    snow_in: {
      title: "Total snowfall",
      minimumRange: 4,
      keyStep: 1,
      thresholds: [0.1, 1, 3, 6, 12, 18, 24, 36],
    },
  }[chart.key],
}));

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

const ALSO_LIKELY = 0.3; // the chance at which the less likely of rain and snow is shown for a day too
const GLIDE = 400; // milliseconds the curves take to move to another day
const OLD = 60 * 60 * 1000; // milliseconds until a page that is still open loads the forecast again
const RETRY = 2 * 60 * 1000; // milliseconds until it tries again if that fails

let forecast;
let selected = 0; // the day shown
let showsWeek = false; // whether the weekly charts are shown instead of a day's

/** What a chart has a curve for: every day, or just the week. */
const periodsOf = (chart) => (chart.isWeekly ? [forecast.week] : forecast.days);
/** Which of those it shows. */
const shownBy = (chart) => (chart.isWeekly ? 0 : selected);

// ---------- Distributions ----------

/** The members a chart uses on a day, and how much each counts. Only the blend has weights. */
function usedMembers(day, key) {
  const weights = day.weights?.[key] ?? day[key].map(() => 1);
  const isUsed = (_, i) => weights[i] > 0;
  return { values: day[key].filter(isUsed), weights: weights.filter(isUsed) };
}

/** Fit every day at once, so each chart's axes can cover all of them and hold still. */
function fitChart(chart) {
  const days = periodsOf(chart).map((day) => usedMembers(day, chart.key));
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
    mean: fit.mean,
    median: valueAtChance(fit, 0.5, lowest, highest),
    peak: peakOf(fit, lowest, highest),
  }));
  chart.from = Math.min(...chart.fits.map((fit) => valueAtChance(fit, 0.998, lowest - 20, highest)));
  chart.to = Math.max(...chart.fits.map((fit) => valueAtChance(fit, 0.002, lowest, highest + 20)));
  chart.peak = Math.max(...chart.fits.map((fit, i) => fit.density(chart.marks[i].peak)));
}

/** The chance shown when pointing at a value, and the words that go with it. */
function readOut(chart, fit, x) {
  const value = x.toFixed(chart.digits);
  if (chart.measurable) return [percent(fit.above(x)), `chance of ${value} in or more`];
  const share = chart.side === "warmer" ? fit.above(x) : 1 - fit.above(x);
  return [percent(share), `chance of ${value}°F or ${chart.side}`];
}

/** The chance of landing inside a range, and the words that go with it. */
function readRange(chart, fit, from, to) {
  const chance = percent(fit.above(from) - fit.above(to));
  const [low, high] = [from, to].map((value) => value.toFixed(chart.digits));
  return [chance, chart.measurable ? `chance of ${low} to ${high} in` : `chance of ${low}° to ${high}°F`];
}

// ---------- Drawing ----------

function svg(tag, attributes, text) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

function drawChart(chart, root, isNewDay) {
  cancelAnimationFrame(chart.frame);
  // In full screen the drawing is scaled up as a whole, so it is laid out for a smaller space.
  const width = root.clientWidth / chart.scale;
  const height = root.clientHeight / chart.scale;
  if (!width) return;

  if (chart.scale === 1) root.removeAttribute("viewBox");
  else root.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const { values } = usedMembers(periodsOf(chart)[shownBy(chart)], chart.key);
  const fit = chart.fits[shownBy(chart)];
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
    chart.shown = null;
    root.replaceChildren(...parts);
    root.onpointermove = root.onpointerdown = root.onkeydown = root.onkeyup = root.onfocus = null;
    root.removeAttribute("tabindex");
    return;
  }

  // The curve is a row of points about 2 pixels apart. Only their heights and the marks'
  // positions differ between days, because the axes stay the same.
  const count = Math.ceil((x(xTo) - x(start)) / 2) + 1;
  const spacing = (x(xTo) - x(start)) / (count - 1);
  const heights = Array.from({ length: count }, (_, i) => y(curve(start + ((xTo - start) * i) / (count - 1))));
  const area = svg("path", { class: "area" });
  const line = svg("path", { class: "curve" });
  const marks = marksFor(chart).map(({ key }) => svg("line", { y2: plot.bottom, class: `mark ${key}` }));
  const place = (positions) => {
    const top = positions
      .slice(0, count)
      .map((height, i) => `${(x(start) + i * spacing).toFixed(1)},${height.toFixed(1)}`)
      .join("L");
    line.setAttribute("d", `M${top}`);
    area.setAttribute("d", `M${x(start)},${plot.bottom}L${top}L${x(xTo)},${plot.bottom}Z`);
    marks.forEach((mark, i) => {
      const at = positions[count + i];
      const step = Math.max(0, Math.min(count - 1, (at - x(start)) / spacing));
      const [before, after] = [positions[Math.floor(step)], positions[Math.ceil(step)]];
      mark.setAttribute("x1", at);
      mark.setAttribute("x2", at);
      mark.setAttribute("y1", before + (after - before) * (step % 1));
    });
  };

  const members = svg("g", isNewDay ? { class: "arriving" } : {});
  for (const value of values) {
    if (value < start) continue;
    members.append(svg("line", { x1: x(value), x2: x(value), y1: plot.bottom, y2: plot.bottom - 8, class: "member" }));
  }

  root.replaceChildren(...parts, area, ...marks, line, members);
  const spots = marksFor(chart).map(({ key }) => x(chart.marks[shownBy(chart)][key]));
  glide(chart, [...heights, ...spots], place, isNewDay);
  addReader(chart, root, { fit, plot, x, y, xFrom, xTo, start, curve, areaPath });
}

/** Place a chart's curve and marks, moving them from where they were if only the day changed. */
function glide(chart, target, place, isNewDay) {
  const from = chart.shown;
  chart.shown = target;
  place(target);
  if (!isNewDay || from?.length !== target.length) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const started = performance.now();
  const step = (now) => {
    const passed = Math.max(0, Math.min(1, (now - started) / GLIDE));
    const share = 1 - (1 - passed) ** 3; // starts fast and settles gently
    chart.shown = target.map((end, i) => from[i] + (end - from[i]) * share);
    place(chart.shown);
    if (passed < 1) chart.frame = requestAnimationFrame(step);
  };
  chart.frame = requestAnimationFrame(step);
}

/**
 * Reads chances off a chart. Pointing at it, or using the arrow keys, gives the chance
 * at one value. Dragging, using two fingers, or holding Shift with the arrow keys gives
 * the chance of a range, until the mouse button, a finger or Shift is let go.
 */
function addReader(chart, root, view) {
  const { fit, plot, x, y, xFrom, xTo, start, curve, areaPath } = view;
  const hover = svg("g", {});
  root.append(hover);

  const { digits, keyStep } = chart;
  const snap = (value) => Number(Math.max(start, Math.min(xTo, value)).toFixed(digits));
  const middle = chart.measurable ? xTo / 4 : valueAtChance(fit, 0.5, xFrom, xTo);
  let position = snap(Math.round(middle / keyStep) * keyStep);

  const marker = (value) => [
    svg("line", { x1: x(value), x2: x(value), y1: plot.top, y2: plot.bottom, class: "crosshair" }),
    svg("circle", { cx: x(value), cy: y(curve(value)), r: 5, class: "dot" }),
  ];
  const announce = (words) => {
    root.setAttribute("aria-valuenow", position);
    root.setAttribute("aria-valuetext", words.join(" "));
    showTooltip(root, { x: x(position) * chart.scale, y: y(curve(position)) * chart.scale }, ...words);
  };

  const showPoint = () => {
    // Shade the side the words describe: "or colder" is to the left, and "or warmer" and
    // "or more" are to the right.
    const ends = chart.side === "colder" ? [start, position] : [position, xTo];
    hover.replaceChildren(svg("path", { d: areaPath(...ends), class: "shaded" }), ...marker(position));
    announce(readOut(chart, fit, position));
  };
  const showRange = (anchor) => {
    if (anchor === position) return showPoint();
    const [from, to] = [Math.min(anchor, position), Math.max(anchor, position)];
    // Under a density curve the chance is the shaded area. On an "at least" curve it is
    // the drop between the two ends, so a plain band is shaded instead.
    const band = `M${x(from)},${plot.top}H${x(to)}V${plot.bottom}H${x(from)}Z`;
    const shape = svg("path", { d: chart.measurable ? band : areaPath(from, to), class: "shaded" });
    hover.replaceChildren(shape, ...marker(from), ...marker(to));
    announce(readRange(chart, fit, from, to));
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

  const valueAt = (event) => {
    const at = (event.clientX - root.getBoundingClientRect().left) / chart.scale;
    return snap(xFrom + ((at - plot.left) / (plot.right - plot.left)) * (xTo - xFrom));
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
      };
    }
    root.setPointerCapture(event.pointerId);
    position = valueAt(event);
    if (press.second === null) showPoint();
    else showRange(press.anchor);
  };
  root.onpointermove = (event) => {
    const value = valueAt(event);
    if (!press) {
      position = value;
      showPoint();
      return;
    }
    if (!isPressing(event)) return;
    // The first finger holds the start of the range, and the other pointer the end.
    if (press.touch && event.pointerId === press.first) press.anchor = value;
    if (press.done) return;

    // A few pixels of movement separate a drag from an unsteady click.
    if (Math.abs(event.clientX - press.clientX) > 4) press.moved = true;
    if (press.second === null || event.pointerId === press.second) position = value;

    const selecting = press.touch ? press.second !== null : press.moved;
    if (selecting) showRange(press.anchor);
    else showPoint();
  };
  root.onpointerup = (event) => {
    if (!press || !isPressing(event)) return;
    if (press.second !== null) {
      // One of two fingers lifted. The other one does nothing until it gets company again.
      if (event.pointerId === press.first) {
        press.first = press.second;
        press.anchor = position;
      }
      press.second = null;
      press.done = true;
      hide();
      return;
    }
    // A mouse is still pointing at a value. If it is outside the chart, `onpointerleave` follows.
    if (press.touch) hide();
    else showPoint();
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
    press = null;
    hide();
  };
  root.onpointerleave = hide;

  let keyAnchor = null;
  const leave = () => {
    keyAnchor = null;
    hide();
  };
  root.onblur = leave;
  root.onfocus = () => {
    if (root.matches(":focus-visible")) showPoint();
  };
  root.onkeydown = (event) => {
    if (event.key === "Escape") return leave();
    const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    keyAnchor = event.shiftKey ? (keyAnchor ?? position) : null;
    position = snap((Math.round(position / keyStep) + direction) * keyStep);
    if (keyAnchor === null) showPoint();
    else showRange(keyAnchor);
  };
  root.onkeyup = (event) => {
    if (event.key !== "Shift" || keyAnchor === null) return;
    keyAnchor = null;
    showPoint();
  };
}

/** The legend for the vertical lines, with their values. */
function showMarks(chart) {
  const marks = chart.marks[shownBy(chart)];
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
    cells[i].classList.toggle("zero", figure === "0%");
  });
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
  if (chart.measurable) return [percent(fit.chance), `Chance of measurable ${chart.noun}.`];
  return [`${Math.round(valueAtChance(fit, 0.5, chart.from, chart.to))}°F`, ""];
}

function formatDate(date, options) {
  return new Date(`${date}T12:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...options });
}

/** Today's date in Hood River, wherever the visitor is, written like the dates in the forecast. */
const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: TOWN.timeZone });

const weekday = (date) => (date === today() ? "Today" : formatDate(date, { weekday: "short" }));

const ICONS = {
  rain: [["M12 2.5c4 4.7 6.8 8.3 6.8 12a6.8 6.8 0 0 1-13.6 0c0-3.7 2.8-7.3 6.8-12z"]],
  // One arm and its opposite, drawn three times to make six.
  snow: [0, 60, 120].map((angle) => ["M12 2v20M9 4l3 3 3-3M9 20l3-3 3 3", `rotate(${angle} 12 12)`]),
  enlarge: [["M15 4h5v5M9 20H4v-5M20 4l-6 6M4 20l6-6"]],
  shrink: [["M4 14h6v6M20 10h-6V4M14 10l6-6M10 14l-6 6"]],
  previous: [["M15 5l-7 7 7 7"]],
  next: [["M9 5l7 7-7 7"]],
};

function icon(name, isUnlikely) {
  const names = `icon ${name}${isUnlikely ? " none" : ""}`;
  const image = svg("svg", { viewBox: "0 0 24 24", class: names, "aria-hidden": true });
  image.append(...ICONS[name].map(([d, transform]) => svg("path", { d, ...(transform && { transform }) })));
  return image;
}

/**
 * Whichever of rain and snow is more likely on a day, then the other if it is reasonably
 * likely too. If they tie, the one with more water comes first.
 */
function likelyTypes(i) {
  const [rain, snow] = CHARTS.filter((chart) => chart.measurable);
  const difference = snow.fits[i].chance - rain.fits[i].chance;
  const water = (snow.marks[i]?.mean ?? 0) / SNOW_RATIO - (rain.marks[i]?.mean ?? 0);
  const [first, second] = (difference || water) > 0 ? [snow, rain] : [rain, snow];
  return second.fits[i].chance >= ALSO_LIKELY ? [first, second] : [first];
}

/** The button for a day, with the same numbers as that day's charts. */
function buildDay(day, i) {
  const [low, high] = CHARTS.map((chart) => describe(chart, chart.fits[i])[0]);
  const types = likelyTypes(i).map((chart) => ({ noun: chart.noun, chance: describe(chart, chart.fits[i])[0] }));

  const part = (tag, name, ...content) => {
    const element = document.createElement(tag);
    if (name) element.className = name;
    element.append(...content);
    return element;
  };
  const date = part("span", "date", part("span", "month", formatDate(day.date, { month: "short" }), " "));
  date.append(formatDate(day.date, { day: "numeric" }));
  const button = part(
    "button",
    "",
    part("span", "when", weekday(day.date), " ", date),
    part("strong", "", high.replace("F", "")),
    part("span", "low", low.replace("F", "")),
    ...types.map(({ noun, chance }) => part("span", "wet", icon(noun, chance === "0%"), chance))
  );
  button.type = "button";
  button.setAttribute(
    "aria-label",
    (day.date === today() ? "Today, " : "") +
      `${formatDate(day.date, { weekday: "long", month: "long", day: "numeric" })}: ` +
      [`high ${high}`, `low ${low}`, ...types.map(({ noun, chance }) => `${chance} chance of ${noun}`)].join(", ")
  );
  button.addEventListener("click", () => selectDay(i));
  return button;
}

function selectDay(i) {
  if (i === selected || !forecast.days[i]) return;
  selected = i;
  render(true);
}

/**
 * Switch between the charts for one day and the ones for the whole week. They are drawn when
 * their new size is noticed (`resized` in `buildPage`).
 */
function showView(weekly) {
  showsWeek = weekly;
  byId("daily").hidden = weekly;
  byId("weekly").hidden = !weekly;
  byId("period").hidden = !weekly;
  byId("show-daily").setAttribute("aria-pressed", !weekly);
  byId("show-weekly").setAttribute("aria-pressed", weekly);
}

/** The first and last date of the forecast. */
function describePeriod(month) {
  const ends = [forecast.days[0], forecast.days.at(-1)];
  return ends.map(({ date }) => formatDate(date, { month, day: "numeric" })).join(" to ");
}

/** Show the selected day or the week. When only the day changed, the curves move to their new shape. */
function render(isNewDay = false) {
  const charts = showsWeek ? WEEK_CHARTS : CHARTS;
  if (!charts[0].fits) {
    charts.forEach(fitChart);
    if (!showsWeek) byId("days").replaceChildren(...forecast.days.map(buildDay));
  }
  const day = forecast.days[selected];
  const scale = Math.max(1, Math.min(2, innerWidth / 900, innerHeight / 620)); // for full screen
  document.documentElement.style.setProperty("--scale", fullCard() ? scale : 1);
  hideTooltip();

  [...byId("days").children].forEach((button, i) => {
    button.setAttribute("aria-pressed", i === selected);
  });

  byId("period").textContent = describePeriod("short");
  for (const chart of charts) {
    const { card } = chart;
    const fit = chart.fits[shownBy(chart)];
    const [headline, detail] = describe(chart, fit);
    card.querySelector(".headline").textContent = headline;
    card.querySelector(".detail").textContent = detail;
    card.querySelector(".stepper span").textContent = showsWeek
      ? describePeriod("short")
      : `${weekday(day.date)}, ${formatDate(day.date, { month: "short", day: "numeric" })}`;
    if (!showsWeek) {
      const [previous, next] = card.querySelectorAll(".stepper button");
      previous.disabled = selected === 0;
      next.disabled = selected === forecast.days.length - 1;
    }
    chart.scale = card === fullCard() ? scale : 1;
    showMarks(chart);
    showFigures(chart, fit);
    drawChart(chart, card.querySelector(".plot"), isNewDay);
  }

  byId("table-day").textContent = showsWeek
    ? describePeriod("long")
    : formatDate(day.date, { weekday: "long", month: "long", day: "numeric" });
  const values = showsWeek ? forecast.week : day;
  byId("members").replaceChildren(
    ...forecast.members.map((member, i) => {
      const row = document.createElement("tr");
      const name = document.createElement("th");
      name.scope = "row";
      name.textContent = member;
      row.append(name);
      for (const { key, digits } of CHARTS) row.insertCell().textContent = values[key][i]?.toFixed(digits) ?? "–";
      return row;
    })
  );
}

// ---------- Full screen ----------

const fullCard = () => document.querySelector(".card.full");
let scrolled = 0; // where the page was before a card filled the screen

/** Let one card fill the screen, or with no card, go back to the page. */
function setFullScreen(card) {
  const changed = card ?? fullCard();
  if (!changed) return;
  if (!card && document.fullscreenElement) {
    document.exitFullscreen(); // the card follows once the window has its old size back
    return;
  }
  if (card) scrolled = scrollY;
  changed.classList.toggle("full", !!card);
  nameFullButton(changed);

  // Nothing behind the card can be reached, except the credit, which stays visible on top.
  for (let part = changed; part !== document.body; part = part.parentElement) {
    for (const other of part.parentElement.children) {
      if (other !== part && other.id !== "credit" && other.id !== "tooltip") other.inert = !!card;
    }
  }
  render();

  if (card) {
    // The whole page goes full screen rather than the card, so that the tooltip still shows.
    // iPhones don't allow it, and there the card fills the browser window instead.
    document.documentElement
      .requestFullscreen?.()
      .then(() => fullCard() || document.exitFullscreen())
      .catch(() => {});
  } else {
    scrollTo(0, scrolled);
  }
}

function nameFullButton(card) {
  const button = card.querySelector(".full-button");
  const title = card.querySelector("h2").textContent;
  button.title = card === fullCard() ? "Exit full screen" : "Full screen";
  button.setAttribute("aria-label", card === fullCard() ? "Exit full screen" : `Show ${title} full screen`);
}

// ---------- Loading ----------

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

/** Say which run the forecast is from: briefly at the top of the page, and in full in the notes. */
function showRun(runs) {
  const { parts } = forecast;
  const starts = (parts ?? [forecast]).map((part) => runs[part.model]).filter(Boolean);
  const run = starts.length ? new Date(Math.max(...starts)) : null;
  const runTime = (options) => run.toLocaleString("en-US", { timeZone: TOWN.timeZone, hour: "numeric", ...options });

  const about = [];
  if (!parts) about.push(`Model elev ${forecast.elevation.toLocaleString("en-US")} ft`);
  else if (parts.length < MODELS[0].parts.length) about.push(`${parts.length} of ${MODELS[0].parts.length} models`);
  if (run) about.push(`Run from ${runTime({ weekday: "short" })}`);
  byId("run").textContent = about.join(" · ");
  byId("run-details").textContent = run
    ? `The ${parts ? "newest run in the blend" : "run shown"} started ` +
      `${runTime({ weekday: "short", month: "short", day: "numeric", timeZoneName: "short" })} ` +
      `(${run.toISOString().slice(11, 13)}Z). `
    : "";
}

/** Put a newly loaded forecast on the page, staying on the same date if it has it. */
function showForecast(loaded) {
  const date = forecast?.days[selected].date;
  forecast = loaded;
  forecast.week = summarizeWeek(forecast.days);
  selected = Math.max(0, forecast.days.findIndex((day) => day.date === date));
  const { model, members, parts } = forecast;
  const names = new Intl.ListFormat("en-GB").format((parts ?? [forecast]).map((part) => part.model));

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

  for (const chart of [...CHARTS, ...WEEK_CHARTS]) chart.fits = null; // fitted when they are shown
  render();
}

/** The parts of the page that stay the same whichever model is shown. */
function buildPage() {
  // Phones can report a turn of the screen before the page has its new size.
  const resized = new ResizeObserver(() => {
    if (forecast) render();
  });
  byId("subtitle").append(` at ${TOWN.elevation} ft`);
  byId("model").append(...MODELS.map(({ name, label }) => new Option(label ?? name)));
  byId("all-snow").textContent = ALL_SNOW;
  byId("all-rain").textContent = ALL_RAIN;
  byId("snow-ratio").textContent = SNOW_RATIO;
  byId("also-likely").textContent = percent(ALSO_LIKELY);

  // Blank days and cards hold the page's shape until the first forecast arrives.
  byId("days").append(...Array.from({ length: DAYS }, () => document.createElement("span")));
  byId("forecast").classList.add("loading");
  byId("forecast").hidden = false;

  byId("charts").append(...CHARTS.map(buildCard));
  byId("week-charts").append(...WEEK_CHARTS.map(buildCard));
  for (const space of document.querySelectorAll(".plot-space")) resized.observe(space);
  byId("show-daily").addEventListener("click", () => showView(false));
  byId("show-weekly").addEventListener("click", () => showView(true));
}

/** The card for a chart, which `render` fills in. */
function buildCard(chart) {
  const card = document.createElement("section");
  card.className = "card";
  card.dataset.key = chart.key;
  const title = document.createElement("h2");
  title.textContent = chart.title;
  const top = document.createElement("div");
  top.className = "top";
  top.append(title, buildStepper(chart));
  const headline = document.createElement("p");
  headline.className = "headline";
  const detail = document.createElement("p");
  detail.className = "detail";
  if (chart.measurable) detail.textContent = `Chance of measurable ${chart.noun}.`;
  const label =
    `${chart.title} distribution. Use the arrow keys to read the chance at each value, ` +
    `and hold Shift to select a range.`;
  const plot = svg("svg", { class: "plot", role: "slider", "aria-label": label });
  const space = document.createElement("div");
  space.className = "plot-space";
  space.append(plot);
  const full = document.createElement("button");
  full.type = "button";
  full.className = "full-button";
  full.append(icon("enlarge"), icon("shrink"));
  full.addEventListener("click", () => setFullScreen(card === fullCard() ? null : card));
  chart.card = card;
  chart.legend = document.createElement("div");
  chart.legend.className = "legend";
  chart.figures = buildFigures(chart);
  card.append(top, headline, detail, space, chart.legend, chart.figures, full);
  nameFullButton(card);
  return card;
}

/** The date in full screen, with an arrow on each side for changing days, or just the dates of the week. */
function buildStepper({ isWeekly }) {
  const arrow = (name, label, step) => {
    const button = document.createElement("button");
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.append(icon(name));
    button.addEventListener("click", () => selectDay(selected + step));
    return button;
  };
  const date = document.createElement("span");
  date.setAttribute("aria-live", "polite");
  const stepper = document.createElement("div");
  stepper.className = "stepper";
  if (isWeekly) stepper.append(date);
  else stepper.append(arrow("previous", "Previous day", -1), date, arrow("next", "Next day", 1));
  return stepper;
}

let loads = 0; // numbers the loads, because only the newest one counts
let isLoading = false;
const latest = { tried: 0, loaded: 0, date: "" }; // the last try, and when and on what date one worked

/**
 * Load the model chosen in the menu. If that fails, say so and show no charts. A refresh
 * happens quietly, and leaves the page as it is if it fails.
 */
async function loadModel(isRefresh = false) {
  const load = ++loads;
  const model = MODELS[byId("model").selectedIndex];
  isLoading = true;
  if (!isRefresh) byId("run").textContent = `Loading the ${model.name} forecast…`;

  // Browsers send only six requests at a time to Open-Meteo, so the run times come last,
  // and the charts don't wait for them.
  const forecasting = fetchForecast(model);
  const timing = fetchRuns(model);
  let loaded = null;
  try {
    loaded = await forecasting;
  } catch (error) {
    console.error(error);
  }
  // Someone may have picked another model while this one was loading.
  if (load !== loads) return;

  isLoading = false;
  latest.tried = Date.now();
  if (loaded) Object.assign(latest, { loaded: Date.now(), date: today() });
  if (!loaded && isRefresh) return;

  if (!loaded) setFullScreen(null);
  byId("forecast").classList.remove("loading");
  byId("forecast").hidden = !loaded;
  if (!loaded) {
    latest.loaded = 0;
    byId("run").textContent = `The ${model.name} forecast could not be loaded. Try refreshing the page.`;
    return;
  }
  showForecast(loaded);
  if (!isRefresh) showRun({});
  const runs = await timing;
  if (load === loads) showRun(runs);
}

/** Load the forecast again if it is over an hour old or from an earlier date, or if it failed to load. */
function refreshIfOld() {
  const isBusy = document.hidden || isLoading || !byId("tooltip").hidden;
  const isOld = Date.now() - latest.loaded > OLD || latest.date !== today();
  if (isBusy || !isOld || Date.now() - latest.tried < RETRY) return;
  answers.clear();
  loadModel(true);
}

buildPage();
loadModel();
byId("model").addEventListener("change", () => loadModel());
document.addEventListener("visibilitychange", refreshIfOld); // coming back to the page
window.addEventListener("pageshow", refreshIfOld); // coming back to it with the back button
setInterval(refreshIfOld, 60 * 1000);
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) setFullScreen(null);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !event.defaultPrevented) setFullScreen(null);
});
window.addEventListener("resize", () => {
  if (forecast) render();
});
