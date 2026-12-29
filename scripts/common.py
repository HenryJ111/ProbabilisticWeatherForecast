"""Settings and helpers shared by the scripts that download each model.

Import this before Herbie: it switches the console to UTF-8, because Herbie prints
emoji and that crashes on the default Windows encoding.
"""

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")

LOCATION = {"name": "Hood River, OR", "lat": 45.7054, "lon": -121.5215, "elevation_ft": 160}
DATA = Path(__file__).resolve().parent.parent / "docs" / "data"

# A forecast "day" is 06Z to 06Z, which is 10 PM to 10 PM PST (11 PM to 11 PM
# PDT). It is the closest match to a local calendar day that the models' 6-hour
# windows allow. Every model has to use the same day to be comparable.
DAY_START_UTC = 6

SNOW_RATIO = 10  # inches of snow per inch of liquid


def first_day_offset(run):
    """Hours from the start of the run to the start of its first full day."""
    return (DAY_START_UTC - run.hour) % 24


def to_fahrenheit(kelvin):
    return (kelvin - 273.15) * 9 / 5 + 32


def save_forecast(output, model, run, grid_point, members, days):
    """Write the JSON file that the website reads."""
    forecast = {
        "model": model,
        "run": f"{run:%Y-%m-%dT%H:%MZ}",
        "generated": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%MZ}",
        "location": LOCATION,
        "grid_point": grid_point,
        "snow_ratio": SNOW_RATIO,
        "members": list(members),
        "days": days,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(forecast) + "\n", encoding="utf-8")
