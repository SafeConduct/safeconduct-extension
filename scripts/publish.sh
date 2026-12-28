#!/usr/bin/env bash
# Publishes the zip that people unpack as a GitHub release. Run by .github/workflows/release.yml
# after `make check`; needs gh, GH_TOKEN, GITHUB_SHA and GITHUB_RUN_NUMBER.
set -euo pipefail

version=$(jq -er .version package.json)
tag="v$version"
# All tags, not `gh release view`: a failed request must stop here and not look like "no such release".
tags=$(gh api --paginate "repos/$GH_REPO/tags" --jq '.[].name')
if grep -qxF "$tag" <<<"$tags"; then tag="v$version-build.$GITHUB_RUN_NUMBER"; fi

# The same file name in every release, so one link always gives the latest.
cp "release/safeconduct-extension-$version.zip" release/safeconduct-extension.zip
gh release create "$tag" release/safeconduct-extension.zip --target "$GITHUB_SHA" --latest --title "$tag" \
  --notes "Download **safeconduct-extension.zip**, unpack it and load the folder. [How to install](https://github.com/$GH_REPO#install) · [What changed](https://github.com/$GH_REPO#what-changed)"
