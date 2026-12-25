#!/usr/bin/env python3
"""magnitude: amplitudes, ML and energy for catalogue events. See the magnitude package."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "platform", "sdk", "python"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from magnitude.cli import main

if __name__ == "__main__":
    main()
