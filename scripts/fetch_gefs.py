"""Extract daily GEFS ensemble values for Hood River, OR and save them as JSON.

Uses Herbie to download only the GRIB messages we need from every GEFS member
(1 control + 30 perturbed), reads the grid point nearest to Hood River, and
combines the 6-hour windows into daily high, low, rainfall and snowfall.

    uv run scripts/fetch_gefs.py            # latest complete run, 7 days
    uv run scripts/fetch_gefs.py --days 1   # quick test
"""

import argparse
import json
import sys
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path

# Herbie prints emoji, which crashes on the default Windows console encoding.
sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")

import eccodes  # noqa: E402
from herbie import Herbie  # noqa: E402

LOCATION = {"name": "Hood River, OR", "lat": 45.7054, "lon": -121.5215, "elevation_ft": 160}
OUTPUT = Path(__file__).resolve().parent.parent / "docs" / "data" / "gefs.json"

MEMBERS = range(31)  # 0 is the control run, 1-30 are the perturbed members
PRODUCT = "atmos.25"  # 0.25 degree surface fields, available out to 240 hours
SOURCES = ["aws", "google", "nomads"]

# GRIB short name -> what it is. All four cover the 6 hours ending at the lead time.
VARIABLES = {"tmax", "tmin", "tp", "csnow"}
SEARCH = r":(?:TMAX|TMIN):2 m above ground:|:(?:APCP|CSNOW):surface:"

# A forecast "day" is 06Z to 06Z, which is 10 PM to 10 PM PST (11 PM to 11 PM
# PDT). It is the closest match to a local calendar day that the model's 6-hour
# windows allow.
DAY_START_UTC = 6

SNOW_RATIO = 10  # inches of snow per inch of liquid
MM_PER_INCH = 25.4

PROCESSES = 4  # GRIB decoding is CPU work
DOWNLOADS_PER_PROCESS = 5  # more than this and connections start being dropped
ATTEMPTS = 4


def open_herbie(run, fxx, member, save_dir=None):
    kwargs = {"save_dir": save_dir} if save_dir else {}
    return Herbie(
        run.replace(tzinfo=None),
        model="gefs",
        product=PRODUCT,
        member=member,
        fxx=fxx,
        priority=SOURCES,
        verbose=False,
        **kwargs,
    )


def download(run, fxx, member, search, save_dir):
    """Download the matching GRIB messages for one member, retrying on failure."""
    for attempt in range(1, ATTEMPTS + 1):
        try:
            # A dropped connection leaves a partial file behind. Without overwrite,
            # Herbie would find it on the next attempt and treat it as complete.
            path = open_herbie(run, fxx, member, save_dir).download(
                search, overwrite=True, errors="raise", verbose=False
            )
            if path is None or not Path(path).exists():
                raise RuntimeError("no matching GRIB messages")
            return Path(path)
        except Exception as error:
            if attempt == ATTEMPTS:
                raise RuntimeError(f"member {member} f{fxx:03d}: {error}") from error
            time.sleep(2**attempt)


def read_point(path):
    """Read every message in a GRIB file at the grid point nearest Hood River."""
    messages = {}
    with open(path, "rb") as file:
        while (gid := eccodes.codes_grib_new_from_file(file)) is not None:
            try:
                nearest = eccodes.codes_grib_find_nearest(
                    gid, LOCATION["lat"], LOCATION["lon"] % 360
                )[0]
                messages[eccodes.codes_get(gid, "shortName")] = {
                    "value": nearest.value,
                    "lat": nearest.lat,
                    "lon": (nearest.lon + 180) % 360 - 180,
                    "steps": eccodes.codes_get(gid, "stepRange"),
                    "member": eccodes.codes_get(gid, "perturbationNumber"),
                }
            finally:
                eccodes.codes_release(gid)
    return messages


def fetch_lead_time(run, fxx):
    """Get the 6-hour values ending at `fxx` for every member."""
    values = {}
    with tempfile.TemporaryDirectory(prefix="gefs_") as tmp:
        with ThreadPoolExecutor(DOWNLOADS_PER_PROCESS) as pool:
            paths = pool.map(lambda m: download(run, fxx, m, SEARCH, tmp), MEMBERS)
            for member, path in zip(MEMBERS, paths):
                messages = read_point(path)
                path.unlink()

                # Never let a mislabelled or partial file into the ensemble.
                if set(messages) != VARIABLES:
                    raise RuntimeError(f"member {member} f{fxx:03d}: got {sorted(messages)}")
                for name, message in messages.items():
                    if message["member"] != member or message["steps"] != f"{fxx - 6}-{fxx}":
                        raise RuntimeError(f"member {member} f{fxx:03d}: wrong {name}: {message}")

                values[member] = {name: message["value"] for name, message in messages.items()}
    return fxx, values


def fetch_grid_point(run):
    """Describe the model grid point: where it is and how high its terrain is."""
    with tempfile.TemporaryDirectory(prefix="gefs_") as tmp:
        terrain = read_point(download(run, 0, 0, ":HGT:surface:", tmp))["orog"]
    return {
        "lat": terrain["lat"],
        "lon": terrain["lon"],
        "elevation_ft": round(terrain["value"] / 0.3048),
    }


def first_day_offset(run):
    """Hours from the start of the run to the start of its first full day."""
    return (DAY_START_UTC - run.hour) % 24


def find_latest_run(days):
    """Return the newest run for which every member has reached the last lead time."""
    now = datetime.now(timezone.utc)
    newest = now.replace(hour=now.hour // 6 * 6, minute=0, second=0, microsecond=0)
    for cycles_back in range(8):
        run = newest - timedelta(hours=6 * cycles_back)
        last = first_day_offset(run) + 24 * days

        def is_ready(member):
            herbie = open_herbie(run, last, member)
            return herbie.grib is not None and herbie.idx is not None

        # Check one member first so that a run that has not started is cheap to skip.
        if not is_ready(MEMBERS[-1]):
            continue
        with ThreadPoolExecutor(DOWNLOADS_PER_PROCESS) as pool:
            if all(pool.map(is_ready, MEMBERS)):
                return run
    raise RuntimeError("No complete GEFS run found in the last 48 hours")


def to_fahrenheit(kelvin):
    return (kelvin - 273.15) * 9 / 5 + 32


def summarize_day(run, start, lead_times):
    """Combine four 6-hour windows into one value per member for each variable."""
    windows = [lead_times[start + hours] for hours in (6, 12, 18, 24)]
    begins = run + timedelta(hours=start)
    day = {
        "date": f"{begins:%Y-%m-%d}",
        "high_f": [],
        "low_f": [],
        "rain_in": [],
        "snow_in": [],
    }
    for member in MEMBERS:
        values = [window[member] for window in windows]
        # csnow is the share of the window in which precipitation type was snow.
        snow_mm = sum(v["tp"] * v["csnow"] for v in values)
        rain_mm = sum(v["tp"] * (1 - v["csnow"]) for v in values)
        day["high_f"].append(round(to_fahrenheit(max(v["tmax"] for v in values)), 1))
        day["low_f"].append(round(to_fahrenheit(min(v["tmin"] for v in values)), 1))
        day["rain_in"].append(round(rain_mm / MM_PER_INCH, 3))
        day["snow_in"].append(round(snow_mm / MM_PER_INCH * SNOW_RATIO, 2))
    return day


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--days", type=int, default=7, choices=range(1, 10), metavar="1-9")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()

    started = time.time()
    run = find_latest_run(args.days)
    offset = first_day_offset(run)
    fxxs = range(offset + 6, offset + 24 * args.days + 1, 6)
    print(f"GEFS run {run:%Y-%m-%d %HZ}: {len(MEMBERS)} members x {len(fxxs)} lead times")

    lead_times = {}
    with ProcessPoolExecutor(PROCESSES) as pool:
        jobs = [pool.submit(fetch_lead_time, run, fxx) for fxx in fxxs]
        try:
            for job in as_completed(jobs):
                fxx, values = job.result()
                lead_times[fxx] = values
                done = f"{len(lead_times)}/{len(fxxs)}"
                print(f"  f{fxx:03d} done ({done}, {time.time() - started:.0f}s)", flush=True)
        except Exception:
            pool.shutdown(cancel_futures=True)
            raise

    forecast = {
        "model": "GEFS",
        "run": f"{run:%Y-%m-%dT%H:%MZ}",
        "generated": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%MZ}",
        "location": LOCATION,
        "grid_point": fetch_grid_point(run),
        "snow_ratio": SNOW_RATIO,
        "members": list(MEMBERS),
        "days": [
            summarize_day(run, offset + 24 * day, lead_times) for day in range(args.days)
        ],
    }

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(forecast) + "\n", encoding="utf-8")
    print(f"Saved {args.output} in {time.time() - started:.0f}s")


if __name__ == "__main__":
    main()
