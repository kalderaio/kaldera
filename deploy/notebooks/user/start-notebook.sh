#!/bin/sh
# Copies the starter notebooks into a new home once, then runs the single-user server with the spawner's arguments.
set -e
if [ ! -e "$HOME/starters" ]; then
  cp -R /opt/kaldera/starters "$HOME/starters"
fi
exec jupyterhub-singleuser "$@"
