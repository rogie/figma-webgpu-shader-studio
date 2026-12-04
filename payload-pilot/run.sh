#!/bin/sh
set -e
mkdir -p /tmp/cache
NODE_ENV=production exec node server.js
