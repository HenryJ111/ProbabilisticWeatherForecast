"use strict";

// Gets a model's ensemble from Open-Meteo and turns it into daily values for town.

// The choices in the model menu, first one shown first. `id` is Open-Meteo's name for the
// ensemble, and `updates` is its name in the list of run times where that differs.
// `terrain` is the height of the model's ground in meters, given only where Open-Meteo
// has it wrong: it uses the terrain of a different NOAA model for GEFS.
const MODELS = [
  { name: "GEFS", id: "ncep_gefs025", hasControl: true, terrain: 607 },
  { name: "ECMWF", id: "ecmwf_ifs025_ensemble", hasControl: true },
  { name: "ICON", id: "dwd_icon_global_eps", updates: "dwd_icon_eps", hasControl: false },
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

const API = "https://ensemble-api.open-meteo.com";
const HOURLY = ["temperature_2m", "temperature_2m_max", "temperature_2m_min", "precipitation", "snowfall"];

async function fetchJson(url) {
  const response = await fetch(url, { cache: "no-cache" }); // browsers may otherwise reuse an old run time
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  return response.json();
}

/** Get a model's forecast, with one value per member for each day and variable. */
async function fetchForecast(model) {
  const query = new URLSearchParams({
    latitude: TOWN.latitude,
    longitude: TOWN.longitude,
    models: model.id,
    hourly: HOURLY,
    elevation: "nan", // turns off Open-Meteo's own adjustment, which makes all snow above 32°F rain
    temperature_unit: "fahrenheit",
    timezone: TOWN.timeZone,
    forecast_days: DAYS + 1, // the last day ends with the first hour of the next one
  });
  const [data, updates] = await Promise.all([
    fetchJson(`${API}/v1/ensemble?${query}`),
    fetchJson(`${API}/data/${model.updates ?? model.id}/static/meta.json`).catch(() => null),
  ]);

  const elevation = Math.round((model.terrain ?? data.elevation) * 3.28084);
  const warming = (elevation - TOWN.elevation) * COOLING_PER_FOOT;
  const members = readMembers(data.hourly);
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
    });
  }
  if (!members.length || !days.length) throw new Error(`Open-Meteo has no complete days for ${model.name}`);

  return {
    model: model.name,
    run: updates && new Date(updates.last_run_initialisation_time * 1000),
    elevation,
    warming,
    members: members.map((_, i) => (model.hasControl ? (i === 0 ? "Control" : i) : i + 1)),
    days,
  };
}

/** Split the response, which has one list per variable and member, into members. */
function readMembers(hourly) {
  const suffixes = Object.keys(hourly)
    .filter((key) => /^precipitation(_member\d+)?$/.test(key))
    .map((key) => key.replace("precipitation", ""))
    .sort();
  return suffixes.map((suffix) => Object.fromEntries(HOURLY.map((name) => [name, hourly[name + suffix]])));
}

/**
 * One member's values for a day, or null if any hour is missing. Each hour's amounts are
 * for the hour that ends then, so a day is 1 AM through the following midnight.
 */
function summarizeDay(member, midnight, warming) {
  const hours = Array.from({ length: 24 }, (_, i) => midnight + 1 + i);
  if (hours.some((hour) => HOURLY.some((name) => member[name][hour] == null))) return null;

  let water = 0; // rain and melted snow, in mm
  let frozen = 0; // the part of it that falls as snow
  for (const hour of hours) {
    const temperature = member.temperature_2m[hour] + warming;
    const share = Math.max(0, Math.min(1, (ALL_RAIN - temperature) / (ALL_RAIN - ALL_SNOW)));
    water += member.precipitation[hour];
    frozen += (member.snowfall[hour] / 0.7) * share; // Open-Meteo counts 1 mm of water as 0.7 cm of snow
  }
  return {
    low: Math.min(...hours.map((hour) => member.temperature_2m_min[hour])) + warming,
    high: Math.max(...hours.map((hour) => member.temperature_2m_max[hour])) + warming,
    rain: Math.max(0, water - frozen) / 25.4,
    snow: (Math.max(0, frozen) / 25.4) * SNOW_RATIO,
  };
}
