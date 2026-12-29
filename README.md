# ProbabilisticWeatherForecast

A simple website that pulls data from major weather models to generate weather probability distributions

It covers Hood River, OR, using three ensembles: GEFS (31 members), ECMWF (51 members) and ICON (40 members). A menu on the page switches between them.

The page gets the latest forecasts from [Open-Meteo](https://open-meteo.com/) each time it loads and adjusts them to 550 ft above sea level, so there is nothing to download or update.

## Run it locally

You need [uv](https://docs.astral.sh/uv/), which installs Python by itself. Start a local server and open http://localhost:8000:

```
uv run python -m http.server 8000 --directory docs
```

## Data

[Weather data by Open-Meteo.com](https://open-meteo.com/), used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and adjusted for this site. The free service is for non-commercial use, so the site can't have ads or subscriptions.

The forecasts come from [NOAA](https://www.noaa.gov) (GEFS), [ECMWF](https://www.ecmwf.int) and [Deutscher Wetterdienst](https://www.dwd.de) (ICON). None of them accept liability for errors in the data.
