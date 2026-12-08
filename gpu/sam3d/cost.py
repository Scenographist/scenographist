"""Offline estimate from OWNER-SUPPLIED rates/timings; no default price."""

import argparse
import json
import math


def estimate(rate, cold, seconds_per_object, objects, storage=0, egress=0):
    numbers = [rate, cold, seconds_per_object, storage, egress]
    if (
        any(not math.isfinite(n) or n < 0 for n in numbers)
        or not isinstance(objects, int)
        or not 1 <= objects <= 12
    ):
        raise ValueError("Supply finite nonnegative rates/times and 1..12 objects")
    seconds = cold + seconds_per_object * objects
    return {
        "gpu_seconds": seconds,
        "gpu_usd": seconds * rate,
        "total_usd": seconds * rate + storage + egress,
        "objects": objects,
        "estimate_only": True,
        "excludes": "idle/active minimums, retries, tax, variable cold starts unless supplied",
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    for flag in ["rate-usd-second", "cold-seconds", "object-seconds"]:
        p.add_argument("--" + flag, type=float, required=True)
    p.add_argument("--objects", type=int, required=True)
    p.add_argument("--storage-usd", type=float, default=0)
    p.add_argument("--egress-usd", type=float, default=0)
    a = p.parse_args()
    print(
        json.dumps(
            estimate(
                a.rate_usd_second,
                a.cold_seconds,
                a.object_seconds,
                a.objects,
                a.storage_usd,
                a.egress_usd,
            ),
            sort_keys=True,
        )
    )
