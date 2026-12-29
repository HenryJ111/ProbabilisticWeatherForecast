# Project guide

A static website showing probability distributions of daily high, low, rainfall and snowfall for Hood River, OR, from weather model ensembles. A Python script extracts the data with [Herbie](https://herbie.readthedocs.io/); the site is plain HTML, CSS and JavaScript with no build step.

**Plan:** host on GitHub Pages from `docs/`, refresh every ~6 hours with GitHub Actions, and add more models. Only GEFS is implemented so far.

## Commands

```
uv run scripts/fetch_gefs.py            # latest complete run, 7 days
uv run scripts/fetch_gefs.py --days 1   # quick test
uv run python -m http.server 8000 --directory docs
```

`uv` manages Python 3.12 and the packages. There is no test suite.

## Files

- `scripts/fetch_gefs.py`: downloads GEFS and writes `docs/data/gefs.json`
- `docs/data/gefs.json`: one value per member, per day, per variable. This file is all the site reads.
- `docs/distribution.js`: the statistics (smoothing, mean, median, peak)
- `docs/app.js`: fits the curves, draws the charts, handles hover and drag

## GEFS extraction

**Members:** 31. Herbie's `member=0` is the control run (`c00`) and 1-30 are the perturbed runs (`p01`-`p30`).

**Product:** `atmos.25` (0.25°), 3-hourly out to 240 h. `atmos.5` reaches 384 h, but its nearest grid point is 23 km from town instead of 5 km.

**Variables:** `TMAX` and `TMIN` at 2 m, `APCP` and `CSNOW` at the surface. eccodes names them `tmax`, `tmin`, `tp` and `csnow`.

**Time windows:** these fields cover a window, not an instant. At multiples of 6 h the window is the past 6 hours. At the hours between (f003, f009) it is only the past 3, so use multiples of 6 only.

**Forecast day:** 06Z to 06Z (10 PM to 10 PM PST), the closest match to a local day that 6-hour windows allow. High is the max of four `TMAX` windows, low is the min of four `TMIN` windows, and precipitation is the sum.

**Rain and snow:** `CSNOW` is the fraction of the window with snow. Snow is `APCP * CSNOW` at a 10:1 ratio; rain is the rest, so it includes freezing rain and sleet.

**Timing:** the last file needed for 7 days appeared on AWS 5.0-5.2 h after the run time (5 members sampled from each of 8 runs, Dec 2026). The script picks the newest run in which all 31 members have reached the last lead time.

**Size:** a GRIB subset is still a global field, about 1.75 MB per member per lead time. Seven days is 868 files and 1.5 GB, which took 196 s on a home connection. Files are deleted once the one grid point is read.

### Pitfalls

- **Partial files:** if a connection drops, Herbie leaves an incomplete file and returns it as complete on the next attempt. Always retry with `overwrite=True`.
- **Too many connections:** 48 at once caused resets. The script uses 20 (4 processes with 5 threads each).
- **Never publish a partial ensemble:** each file must contain all four variables with the expected member number and time window. Otherwise the script fails and leaves the old JSON in place.
- **No timeouts:** Herbie's file checks and index downloads have none, so a dead connection could hang. Set `timeout-minutes` on any GitHub Actions job.
- **Windows console:** Herbie prints emoji on import, which crashes without UTF-8 output. Set the encoding before importing it.
- **Harmless noise:** "could not check the GRIB file at source 'aws' (ConnectionError...)" means Herbie is moving on to the next source.

### Known bias

The nearest grid point (45.75, -121.50) is 5 km from town, but the model's terrain there is 1,991 ft and town is about 160 ft. Temperatures usually read too cold and snowfall too high. **No correction is applied**, and the page says so. Update that note if one is added.

## Website

- **Temperature** is drawn as a probability density. **Rain and snow** are drawn as the chance of at least each amount, because many members are often completely dry and a density cannot show that.
- Curves are kernel density estimates (Silverman bandwidth). Rain and snow are smoothed on a cube-root scale, and the curve starts at the share of members with a measurable amount (0.01 in of rain, 0.1 in of snow).
- Every number on the page except the member table comes from the smoothed curve, so the parts always agree. With 31 members, the curve can differ from raw member counts by up to about 10 percentage points.
- For rain and snow, the mean and median count dry members as zero. Peak density is shown for temperature only: for rain it nearly always sat at 0.01 in, and for snow the peak was often too flat to mean much.
- Axes are shared across all days so that days can be compared.
- Use ordinary `<script>` tags, not ES modules. Windows can serve `.js` as `text/plain`, which makes browsers block modules on the local server.
- Handle days with no precipitation at all. In summer, snowfall will be zero for every member.

## Checking changes

- **Extraction:** compare a member or two against Herbie's own `xarray()` output, using separate code.
- **Statistics:** compare against Python's `statistics.kde` (needs Python 3.13+: `uv run --no-project -p 3.13 python ...`).
- **Page:** check desktop and phone widths, light and dark mode, and a day with no precipitation.
