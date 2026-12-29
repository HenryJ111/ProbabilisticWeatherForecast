# ProbabilisticWeatherForecast

A simple website that pulls data from major weather models to generate weather probability distrubtions

It covers Hood River, OR, using two ensembles: GEFS (31 members) and ECMWF (50 members). A menu on the page switches between them.

## Run it locally

You need [uv](https://docs.astral.sh/uv/), which installs the right Python version and packages by itself.

Get the latest forecasts. These download about 1.5 GB (GEFS) and 1.9 GB (ECMWF) for 7 days, and save only the Hood River values:

```
uv run scripts/fetch_gefs.py
uv run scripts/fetch_ecmwf.py
```

Then start a local server and open http://localhost:8000:

```
uv run python -m http.server 8000 --directory docs
```

## Files

- `scripts/` downloads each model with [Herbie](https://herbie.readthedocs.io/) and writes its values to `docs/data/`
- `docs/` is the website

## Data

- GEFS: [NOAA](https://www.noaa.gov)
- ECMWF: © European Centre for Medium-Range Weather Forecasts ([ECMWF](https://www.ecmwf.int)), used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and processed for this site. ECMWF accepts no liability for any error or omission in the data.
