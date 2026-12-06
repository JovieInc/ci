# App Store Connect API key

The action creates a JSON key in a fresh private directory under `RUNNER_TEMP`.
Use the `path` output for Fastlane; the post-action deletes the key when the job
ends. `output-path` accepts a filename only (default `api_key.json`). Consumers
upgrading from a checkout-relative path must switch to the output in the same PR.

```yaml
- uses: JovieInc/ci/actions/asc-api-key@<full-commit-sha>
  id: asc-key
  with:
    key-id: ${{ secrets.ASC_KEY_ID }}
    issuer-id: ${{ secrets.ASC_ISSUER_ID }}
    key-content: ${{ secrets.ASC_KEY_BASE64 }}
- name: Release
  env:
    APP_STORE_CONNECT_API_KEY_PATH: ${{ steps.asc-key.outputs.path }}
  run: bundle exec fastlane release
```

The key ID must contain ten alphanumeric characters, the issuer ID must be a UUID,
and key content must be canonical base64. Invalid values fail before file creation.
