"use strict";

// Gets a model's ensemble from Open-Meteo and turns it into daily values for town.

// The choices in the model menu, first one shown first. `id` is Open-Meteo's name for the
// ensemble, and `updates` is its name in the list of run times where that differs.
// `terrain` is the height of the model's ground in meters, given only where Open-Meteo
// has it wrong: it uses the terrain of other models for GEFS and GEM.
const MODELS = [
  {
    name: "Blend",
    label: "Model Blend Forecast", // shown in the menu instead of the name
    // `temperature` and `water` (rain and snow) are each model's share of the blend.
    // `low_f` and `high_f` cancel its usual error at Hood River's airport. AGENTS.md says
    // how they were chosen.
    parts: [
      { model: "ECMWF AI", temperature: 0.65, water: 0.25, low_f: -2.0, high_f: 0.4 },
      { model: "ECMWF", temperature: 0.2, water: 0.25, low_f: -1.9, high_f: 1.4 },
      { model: "ICON", temperature: 0.15, water: 0, low_f: -4.6, high_f: -0.4 },
      { model: "GEFS", temperature: 0, water: 0.25 },
      { model: "GEM", temperature: 0, water: 0.25 },
    ],
  },
  { name: "GEFS", id: "ncep_gefs025", hasControl: true, terrain: 607 },
  { name: "ECMWF", id: "ecmwf_ifs025_ensemble", hasControl: true },
  { name: "ECMWF AI", id: "ecmwf_aifs025_ensemble", hasControl: true },
  { name: "ICON", id: "dwd_icon_global_eps", updates: "dwd_icon_eps", hasControl: false },
  { name: "GEM", id: "cmc_gem_geps", hasControl: true, terrain: 820 },
];

// The forecast is for this height in feet. Downtown is lower, near 160 ft.
const TOWN = { latitude: 45.7054, longitude: -121.5215, elevation: 550, timeZone: "America/Los_Angeles" };
const DAYS = 8; // today and the week after it

// How much colder it usually is higher up: 6.5°C per km, in °F per foot.
const COOLING_PER_FOOT = (6.5 * 1.8) / 3280.84;

// What the model has as snow is all snow at or below the first temperature (°F), all rain
// at or above the second, and a mix in between. Rain and snow are about equally common
// near 34°F (Jennings et al. 2018, https://doi.org/10.1038/s41467-018-03629-7).
const ALL_SNOW = 32;
const ALL_RAIN = 36;
const SNOW_RATIO = 10; // inches of snow per inch of water

// The first inches of each day's snow, which are left out. Light snow tends to melt as it
// lands or before anyone measures it, so counting it made snowy days look far too likely.
const LOST_SNOW = 0.2;

// When the blend's corrections for lows and highs apply in full. In between, the hourly
// temperatures get a mix of the two.
const USUAL_LOW = 7; // AM
const USUAL_HIGH = 14; // 2 PM

const API = "https://ensemble-api.open-meteo.com";
const HOURLY = ["temperature_2m", "precipitation", "snowfall"];
const EXTREMES = ["temperature_2m_max", "temperature_2m_min"];

// Answers are kept for 10 minutes, because switching between models would otherwise use
// up Open-Meteo's free limit quickly.
const KEEP = 10 * 60 * 1000;
const answers = new Map();

function fetchJson(url) {
  const kept = answers.get(url);
  if (kept && Date.now() - kept.time < KEEP) return kept.answer;

  const request = async () => {
    const response = await fetch(url, { cache: "no-cache" }); // browsers may otherwise reuse an old run time
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
    return response.json();
  };
  const answer = request();
  answers.set(url, { answer, time: Date.now() });
  answer.catch(() => answers.delete(url));
  return answer;
}

/** Get the forecast for a choice in the menu, with one value per member for each day and variable. */
function fetchForecast(choice) {
  return choice.parts ? fetchBlend(choice) : fetchModel(choice, [...HOURLY, ...EXTREMES]);
}

/**
 * When the newest run of each model behind a choice in the menu started, and when Open-Meteo
 * had it ready, by model name. Models whose times can't be loaded are left out.
 */
async function fetchRuns(choice) {
  const models = choice.parts ? choice.parts.map((part) => findModel(part.model)) : [choice];
  const runs = {};
  await Promise.allSettled(
    models.map(async ({ name, id, updates }) => {
      const times = await fetchJson(`${API}/data/${updates ?? id}/static/meta.json`);
      runs[name] = {
        started: new Date(times.last_run_initialisation_time * 1000),
        arrived: new Date(times.last_run_availability_time * 1000),
      };
    })
  );
  return runs;
}

const findModel = (name) => MODELS.find((model) => model.name === name);

async function fetchModel(model, hourly) {
  const query = new URLSearchParams({
    latitude: TOWN.latitude,
    longitude: TOWN.longitude,
    models: model.id,
    hourly,
    elevation: "nan", // turns off Open-Meteo's own adjustment, which makes all snow above 32°F rain
    temperature_unit: "fahrenheit",
    timezone: TOWN.timeZone,
    forecast_days: DAYS + 1, // the last day ends with the first hour of the next one
  });
  const data = await fetchJson(`${API}/v1/ensemble?${query}`);

  const elevation = Math.round((model.terrain ?? data.elevation) * 3.28084);
  const warming = (elevation - TOWN.elevation) * COOLING_PER_FOOT;
  const members = readMembers(data.hourly, hourly);
  const days = [];
  for (let day = 0; day < DAYS; day++) {
    const summaries = members.map((member) => summarizeDay(member, day * 24, warming));
    if (summaries.includes(null)) continue; // past the end of the model's forecast
    days.push({
      date: data.hourly.time[day * 24].slice(0, 10),
      low_f: summaries.map((summary) => summary.low),
      high_f: summaries.map((summary) => summary.high),
      rain_in: summaries.map((summary) => summary.rain),
      snow_in: summaries.map((summary) => summary.snow),
      hours: {
        temp_f: summaries.map((summary) => summary.hours.temperature),
        rain_in: summaries.map((summary) => summary.hours.rain),
        snow_in: summaries.map((summary) => summary.hours.snow),
      },
    });
  }
  if (!members.length || !days.length) throw new Error(`Open-Meteo has no complete days for ${model.name}`);

  return {
    model: model.name,
    elevation,
    warming,
    members: members.map((_, i) => (model.hasControl ? (i === 0 ? "Control" : i) : i + 1)),
    days,
  };
}

/**
 * Combine several models into one forecast. Members keep their own values, and `weights`
 * says how much each one counts. Where a model isn't used, its values are null.
 */
async function fetchBlend({ name, parts }) {
  // Highs and lows come from the hourly temperatures, like the ones the corrections were made from.
  const results = await Promise.allSettled(
    parts.map((part) => fetchModel(findModel(part.model), HOURLY))
  );
  const loaded = results.flatMap((result, i) => {
    if (result.status === "fulfilled") return [{ ...parts[i], ...result.value }];
    console.error(result.reason);
    return [];
  });
  const dates = [...new Set(loaded.flatMap((part) => part.days.map((day) => day.date)))].sort();
  const days = dates.map((date) => blendDay(date, loaded)).filter(Boolean);
  if (!days.length) throw new Error("Too few models loaded for the blend");

  return {
    model: name,
    parts: loaded,
    members: loaded.flatMap((part) => part.members.map((member) => `${part.model} ${member}`)),
    days,
  };
}

/** One day of the blend, or null if the models that reach it hold less than half the weight. */
function blendDay(date, parts) {
  const found = parts.map((part) => part.days.find((day) => day.date === date));
  const blended = { date, weights: {} };
  for (const key of ["low_f", "high_f", "rain_in", "snow_in"]) {
    const group = key.endsWith("_f") ? "temperature" : "water";
    const shares = parts.map((part, i) => (found[i] ? part[group] : 0));
    if (shares.reduce((total, share) => total + share, 0) < 0.5) return null;
    blended[key] = parts.flatMap((part, i) =>
      part.members.map((_, member) => (shares[i] ? found[i][key][member] + (part[key] ?? 0) : null))
    );
    blended.weights[key] = parts.flatMap((part, i) => part.members.map(() => shares[i] / part.members.length));
  }

  blended.weights.temp_f = blended.weights.low_f;
  const used = (key, read) =>
    parts.flatMap((part, i) =>
      part.members.map((_, member) => (found[i] && part[key] ? read(found[i].hours, member, part) : null))
    );
  blended.hours = {
    temp_f: used("temperature", (hours, member, part) =>
      hours.temp_f[member].map((value, hour) => value + correctionAt(hour, part))
    ),
    rain_in: used("water", (hours, member) => hours.rain_in[member]),
    snow_in: used("water", (hours, member) => hours.snow_in[member]),
  };
  return blended;
}

/** A model's correction at an hour of the day, moving smoothly between the ones for lows and highs. */
function correctionAt(hour, { low_f, high_f }) {
  const rise = USUAL_HIGH - USUAL_LOW;
  const passed = (hour - USUAL_LOW + 24) % 24;
  const turn = passed <= rise ? passed / rise : 1 + (passed - rise) / (24 - rise); // 0 at the low, 1 at the high
  return low_f + ((high_f - low_f) * (1 - Math.cos(Math.PI * turn))) / 2;
}

/**
 * Each member's values for the whole forecast: its lowest low, its highest high, and its total
 * rain and snow. A member that doesn't reach every day is left out, and the others make up
 * its weight.
 */
function summarizeWeek(days) {
  const summaries = {
    low_f: (values) => Math.min(...values),
    high_f: (values) => Math.max(...values),
    rain_in: sum,
    snow_in: sum,
  };
  const week = { weights: {} };
  for (const [key, summarize] of Object.entries(summaries)) {
    const members = days[0][key].map((_, i) => days.map((day) => day[key][i]));
    const isWhole = members.map((values) => !values.includes(null));
    week[key] = members.map((values, i) => (isWhole[i] ? summarize(values) : null));
    week.weights[key] = members.map((_, i) => (isWhole[i] ? days[0].weights?.[key][i] ?? 1 : 0));
  }
  return week;
}

/** Split the response, which has one list per variable and member, into members. */
function readMembers(hourly, names) {
  const suffixes = Object.keys(hourly)
    .filter((key) => /^precipitation(_member\d+)?$/.test(key))
    .map((key) => key.replace("precipitation", ""))
    .sort();
  return suffixes.map((suffix) => Object.fromEntries(names.map((name) => [name, hourly[name + suffix]])));
}

/**
 * One member's values for a day, or null if any hour is missing. Each hour's amounts are
 * for the hour that ends then, so a day is 1 AM through the following midnight. `hours` also
 * has the midnight before, and its rain and snow are the day's total until then.
 */
function summarizeDay(member, midnight, warming) {
  const hours = Array.from({ length: 24 }, (_, i) => midnight + 1 + i);
  if (hours.some((hour) => Object.values(member).some((values) => values[hour] == null))) return null;

  const lows = member.temperature_2m_min ?? member.temperature_2m;
  const highs = member.temperature_2m_max ?? member.temperature_2m;
  let water = 0; // rain and melted snow, in mm
  let frozen = 0; // the part of it that falls as snow
  const inches = () => ({
    rain: Math.max(0, water - frozen) / 25.4,
    snow: Math.max(0, (frozen / 25.4) * SNOW_RATIO - LOST_SNOW),
  });
  const first = member.temperature_2m[midnight] ?? member.temperature_2m[midnight + 1];
  const course = { temperature: [first + warming], rain: [0], snow: [0] };
  for (const hour of hours) {
    const temperature = member.temperature_2m[hour] + warming;
    const share = Math.max(0, Math.min(1, (ALL_RAIN - temperature) / (ALL_RAIN - ALL_SNOW)));
    water += member.precipitation[hour];
    frozen += (member.snowfall[hour] / 0.7) * share; // Open-Meteo counts 1 mm of water as 0.7 cm of snow
    const { rain, snow } = inches();
    course.temperature.push(temperature);
    course.rain.push(rain);
    course.snow.push(snow);
  }
  return {
    low: Math.min(...hours.map((hour) => lows[hour])) + warming,
    high: Math.max(...hours.map((hour) => highs[hour])) + warming,
    ...inches(),
    hours: course,
  };
}
