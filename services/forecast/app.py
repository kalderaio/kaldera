#!/usr/bin/env python3
"""forecast: failure forecasts from inverse rate and ambient-noise dv/v over HTTP. See the package."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "platform", "sdk", "python"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from forecast.cli import main

if __name__ == "__main__":
    main()
