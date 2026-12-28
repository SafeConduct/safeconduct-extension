# The toolbox: Node, Playwright's Chromium and zip. Everything in this repository
# (install, build, tests) runs inside it, so nothing is installed on the machine.
FROM mcr.microsoft.com/playwright:v1.66.0-noble
RUN apt-get update \
 && apt-get install -y --no-install-recommends zip \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /work
