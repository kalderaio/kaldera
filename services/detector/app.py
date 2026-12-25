#!/usr/bin/env python3
"""detector: automatic event detection, posted to the catalogue. See the detector package."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "platform", "sdk", "python"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from detector.cli import main

if __name__ == "__main__":
    main()
