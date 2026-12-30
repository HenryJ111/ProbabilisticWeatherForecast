"use strict";

// The Timeline view: every member's line through the whole forecast. The shading behind the
// lines is darkest where most members are at that time, and follows the same smoothed
// distributions as the other views, worked out for every hour.

// `key` is the name of the hourly values in the forecast. `daily` is the matching list of
// amounts per day, which the hours of the next days are added to. `every` is the hours between
// the points drawn: the models have rain and snow in steps of 3 hours or more.
const TIME_CHARTS = [
  { key: "temp_f", title: "Temperature", digits: 1, every: 1, steps: [1, 2, 5, 10, 20] },
  {
    key: "rain_in",
    title: "Cumulative rainfall",
    noun: "rain",
    measurable: 0.01,
    minimumRange: 0.5,
    digits: 2,
    every: 3,
    steps: [0.1, 0.25, 0.5, 1, 2, 5],
  },
  {
    key: "snow_in",
    title: "Cumulative snowfall",
    noun: "snow",
    measurable: 0.1,
    minimumRange: 2,
    digits: 1,
    every: 3,
    steps: [0.5, 1, 2, 5, 10, 20],
  },
].map((chart) => ({ ...chart, isTimeline: true }));

const SHADE_ROWS = 64; // how finely the shading is worked out from top to bottom
const KEY_HOURS = 3; // how far the arrow keys move

// ---------- Values ----------

/** Each member's values for every hour, from the first midnight to the last. Missing ones are null. */
function traceMembers({ key, measurable }) {
  return forecast.members.map((_, i) => {
    let before = 0; // the rain or snow of the days before
    return forecast.days.flatMap((day, d) => {
      const hours = before === null ? null : day.hours[key][i];
      const values = Array.from({ length: 25 }, (_, hour) => (hours ? before + hours[hour] : null));
      if (measurable) before = hours ? before + day[key][i] : null;
      return d ? values.slice(1) : values; // a day starts at the midnight the last one ended with
    });
  });
}

/** Work out the lines, the axis that fits them all, the shading and the median. */
function fitTimeline(chart) {
  chart.traces = traceMembers(chart);
  chart.hours = chart.traces[0].length - 1;
  chart.fits = []; // one per hour, see `fitAt`
  chart.lines = chart.traces.filter((_, i) => forecast.days.some((day) => (day.weights?.[chart.key][i] ?? 1) > 0));

  const known = chart.lines.map((line) => line.filter((value) => value !== null));
  const lowest = chart.measurable ? 0 : Math.min(...known.map((line) => Math.min(...line)));
  const highest = Math.max(...known.map((line) => Math.max(...line)));
  chart.isDry = highest < chart.measurable;
  chart.bounds = chart.measurable ? [0, highest * 3] : [lowest - 20, highest + 20];
  const top = Math.max(highest, chart.minimumRange ?? highest);
  chart.step = chart.steps.find((s) => (top - lowest) / s <= 7) ?? chart.steps.at(-1);
  chart.from = Math.floor(lowest / chart.step + 1e-9) * chart.step;
  chart.to = Math.ceil(top / chart.step - 1e-9) * chart.step;

  // The chance of being above each of a row of values, from the bottom of the chart to the top,
  // gives both the shading and the median line.
  const size = (chart.to - chart.from) / SHADE_ROWS;
  const chances = Array.from({ length: chart.hours / chart.every + 1 }, (_, i) => {
    const fit = fitAt(chart, i * chart.every);
    const above = Array(SHADE_ROWS + 1).fill(0);
    for (let row = 0; row <= SHADE_ROWS; row++) {
      above[row] = fit.above(chart.from + row * size);
      if (above[row] < 0.0001) break; // nothing to see further up
    }
    return above;
  });
  chart.medians = chances.map((above, i) => {
    const row = above.findIndex((chance) => chance < 0.5);
    if (row === 0) return chart.from; // most members are still dry
    const edge = chart.from + row * size;
    return valueAtChance(fitAt(chart, i * chart.every), 0.5, edge - size, edge);
  });
  chart.shading = shade(chances, chart.measurable);
}

/** The distribution at an hour, from the members that reach it. */
function fitAt(chart, hour) {
  if (!chart.fits[hour]) {
    const day = forecast.days[Math.max(0, Math.ceil(hour / 24) - 1)];
    const values = chart.traces.map((trace) => trace[hour]);
    const weights = day.weights?.[chart.key] ?? values.map(() => 1);
    const isUsed = (_, i) => weights[i] > 0 && values[i] !== null;
    const used = { values: values.filter(isUsed), weights: weights.filter(isUsed) };
    chart.fits[hour] = chart.measurable ? fitAmount(used, chart.measurable) : fitTemperature(used);
  }
  return chart.fits[hour];
}

/** The median at an hour, as exact as the other numbers on the page. */
const medianAt = (chart, hour) => valueAtChance(fitAt(chart, hour), 0.5, ...chart.bounds);

/**
 * A small picture of how dense the members are, for the chart to stretch. Each
 * column is a time, and is strongest where the members are the densest at that time.
 */
function shade(chances, isAmount) {
  const columns = chances.map((above) => {
    // Dry members belong to the lowest row.
    const shares = above.slice(1).map((share, row) => (isAmount && !row ? 1 : above[row]) - share);
    const most = Math.max(...shares);
    return shares.map((share) => (share / most) ** 0.7); // brings out the thinner parts
  });
  const canvas = document.createElement("canvas");
  canvas.width = columns.length;
  canvas.height = SHADE_ROWS;
  const context = canvas.getContext("2d");
  const image = context.createImageData(canvas.width, canvas.height);
  columns.forEach((column, i) => {
    column.forEach((strength, row) => {
      const at = 4 * ((SHADE_ROWS - 1 - row) * canvas.width + i);
      image.data.fill(255, at, at + 3);
      image.data[at + 3] = 255 * strength;
    });
  });
  context.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

// ---------- Words ----------

const amount = (chart, value) => `${value.toFixed(chart.digits)}${chart.measurable ? " in" : "°F"}`;

/** The time and day a number of hours after the first midnight, such as "3 PM Thu". */
function timeAt(hour) {
  const time = new Date(Date.parse(`${forecast.days[0].date}T00:00Z`) + hour * 60 * 60 * 1000);
  const clock = time.toLocaleTimeString("en-US", { timeZone: "UTC", hour: "numeric" });
  return `${clock} ${weekday(time.toISOString().slice(0, 10)).replace("Today", "today")}`;
}

/** The large number on a card and the words under it. */
function describeTimeline(chart) {
  if (!chart.measurable) {
    const [low, high] = WEEK_CHARTS.map((week) => describe(week, fitted(week).fits[0])[0]);
    return [`${low.replace("F", "")} to ${high}`, "Median lowest low and highest high of the week."];
  }
  const { date } = forecast.days.at(-1);
  const end = formatDate(date, { month: "short", day: "numeric" });
  return [amount(chart, medianAt(chart, chart.hours)), `Median total by the end of ${end}.`];
}

/** Each day's median high and low, or the median total when it ends. */
function showTimelineFigures(chart) {
  const rows = chart.measurable
    ? [forecast.days.map((_, i) => `${medianAt(chart, 24 * (i + 1)).toFixed(chart.digits)}"`)]
    : [CHARTS[1], CHARTS[0]].map((daily) => fitted(daily).fits.map((fit) => describe(daily, fit)[0].replace("F", "")));
  fillTimelineTable(chart, forecast.days.map((day) => weekday(day.date)), rows);
}

/** The table under a chart, with a column for each day. */
function fillTimelineTable(chart, headings, rows) {
  const table = chart.figures;
  table.replaceChildren();
  table.createCaption().textContent = chart.measurable
    ? "Median total by the end of each day"
    : "Median high and low of each day";
  const top = table.createTHead().insertRow();
  for (const heading of headings) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = heading;
    top.append(cell);
  }
  const body = table.createTBody();
  for (const figures of rows) {
    const row = body.insertRow();
    for (const figure of figures) {
      const cell = row.insertCell();
      cell.textContent = figure;
      cell.classList.toggle("zero", chart.measurable > 0 && parseFloat(figure) === 0);
    }
  }
}

function showTimelineLegend(chart) {
  const items = [
    ["median", "Median"],
    ["line", "One member"],
    ["shade", "Most members"],
  ];
  chart.legend.replaceChildren(
    ...items.map(([key, name]) => {
      const item = document.createElement("span");
      const sample = document.createElement("i");
      sample.className = key;
      item.append(sample, name);
      return item;
    })
  );
}

// ---------- Drawing ----------

function drawTimeline(chart, root) {
  const size = layOut(chart, root);
  if (!size) return;
  const { width, height } = size;
  const plot = { left: 36, right: width - 14, top: 12, bottom: height - 24 };
  const { hours, every } = chart;
  const x = (hour) => plot.left + (hour / hours) * (plot.right - plot.left);
  const y = (value) => plot.bottom - ((value - chart.from) / (chart.to - chart.from)) * (plot.bottom - plot.top);

  const parts = [];
  const decimals = (String(chart.step).split(".")[1] ?? "").length;
  for (let i = 0; chart.from + i * chart.step <= chart.to + 1e-9; i++) {
    const value = chart.from + i * chart.step;
    const label = `${value.toFixed(decimals)}${chart.measurable ? '"' : "°"}`;
    parts.push(
      svg("line", { x1: plot.left, x2: plot.right, y1: y(value), y2: y(value), class: i ? "grid" : "axis" }),
      svg("text", { x: plot.left - 6, y: y(value) + 4, "text-anchor": "end" }, label)
    );
  }
  const space = x(24) - x(0);
  forecast.days.forEach(({ date }, i) => {
    if (i) parts.push(svg("line", { x1: x(24 * i), x2: x(24 * i), y1: plot.top, y2: plot.bottom, class: "grid" }));
    const names = [space > 32 && weekday(date), (space > 56 || space <= 32) && formatDate(date, { day: "numeric" })];
    const label = names.filter(Boolean).join(" ");
    parts.push(svg("text", { x: x(24 * i + 12), y: height - 6, "text-anchor": "middle" }, label));
  });

  if (chart.isDry) {
    showEmpty(chart, root, parts, plot);
    return;
  }

  // The shading is a mask, so that its color can follow the page's light and dark mode.
  const box = { x: plot.left, y: plot.top, width: plot.right - plot.left, height: plot.bottom - plot.top };
  const mask = svg("mask", { id: `shading-${chart.key}`, maskUnits: "userSpaceOnUse", ...box });
  const stretched = { x: x(-every / 2), y: box.y, width: x(hours + every) - x(0), height: box.height };
  mask.append(svg("image", { href: chart.shading, preserveAspectRatio: "none", ...stretched }));
  const shading = svg("rect", { ...box, class: "shading", mask: `url(#${mask.id})` });

  const round = (position) => Math.round(position * 10) / 10;
  const path = (values, apart) => {
    let points = "";
    for (let hour = 0; hour <= hours; hour += apart) {
      const value = values[hour];
      if (value !== null) points += `${points ? "L" : "M"}${round(x(hour))},${round(y(value))}`;
    }
    return points;
  };
  const apart = Math.max(every, Math.ceil(2 / (x(1) - x(0)))); // narrow screens can't show every hour
  const lines = svg("g", { class: "lines" });
  lines.append(...chart.lines.map((values) => svg("path", { d: path(values, apart) })));
  const medians = Array.from({ length: hours + 1 }, (_, hour) => chart.medians[hour / every]);

  root.replaceChildren(
    mask,
    ...parts,
    shading,
    lines,
    svg("path", { d: path(medians, every), class: "trend" })
  );
  addTimeReader(chart, root, { plot, x, y, hours });
}

/** Pointing at a chart, or using the arrow keys, gives the median and the likely range at that time. */
function addTimeReader(chart, root, { plot, x, y, hours }) {
  const hover = svg("g", {});
  root.append(hover);
  let position = Math.min(hours, chart.hour ?? 12);

  const read = () => {
    const [low, high] = [0.9, 0.1].map((chance) => valueAtChance(fitAt(chart, position), chance, ...chart.bounds));
    const median = medianAt(chart, position);
    const when = `${chart.measurable ? "median total by" : "median at"} ${timeAt(position)}`;
    const from = `${low.toFixed(chart.digits)}${chart.measurable ? "" : "°"}`;
    return {
      low,
      high,
      median,
      words: [amount(chart, median), `${when}\n80% range: ${from} to ${amount(chart, high)}`],
    };
  };
  const describePosition = ({ words }) => {
    root.setAttribute("aria-valuenow", position);
    root.setAttribute("aria-valuetext", words.join(" ").replace("\n", ", "));
  };
  const show = () => {
    const now = read();
    chart.hour = position;
    const at = x(position);
    const inside = (value) => Math.max(plot.top, Math.min(plot.bottom, y(value)));
    hover.replaceChildren(
      svg("line", { x1: at, x2: at, y1: plot.top, y2: plot.bottom, class: "crosshair" }),
      svg("line", { x1: at, x2: at, y1: inside(now.low), y2: inside(now.high), class: "likely" }),
      svg("circle", { cx: at, cy: y(now.median), r: 5, class: "dot" })
    );
    describePosition(now);
    showTooltip(root, { x: at * chart.scale, y: inside(now.high) * chart.scale }, ...now.words);
  };
  const hide = () => {
    hover.replaceChildren();
    hideTooltip();
  };

  root.setAttribute("tabindex", 0);
  root.setAttribute("aria-valuemin", 0);
  root.setAttribute("aria-valuemax", hours);
  describePosition(read());

  root.onpointerdown = root.onpointermove = (event) => {
    if (event.type === "pointerdown") root.setPointerCapture(event.pointerId);
    const at = (event.clientX - root.getBoundingClientRect().left) / chart.scale;
    position = Math.round(Math.max(0, Math.min(1, (at - plot.left) / (plot.right - plot.left))) * hours);
    show();
  };
  root.onpointerup = (event) => {
    if (event.pointerType === "touch") hide();
  };
  // A finger held still would open a menu.
  root.oncontextmenu = (event) => {
    if (event.pointerType === "touch") event.preventDefault();
  };
  root.onpointercancel = root.onpointerleave = root.onblur = hide;
  root.onfocus = () => {
    if (root.matches(":focus-visible")) show();
  };
  root.onkeydown = (event) => {
    if (event.key === "Escape") return hide();
    const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    position = Math.max(0, Math.min(hours, (Math.round(position / KEY_HOURS) + direction) * KEY_HOURS));
    show();
  };
}
