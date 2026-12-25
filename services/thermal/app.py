#!/usr/bin/env python3
"""thermal: thermal cameras, satellite hotspots and InSAR over HTTP. See the package."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "platform", "sdk", "python"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from thermal.cli import main

if __name__ == "__main__":
    main()
