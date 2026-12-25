#!/usr/bin/env python3
"""spectral: 1-minute SSAM, Frequency Index and DSAR per station, as derived streams. See the spectral package."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "platform", "sdk", "python"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from spectral.cli import main

if __name__ == "__main__":
    main()
