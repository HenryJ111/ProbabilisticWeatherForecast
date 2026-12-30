# Project guide

A static website showing probability distributions of daily low, high, rainfall and snowfall for Hood River, OR, from weather model ensembles. The page fetches the forecasts from [Open-Meteo](https://open-meteo.com/en/docs/ensemble-api) in the visitor's browser. It is plain HTML, CSS and JavaScript with no build step.

It is hosted on GitHub Pages from `docs/`, at https://henryj111.github.io/ProbabilisticWeatherForecast/. Nothing needs to run on a schedule, because every visit loads the latest forecasts. So there are no GitHub Actions workflows here, and the "pages build and deployment" runs in the Actions tab are GitHub's own. A push to `main` is live in about a minute, but browsers can keep using the old files for 10 minutes.

## Commands

```
uv run python -m http.server 8000 --directory docs
```

There is no test suite.

## Files

- `docs/index.html`: the page, its notes and the credits
- `docs/style.css`: the layout, and the light and dark colors
- `docs/icon.svg` and `docs/icon.png`: the icon for browser tabs, and for phone home screens (which need the PNG, with square corners)
- `docs/preview.png`: the picture shown when someone shares a link. It has no numbers, so nobody mistakes it for a forecast. Its address in `docs/index.html` has to be the full one.
- `docs/fonts/`: the Inter font (Latin letters only) and its license, which has to stay with it
- `docs/forecast.js`: the model list, the Open-Meteo request, the elevation and snow adjustments, the blend, and the weekly and hourly values
- `docs/distribution.js`: the statistics (weighted smoothing, mean, median, peak)
- `docs/timeline.js`: the Timeline view, from its hourly values to its charts and pointing
- `docs/app.js`: everything else on the page. It fits the curves, draws the charts, fills in the tables and the notes that depend on the model, and handles pointing, dragging, arrow keys and full screen

## Open-Meteo

**Limits:** free without a key for non-commercial sites (no ads or subscriptions), up to 600 calls a minute, 5,000 an hour and 10,000 a day per visitor's IP address. An ensemble request counts as many calls: about 10 to 26 for a single model, and 58 for the blend (`x-ratelimit-cost` in the answers). Save responses and reuse them when testing. There is no uptime guarantee.

**Many visitors:** each visitor's browser makes its own requests, so a hundred people at once don't share a limit. People behind one IP address do, such as an office, a school or some phones on the same carrier. About 10 blend loads a minute from one address would reach the limit.

**When the page asks:** on every load or reload, and when switching to a model it hasn't loaded in the last 10 minutes. Answers are kept in memory only (`answers` in `docs/forecast.js`), so a reload always gets the latest data. A page left open loads again quietly when the forecast is over an hour old or from an earlier date in Hood River (`refreshIfOld` in `docs/app.js`). It checks every minute while it is visible, and when someone comes back to it. If that fails, the old forecast stays, and it tries again after 2 minutes.

**Load time:** a first visit showed the forecast after 1.3 s on a computer and 2 s on a simulated phone (4G, processor slowed 4 times). Connecting takes the longest, 0.6 s, because a round trip to Open-Meteo took 0.2 s. So `docs/index.html` starts connecting before the scripts run (`preconnect`). Browsers send only six requests at a time, so the forecasts go before the run times. One request for all five models was slower. On phones, fitting the curves is most of the page's own work, so avoid calculating more points than needed there.

**Credit:** the data is CC BY 4.0. The link to Open-Meteo must stay next to the charts.

**Members:** a variable has one list per member. The plain name (`precipitation`) is the first and `precipitation_member01` onward are the rest. The first is the control run, except for ICON, which has none.

**Hourly values:** all hourly numbers are interpolated from the model's own steps. `temperature_2m_max` and `_min` are the true extremes for ECMWF. For GEFS they equal the 3-hourly temperatures, which made highs up to 1°F lower than GEFS's own maximums.

**Days:** midnight to midnight in Hood River. An hour's amounts are for the hour ending then, so a day is entries 1 to 24. Every day has 24 entries, even when the clocks change.

**Units:** `snowfall` counts 1 mm of water as 0.7 cm of snow. The page undoes that and uses 10:1. ECMWF amounts can be slightly negative from rounding.

**Update times:** `/data/<name>/static/meta.json` says when a model's newest run started (`last_run_initialisation_time`) and when Open-Meteo had it ready (`last_run_availability_time`), 4 to 9 hours later on December 29, 2026. ICON has a different name there (`updates` in `MODELS`). The page asks for them after the forecasts and doesn't wait for them, so the label can appear a moment after the charts. It still works if those requests fail.

**Mixed runs:** the hours already past come from earlier runs. ECMWF's 06Z and 18Z runs stop at 144 h, so its last days come from the run before. ICON's longest runs stop at 180 h, so it often lacks the last day. While a new run is arriving, Open-Meteo replaces the numbers as they come in but changes these times only at the end, so the page can show newer numbers than its label says.

## Elevation adjustment

The forecast is for 550 ft (`TOWN.elevation` in `docs/forecast.js`). Downtown is lower, near 160 ft. The page asks for uncorrected data (`elevation=nan`) and makes its own adjustment, because Open-Meteo's has three problems here:

- It assumes GEFS's terrain is 409 m. GEFS's own files say 607 m (1,991 ft), so temperatures come out about 2°F too cold. GEM is also off (721 m instead of 820 m). `terrain` in `MODELS` fixes both.
- It turns all snow to rain once the corrected temperature is above 32°F. One day's chance of measurable snow fell from 97% to 6%.
- It places these coordinates at 123 m (403 ft) unless told otherwise.

**Temperature:** warmed by 6.5°C per km of height difference: 5.1°F for GEFS, 2.8°F for ECMWF (1,322 ft), 3.1°F for ECMWF AI (1,421 ft), 4.6°F for ICON (1,831 ft) and 7.6°F for GEM (2,690 ft).

**Snow:** what the model has as snow stays all snow at 32°F or colder, becomes all rain at 36°F or warmer, and is a mix in between. The midpoint is close to the average 50% point of 1.0°C in [Jennings et al. 2018](https://doi.org/10.1038/s41467-018-03629-7). The straight line between 32 and 36 is our own simplification, and it held up in the snow test below. Precipitation the model has as rain is never turned to snow. The first 0.2 in of each day's snow is left out (`LOST_SNOW`), and isn't counted as rain either: that would make rain look likely on cold, snowy days.

The fixed rate is wrong when cold air is trapped in the Gorge, which is often when it snows. Then the page reads too warm and shows too little snow.

## Blend

`MODELS[0]`, which the page opens with, combines five ensembles. Every member keeps its own value, and its weight is its model's share divided by the model's number of members. Temperature and rain have separate shares, and snow uses the rain shares. The last two columns are the corrections, which cancel each model's usual error.

| Model | Temperature | Rain, snow | Added to lows | Added to highs |
|---|---|---|---|---|
| ECMWF AI | 65% | 25% | -2.0°F | +0.4°F |
| ECMWF | 20% | 25% | -1.9°F | +1.4°F |
| ICON | 15% | 0 | -4.6°F | -0.4°F |
| GEFS | 0 | 25% | | |
| GEM | 0 | 25% | | |

**How they were chosen:** forecasts made 1, 3 and 6 days ahead, February to December 2026, were scored against observations. Temperature came from Hood River's airport (4S2, 611 ft, from the Iowa Environmental Mesonet) and rain and snow from a CoCoRaHS station at 512 ft (US1ORHR0010, from ACIS). Open-Meteo's [Previous Runs API](https://open-meteo.com/en/docs/previous-runs-api) has ensemble averages and spreads (`<name>_ensemble_mean`), but not members.

**Results** (CRPS averaged over highs and lows, lower is better): GEFS 3.1°F and ECMWF 2.7°F with only the elevation adjustment, and the blend 1.9°F. Most of the gain is from ECMWF AI and the corrections. ECMWF AI alone scores about the same as the blend. Adding GEFS, GEM or NOAA's AI ensemble made temperature worse. GEM lowered the rain error by about 3%.

**Corrections:**
- They are fixed numbers. Updating them from the last 45 days did no better (1.88 against 1.90°F).
- They were measured on highs and lows of the hourly `temperature_2m`, so the blend uses that and not `temperature_2m_max` and `_min`.
- For the hourly temperatures in the timeline, `correctionAt` slides between the two numbers: all of the one for lows at 7 AM, all of the one for highs at 2 PM, and a cosine in between. This follows the errors measured by hour of the day, which are largest at night. By hour, it cut the usual error from 2.1 to 1.5°F for ECMWF AI, 1.2 to 0.9°F for ECMWF and 3.3 to 1.0°F for ICON.
- They apply to temperatures only. The rain and snow split doesn't use them: on rainy hours with 34-38°F forecast, the four rain models averaged within about 1°F of the airport.
- The airport may get colder at night than other places at 550 ft.

**Snow test:** GEFS and ECMWF members from November to March, 1, 3 and 6 days ahead, were scored against three CoCoRaHS gauges at 512 to 583 ft (US1ORHR0007, 0009 and 0010): 894 days since November 2020, 69 with measurable snow. Each choice was scored on winters it wasn't made from.
- The chance of measurable snow was far too high. When it said about 62%, it snowed 29% of the time. A little snow mixed into rain at 34 or 35°F counted in nearly every member. Leaving out the first 0.2 in cut that error by about 20%, and helped in every winter, at every gauge and for both models. The errors for 1 in or more and 3 in or more changed by 4% at most.
- No other line beat 32 to 36°F for both models, and equal shares of the two scored best for snow.
- Gauges had about 13 in of snow per inch of water below 30°F and 4 to 7 near freezing, but using that instead of 10:1 didn't improve the forecasts.
- GEFS had 35-49% too much rain and melted snow, and ECMWF 31-36%. The blend's total was still about right in 2026 (1.0 to 1.1 times the measured rain), because GEM reads half: Open-Meteo uses its grid point at 45.5°N, in the rain shadow. So don't scale the wet models down without also changing GEM. Correcting each model didn't improve the blend's average rain.
- ECMWF's snow came from its precipitation type, because its older files have no snowfall amounts.

**Limits:**
- Snow is untested for ECMWF AI and GEM, which are half of the snow forecast. ECMWF AI's ensemble only goes back to July 2025, and GEM's past forecasts need an ECMWF account.
- January was not covered when the corrections were chosen, because the archive starts in late February 2026. Single forecasts of the same three models show the corrected blend about 1°F too cold for lows and 1°F too warm for highs in January 2026.
- The stated ranges are too narrow, most of all for the next day's low. The 80% range held the observed low 60% of the time 1 day ahead, and 70-80% of the time for highs and for lows further ahead.

**Missing models:** a model that fails to load or doesn't reach a day is left out, and the others make up its share. A day needs at least half of the weight for both temperature and rain, so there is no blend without ECMWF AI.

## Website

- **Temperature** is drawn as a probability density. **Rain and snow** are drawn as the chance of at least each amount, because many members are often completely dry and a density cannot show that.
- The top right has the model menu and a short line with the last update: when Open-Meteo had the newest data ready, not when the page loaded it. For the blend that is the latest of its models. Single models also show their terrain height there, because it explains why some are colder and snowier. The blend shows how many models loaded if any are missing. "Model information" lists when each model's run started and arrived. `label` in `MODELS` is what the menu shows when it differs from the name.
- "Daily", "Weekly" and "Timeline" switch views (`VIEWS` in `docs/app.js`). Weekly has the same four charts as a day, for the whole forecast: the lowest low, the highest high, and the total rain and snow (`WEEK_CHARTS` in `docs/app.js`). The weekly values are worked out for each member first (`summarizeWeek` in `docs/forecast.js`), because the daily chances can't be combined: a member that is wet on one day may be dry on the next. A member that doesn't reach the last day is left out, which often means ICON.
- "Timeline" shows every member's line through the forecast, for temperature and for rain and snow added up from the first midnight (`docs/timeline.js`). The purple line is the median. The shading is the same smoothed distribution as in the other views, worked out along the week, and each time is scaled to its own peak. With one scale for the whole week, the dry days left later snow without any shading. The totals at the end equal the medians in Weekly.
- The timeline's lines can miss a day's exact low or high. In the blend they were within 0.5°F on average but up to 2.7°F off, because the lowest or highest hour isn't always at the usual time. For ECMWF alone, highs were 1°F lower on average, because its true extremes fall between the hourly values. The large number and the table use the daily and weekly values instead.
- The shading is a small picture used as a mask, so it follows light and dark mode. It is dimmer in dark mode, where the thin median line is light and would otherwise get lost. Rain and snow are drawn every 3 hours, because the models have them in steps of 3 hours or more. Opening the view takes about 0.2 s on a computer and 0.7 s on a simulated slow phone, nearly all of it for the shading and the lines.
- Weekly and Timeline need no request of their own. Curves are fitted when a view is first shown (`fitted` in `docs/app.js`), so they add nothing to the load time.
- The row of days shows each day's median high and low, and the chance of rain or snow, whichever is more likely, or both if each is at least 30% likely (`likelyTypes` in `docs/app.js`). The numbers come from the same function as the large ones on the charts.
- The first day says "Today", going by the date in Hood River rather than the visitor's.
- Until the first forecast arrives, faint blocks hold the page's shape (`.loading` in `docs/style.css`). Their heights are measured from the real page, so update them if the row of days or the legends change height. They don't include the second rain or snow line some days have.
- The large number is the median for temperature, and the chance of a measurable amount for rain and snow. The row at the bottom of a card gives the 80% range for temperature, and the chance of at least each of the `thresholds` in `CHARTS` for rain and snow.
- Curves are kernel density estimates (Silverman bandwidth). Rain and snow are smoothed on a cube-root scale, and the curve starts at the share of members with a measurable amount (0.01 in of rain, 0.1 in of snow).
- Members can have weights (`usedMembers` in `docs/app.js`). With equal weights the curves are the same as without any.
- Every number on the page except the member table comes from the smoothed curve, so the parts always agree. With GEFS's 31 members, the curve can differ from raw member counts by up to about 10 percentage points.
- For rain and snow, the mean and median count dry members as zero. Peak density is shown for temperature only: for rain it nearly always sat at 0.01 in, and for snow the peak was often too flat to mean much.
- Chances below 0.1% are shown as zero, because only the smoothing puts them there. Zeros in the rain and snow rows are faded.
- Axes are shared across all days so that days can be compared. They are not shared between models.
- Because the axes hold still, the curves glide to their new shape when the day changes, but not when the model does. Nothing moves for visitors who ask for less motion, which includes Windows with "Animation effects" off. To test the motion there, emulate `prefers-reduced-motion: no-preference` in DevTools.
- Each chart has its own color: dark blue for lows, red for highs, green for the timeline's temperatures, light blue for rain and gray for snow. The mean is orange, the median purple and the peak black (white in dark mode). They are solid and were picked to stay easy to tell apart on every chart color, also for color-blind visitors. Avoid red and blue, which vanish on the temperature charts. The rain and snow colors are about the lightest that still stand out on white (3:1 contrast).
- The shading under a curve follows its height (`glow` in `drawChart`): strongest at the peak for temperature, and where the chance is highest for rain and snow. At most it is 50% opaque (`GLOW`), because the median line gets hard to see on the low chart above that.
- That shading is a small picture with random grain (`paintShading`), because a plain gradient showed faint vertical stripes: the screen's smallest color steps lined up from top to bottom, and more gradient steps didn't help. The picture has to be solid, not see-through, or the colors get rounded twice and the stripes come back in dark mode. So the grid lines lie on top of it, and it is painted again when light or dark mode changes. A gradient stands in while the curves glide.
- Pointing at a chart fades the shading except on the side the words describe: left for "or colder", right for "or warmer" and for "or more" rain or snow. On the rain and snow charts the chance is the curve's height at that point, not the size of the shaded area. That is why a selected range there is a plain band, over the faded shading.
- The label at the pointer is 80% opaque (`--label` in `docs/style.css`), so the chart shows through. At 70% its small text got hard to read over the strongest shading.
- A mouse selects a range by dragging. On a touch screen, one finger reads values and a second finger selects the range, so one finger can still scroll the page. On a keyboard it is Shift with the arrow keys. The range clears when the button, a finger or Shift is let go. Its chance is only in the tooltip, and the instructions are only in "How to read this". Test it on a real phone, or with the DevTools command `Input.dispatchTouchEvent`, where `touchEnd` lists the fingers being lifted.
- The button in a card's corner shows the whole card full screen (`setFullScreen` in `docs/app.js`). Arrows beside the date change the day there, because the row of days is hidden. Everything grows by the same factor, up to 2 (`chart.scale`, `--scale`), so pointer positions on the chart are divided by it. iPhones have no full screen for pages, so there the card fills the browser window. The chart sits in its own box (`.plot-space`), because Safari otherwise makes it as tall as the whole card. The Open-Meteo credit stays visible under the card. Headless Chrome refuses real full screen, so try that part in a normal browser.
- Double-tap zoom is off (`touch-action: manipulation`), because quick taps on the days set it off. It is set on every element, because Safari starts over inside anything that scrolls. Pinching still zooms, except on the charts, where two fingers select a range.
- The notes are in two parts. "How to read this" explains the charts, and "Model information" covers the models, run times, adjustments, blend and credits. They start closed, so anything a visitor must see, such as the Open-Meteo credit, has to be outside them.
- Use ordinary `<script>` tags, not ES modules. Windows can serve `.js` as `text/plain`, which makes browsers block modules on the local server.
- Handle days with no precipitation at all. In summer, snowfall will be zero for every member.

### Adding a model

1. Add it to `MODELS` at the top of `docs/forecast.js`. The menu fills itself from that list. Set `hasControl`, and `updates` if its run times have another name. It joins the blend only if it is also added to `parts`.
2. Compare Open-Meteo's height for it (`elevation` in the response) with the model's own terrain, and set `terrain` if they differ.
3. Check that the notes in `docs/index.html` and `docs/app.js` are true for it, and credit the source.

These also returned members for Hood River in December 2026:

| Model | `id` | Members | Check first |
|---|---|---|---|
| UK Met Office | `ukmo_global_ensemble_20km` | 18 | Share-alike license (CC BY-SA) |
| NOAA AI | `ncep_aigefs025` | 31 | 6-hourly; made the blend's temperatures worse |
| Google | `google_weathernext2_ensemble` | 64 | 6-hourly; added nothing for temperature once ECMWF AI was in the blend |

RRFS (3 km) is listed but returned nothing, and NBM is a single forecast without percentiles.

## Checking changes

- **Forecast values:** recompute a model in separate code from the raw response, in Fahrenheit. Open-Meteo rounds each unit separately, so Celsius differs by up to 0.14°F.
- **Against the source:** commit `300bc48` has scripts that read GEFS and ECMWF directly from the model files with Herbie.
- **Statistics:** compare against Python's `statistics.kde` (needs Python 3.13+: `uv run --no-project -p 3.13 python ...`).
- **iPhones:** iPhone browsers use Apple's WebKit engine, including Chrome, and its layout can differ from Chrome on a computer. Playwright has a WebKit build for Windows. Check cards in full screen upright and sideways, at about 375 × 650 and 734 × 320, which is what is left beside the browser's own bars.
- **Refreshing:** replace `Date` with one that can be moved forward, then dispatch `visibilitychange`. Check an hour later, past midnight, and with requests failing.
- **Page:** check desktop and phone widths, light and dark mode, a day with no precipitation, and Open-Meteo being unavailable. The local server sometimes refuses a file when several browsers start at once, which leaves the page stuck on "Loading".
