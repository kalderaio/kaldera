#!/usr/bin/env python3
"""deformation: daily GNSS positions, velocities, baselines, tilt, EDM and Mogi models over HTTP. See the package."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "platform", "sdk", "python"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from deformation.cli import main

if __name__ == "__main__":
    main()
