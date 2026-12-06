# Slop guard baseline updates

The action runs analyzers with `GH_TOKEN`, `GITHUB_TOKEN`, and `INPUT_TOKEN`
cleared. `auto-shrink: true` prepares a JSON proposal and exposes `proposal-path`
and `proposal-digest`. The deprecated `token` input is unused. No write token may
be supplied to the analyzer job.

Upload the proposal as an artifact, then call the shared publisher in a separate
job. The publisher starts on a fresh runner, checks out only its pinned shared
implementation, reads the artifact as JSON data, and independently verifies the
repository, base/head SHAs, current branch head, policy path, digest, and every
shrink before writing. Fork pull requests do not publish. A stale head fails and
requires a new analysis.

Use the same reviewed full commit SHA for both references:

```yaml
jobs:
  guard:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
    outputs:
      proposal-digest: ${{ steps.guard.outputs.proposal-digest }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with: { persist-credentials: false }
      # Run the consumer's usual Node setup and dependency install here.
      - uses: JovieInc/ci/actions/slop-guard@<full-commit-sha>
        id: guard
        with: { auto-shrink: 'true' }
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9
        if: steps.guard.outputs.proposal-path != ''
        with:
          name: slop-${{ github.run_id }}-${{ github.run_attempt }}
          path: ${{ steps.guard.outputs.proposal-path }}
          if-no-files-found: error
  publish:
    needs: guard
    if: needs.guard.outputs.proposal-digest != ''
    permissions:
      contents: write
      actions: read
    uses: JovieInc/ci/.github/workflows/slop-guard-publish.yml@<full-commit-sha>
    with:
      proposal-artifact: slop-${{ github.run_id }}-${{ github.run_attempt }}
      proposal-digest: ${{ needs.guard.outputs.proposal-digest }}
```
