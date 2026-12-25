#!/usr/bin/env python3
"""mlpicker: PhaseNet phase picking as a second automatic detector. See the mlpicker package."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "platform", "sdk", "python"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mlpicker.cli import main

if __name__ == "__main__":
    main()
