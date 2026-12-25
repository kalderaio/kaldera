#!/usr/bin/env python3
"""rsam: 1-minute RSAM per station, published as derived streams. See the rsam package."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "platform", "sdk", "python"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from rsam.cli import main

if __name__ == "__main__":
    main()
