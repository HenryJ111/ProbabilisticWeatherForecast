# Project guide

A static website showing probability distributions of daily high, low, rainfall and snowfall for Hood River, OR, from weather model ensembles. The page fetches the forecasts from [Open-Meteo](https://open-meteo.com/en/docs/ensemble-api) in the visitor's browser. It is plain HTML, CSS and JavaScript with no build step.

It is hosted on GitHub Pages from `docs/`. Nothing needs to run on a schedule, because every visit loads the latest forecasts.

## Commands

```
uv run python -m http.server 8000 --directory docs
```

There is no test suite.

## Files

- `docs/forecast.js`: the model list, the Open-Meteo request, and the elevation and snow adjustments
- `docs/distribution.js`: the statistics (smoothing, mean, median, peak)
- `docs/app.js`: fits the curves, draws the charts, handles hover and drag

## Open-Meteo

**Limits:** free without a key for non-commercial sites (no ads or subscriptions), up to 600 calls a minute and 10,000 a day per visitor's IP address. An ensemble request counts as many calls: about 30 model loads within a minute passed the limit, so each is roughly 20. That is plenty for a visitor, but save responses and reuse them when testing. There is no uptime guarantee.

**Credit:** the data is CC BY 4.0. The link to Open-Meteo must stay next to the charts.

**Members:** a variable has one list per member. The plain name (`precipitation`) is the first and `precipitation_member01` onward are the rest. The first is the control run for GEFS and ECMWF. ICON has no control run.

**Hourly values:** all hourly numbers are interpolated from the model's own steps. `temperature_2m_max` and `_min` are the true extremes for ECMWF. For GEFS they equal the 3-hourly temperatures, which made highs up to 1°F lower than GEFS's own maximums.

**Days:** midnight to midnight in Hood River. An hour's amounts are for the hour ending then, so a day is entries 1 to 24. Every day has 24 entries, even when the clocks change.

**Units:** `snowfall` counts 1 mm of water as 0.7 cm of snow. The page undoes that and uses 10:1. ECMWF amounts can be slightly negative from rounding.

**Run times:** these come from `/data/<name>/static/meta.json`, where ICON has a different name (`updates` in `MODELS`). The page still works if that request fails.

**Mixed runs:** the hours already past come from earlier runs. ECMWF's 06Z and 18Z runs stop at 144 h, so its last days come from the run before. While a new run is arriving, Open-Meteo replaces the numbers as they come in but updates the run time only at the end, so the page can show newer numbers than its label says.

## Elevation adjustment

The forecast is for 550 ft (`TOWN.elevation` in `docs/forecast.js`). Downtown is lower, near 160 ft. The page asks for uncorrected data (`elevation=nan`) and makes its own adjustment, because Open-Meteo's has three problems here:

- It assumes GEFS's terrain is 409 m. GEFS's own files say 607 m (1,991 ft), so temperatures come out about 2°F too cold. `terrain` in `MODELS` fixes this.
- It turns all snow to rain once the corrected temperature is above 32°F. One day's chance of measurable snow fell from 97% to 6%.
- It places these coordinates at 123 m (403 ft) unless told otherwise.

**Temperature:** warmed by 6.5°C per km of height difference: 5.1°F for GEFS, 2.8°F for ECMWF (1,322 ft) and 4.6°F for ICON (1,831 ft).

**Snow:** what the model has as snow stays all snow at 32°F or colder, becomes all rain at 36°F or warmer, and is a mix in between. The midpoint is close to the average 50% point of 1.0°C in [Jennings et al. 2018](https://doi.org/10.1038/s41467-018-03629-7). The straight line between 32 and 36 is our own simplification. Precipitation the model has as rain is never turned to snow.

**Not checked against observations.** The fixed rate is wrong when cold air is trapped in the Gorge, which is often when it snows. Then the page reads too warm and shows too little snow.

## Website

- **Temperature** is drawn as a probability density. **Rain and snow** are drawn as the chance of at least each amount, because many members are often completely dry and a density cannot show that.
- Curves are kernel density estimates (Silverman bandwidth). Rain and snow are smoothed on a cube-root scale, and the curve starts at the share of members with a measurable amount (0.01 in of rain, 0.1 in of snow).
- Every number on the page except the member table comes from the smoothed curve, so the parts always agree. With GEFS's 31 members, the curve can differ from raw member counts by up to about 10 percentage points.
- For rain and snow, the mean and median count dry members as zero. Peak density is shown for temperature only: for rain it nearly always sat at 0.01 in, and for snow the peak was often too flat to mean much.
- Axes are shared across all days so that days can be compared. They are not shared between models.
- A mouse selects a range by dragging. On a touch screen, one finger reads values and a second finger selects the range, so one finger can still scroll the page. Test it on a real phone, or with the DevTools command `Input.dispatchTouchEvent`, where `touchEnd` lists the fingers being lifted.
- Use ordinary `<script>` tags, not ES modules. Windows can serve `.js` as `text/plain`, which makes browsers block modules on the local server.
- Handle days with no precipitation at all. In summer, snowfall will be zero for every member.

### Adding a model

1. Add it to `MODELS` at the top of `docs/forecast.js`. The menu fills itself from that list.
2. Compare Open-Meteo's height for it (`elevation` in the response) with the model's own terrain, and set `terrain` if they differ.
3. Check that the notes in `docs/index.html` and `docs/app.js` are true for it, and credit the source.

These also returned members for Hood River in December 2026:

| Model | `id` | Members | Check first |
|---|---|---|---|
| GEM (Canada) | `gem_global` | 21 | Open-Meteo says 721 m, its own files about 820 m |
| UK Met Office | `ukmo_global_ensemble_20km` | 18 | Share-alike license (CC BY-SA) |
| ECMWF AI | `ecmwf_aifs025_ensemble` | 51 | 6-hourly |
| NOAA AI | `ncep_aigefs025` | 31 | 6-hourly; probably the same terrain error as GEFS |
| Google | `google_weathernext2_ensemble` | 64 | 6-hourly |

6-hourly temperatures miss the warmest part of the day: thinning ECMWF to 6-hourly lowered highs by 2°F on average. RRFS (3 km) is listed but returned nothing, and NBM is a single forecast without percentiles.

## Checking changes

- **Forecast values:** recompute a model in separate code from the raw response, in Fahrenheit. Open-Meteo rounds each unit separately, so Celsius differs by up to 0.14°F.
- **Against the source:** commit `300bc48` has scripts that read GEFS and ECMWF directly from the model files with Herbie.
- **Statistics:** compare against Python's `statistics.kde` (needs Python 3.13+: `uv run --no-project -p 3.13 python ...`).
- **Page:** check desktop and phone widths, light and dark mode, a day with no precipitation, and Open-Meteo being unavailable.
