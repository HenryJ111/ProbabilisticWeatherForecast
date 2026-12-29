"""Extract daily ECMWF ensemble values for Hood River, OR and save them as JSON.

Uses Herbie to find the ensemble files and their indexes, then downloads only the
fields we need for all 50 members, reads the grid point nearest to Hood River, and
combines them into daily high, low, rainfall and snowfall.

    uv run scripts/fetch_ecmwf.py            # latest complete run, 7 days
    uv run scripts/fetch_ecmwf.py --days 1   # quick test
"""

import argparse
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path

from common import DATA, LOCATION, SNOW_RATIO, first_day_offset, save_forecast, to_fahrenheit

import eccodes
import requests
from herbie import Herbie

MEMBERS = range(1, 51)  # all perturbed; the ensemble files have no control run
RESOLUTION = "0p25"  # Herbie defaults to 0p1, which is over four times the download
SOURCES = ["google", "aws", "azure"]

# Only the 00Z and 12Z runs go past 144 hours. Files come every 3 hours up to there
# and every 6 hours after it.
RUN_HOURS = 12
LEAD_TIMES = [*range(3, 145, 3), *range(150, 361, 6)]

METERS_PER_INCH = 0.0254

PROCESSES = 4  # eccodes is not safe to use from several threads at once
DOWNLOADS_PER_PROCESS = 5
ATTEMPTS = 4


def open_herbie(run, fxx, product="enfo", save_dir=None):
    kwargs = {"save_dir": save_dir} if save_dir else {}
    return Herbie(
        run.replace(tzinfo=None),
        model="ifs",
        product=product,
        resolution=RESOLUTION,
        fxx=fxx,
        priority=SOURCES,
        verbose=False,
        **kwargs,
    )


def retry(label, action):
    for attempt in range(1, ATTEMPTS + 1):
        try:
            return action()
        except Exception as error:
            if attempt == ATTEMPTS:
                raise RuntimeError(f"{label}: {error}") from error
            time.sleep(2**attempt)


def find_messages(run, fxx, names, product="enfo"):
    """Look up where the named surface fields are: a URL and a list of byte ranges."""
    # Herbie saves a copy of each index, so give it somewhere temporary.
    with tempfile.TemporaryDirectory(prefix="ecmwf_") as tmp:
        herbie = open_herbie(run, fxx, product, tmp)
        found = herbie.inventory(f":(?:{'|'.join(names)}):sfc:")
    return herbie.grib, list(zip(found.start_byte, found.end_byte))


def download(session, url, start, end):
    """Download one GRIB message. `end` is the byte after the last one."""
    response = session.get(url, headers={"Range": f"bytes={start}-{end - 1}"}, timeout=(10, 60))
    response.raise_for_status()
    message = response.content
    if len(message) != end - start or message[:4] != b"GRIB" or message[-4:] != b"7777":
        raise RuntimeError(f"incomplete message ({len(message)} of {end - start} bytes)")
    return message


def read_point(message):
    """Read a GRIB message at the grid point nearest Hood River."""
    gid = eccodes.codes_new_from_message(message)
    try:
        nearest = eccodes.codes_grib_find_nearest(gid, LOCATION["lat"], LOCATION["lon"] % 360)[0]
        binary, decimal = (eccodes.codes_get(gid, f"{base}ScaleFactor") for base in ("binary", "decimal"))
        return {
            "name": eccodes.codes_get(gid, "shortName"),
            "value": nearest.value,
            "rounding": 2.0**binary / 10.0**decimal / 2,  # the most that storing the value can have changed it
            "lat": nearest.lat,
            "lon": (nearest.lon + 180) % 360 - 180,
            "steps": eccodes.codes_get(gid, "stepRange"),
            "member": eccodes.codes_get(gid, "number") if eccodes.codes_is_defined(gid, "number") else None,
        }
    finally:
        eccodes.codes_release(gid)


def fields_at(fxx, offset):
    """The fields to get at a lead time: GRIB name -> (what it is, hours it covers).

    Highs and lows cover the hours since the previous file. Precipitation and snowfall
    are totals since the start of the run, so they are only needed where days meet.
    """
    fields = {}
    if fxx > offset:
        window = 3 if fxx <= 144 else 6
        fields[f"mx2t{window}"] = ("high", f"{fxx - window}-{fxx}")
        fields[f"mn2t{window}"] = ("low", f"{fxx - window}-{fxx}")
    if (fxx - offset) % 24 == 0:
        fields["tp"] = ("precipitation", f"0-{fxx}")
        fields["sf"] = ("snow", f"0-{fxx}")
    return fields


def fetch_lead_time(run, fxx, fields):
    """Get every field at one lead time for every member."""
    label = f"f{fxx:03d}"
    url, ranges = retry(f"{label} index", lambda: find_messages(run, fxx, fields))
    values = {member: {} for member in MEMBERS}
    with requests.Session() as session, ThreadPoolExecutor(DOWNLOADS_PER_PROCESS) as pool:
        messages = pool.map(lambda r: retry(label, lambda: download(session, url, *r)), ranges)
        for message in messages:
            point = read_point(message)
            kind, steps = fields[point["name"]]
            if point["steps"] != steps or kind in values[point["member"]]:
                raise RuntimeError(f"{label}: unexpected field: {point}")
            values[point["member"]][kind] = point["value"]
            if kind == "precipitation":
                values[point["member"]]["rounding"] = point["rounding"]

    # Never let a partial ensemble through.
    for member, found in values.items():
        missing = {kind for kind, _ in fields.values()} - set(found)
        if missing:
            raise RuntimeError(f"{label}: member {member} has no {sorted(missing)}")
    return fxx, values


def fetch_grid_point(run):
    """Describe the model grid point: where it is and how high its terrain is."""

    def terrain():
        url, [where] = find_messages(run, 0, ["z"], product="oper")
        with requests.Session() as session:
            return read_point(download(session, url, *where))

    point = retry("terrain", terrain)
    return {
        "lat": point["lat"],
        "lon": point["lon"],
        "elevation_ft": round(point["value"] / 9.80665 / 0.3048),  # from geopotential
    }


def lead_times_for(run, days):
    offset = first_day_offset(run)
    return [fxx for fxx in LEAD_TIMES if offset <= fxx <= offset + 24 * days]


def find_latest_run(days):
    """Return the newest 00Z or 12Z run that has every lead time we need."""
    now = datetime.now(timezone.utc)
    newest = now.replace(hour=now.hour // RUN_HOURS * RUN_HOURS, minute=0, second=0, microsecond=0)
    for runs_back in range(5):
        run = newest - timedelta(hours=RUN_HOURS * runs_back)
        fxxs = lead_times_for(run, days)

        def is_ready(fxx):
            herbie = open_herbie(run, fxx)
            return herbie.grib is not None and herbie.idx is not None

        # Check one file first so that a run that has not started is cheap to skip.
        if not is_ready(fxxs[-1]):
            continue
        with ThreadPoolExecutor(DOWNLOADS_PER_PROCESS) as pool:
            if all(pool.map(is_ready, fxxs)):
                return run
    raise RuntimeError("No complete ECMWF run found in the last 60 hours")


def summarize_day(run, start, lead_times):
    """Combine the fields from one day into one value per member for each variable."""
    windows = [values for fxx, values in lead_times.items() if start < fxx <= start + 24]
    first, last = lead_times[start], lead_times[start + 24]
    begins = run + timedelta(hours=start)
    day = {
        "date": f"{begins:%Y-%m-%d}",
        "high_f": [],
        "low_f": [],
        "rain_in": [],
        "snow_in": [],
    }
    for member in MEMBERS:
        total = last[member]["precipitation"] - first[member]["precipitation"]
        snow = last[member]["snow"] - first[member]["snow"]
        # Late in a run, totals can be stored in steps as coarse as 0.02 in. If rounding
        # alone could explain the rain, count it as none.
        rain = total - snow
        if rain <= first[member]["rounding"] + last[member]["rounding"]:
            rain = 0
        day["high_f"].append(round(to_fahrenheit(max(w[member]["high"] for w in windows)), 1))
        day["low_f"].append(round(to_fahrenheit(min(w[member]["low"] for w in windows)), 1))
        day["rain_in"].append(round(rain / METERS_PER_INCH, 3))
        day["snow_in"].append(round(max(0, snow) / METERS_PER_INCH * SNOW_RATIO, 2))
    return day


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--days", type=int, default=7, choices=range(1, 15), metavar="1-14")
    parser.add_argument("--output", type=Path, default=DATA / "ecmwf.json")
    args = parser.parse_args()

    started = time.time()
    run = find_latest_run(args.days)
    offset = first_day_offset(run)
    fxxs = lead_times_for(run, args.days)
    print(f"ECMWF run {run:%Y-%m-%d %HZ}: {len(MEMBERS)} members x {len(fxxs)} lead times")

    lead_times = {}
    with ProcessPoolExecutor(PROCESSES) as pool:
        jobs = [pool.submit(fetch_lead_time, run, fxx, fields_at(fxx, offset)) for fxx in fxxs]
        try:
            for job in as_completed(jobs):
                fxx, values = job.result()
                lead_times[fxx] = values
                done = f"{len(lead_times)}/{len(fxxs)}"
                print(f"  f{fxx:03d} done ({done}, {time.time() - started:.0f}s)", flush=True)
        except Exception:
            pool.shutdown(cancel_futures=True)
            raise

    days = [summarize_day(run, offset + 24 * day, lead_times) for day in range(args.days)]
    save_forecast(args.output, "ECMWF", run, fetch_grid_point(run), MEMBERS, days)
    print(f"Saved {args.output} in {time.time() - started:.0f}s")


if __name__ == "__main__":
    main()
