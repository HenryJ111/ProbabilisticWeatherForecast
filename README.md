# ProbabilisticWeatherForcast

A simple website that pulls data from major weather models to generate weather probability distrubtions

The first version covers Hood River, OR, using all 31 members of the GEFS ensemble (1 control run and 30 perturbed members).

## Run it locally

You need [uv](https://docs.astral.sh/uv/), which installs the right Python version and packages by itself.

Get the latest forecast. This downloads about 1.5 GB for 7 days, deletes it as it goes, and saves only the Hood River values:

```
uv run scripts/fetch_gefs.py
```

Then start a local server and open http://localhost:8000:

```
uv run python -m http.server 8000 --directory docs
```

## Files

- `scripts/fetch_gefs.py` downloads GEFS with [Herbie](https://herbie.readthedocs.io/) and writes `docs/data/gefs.json`
- `docs/` is the website
