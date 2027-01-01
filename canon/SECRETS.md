# Secrets and credentials

Applies in full to every JovieInc repo and every agent, captain and thread.
Decider: `scripts/secret-ask.mjs`. Message check: `node lib/tim-ask.mjs --lint "the ask"`.
Eval: `evals/doctrine/secret-ask.json`.

Tim, 2026-12-19: "anytime we're setting secrets that need to go in Vercel and
GitHub, both of those can be done over CLI without exposing the credentials.
And that should have a path that does not involve me. And where OIDC is
available, we should be using that." The failure: jobs that could have shipped
overnight stopped for him to paste a credential into GitHub (Capy asking him to
set a Vercel token as a Dependabot secret).

## The rule, in order

1. **Does this consumer need the credential at all?** Code we did not write
   (Dependabot and fork PRs, dependency install scripts, merge-group candidates)
   gets no deploy or read token. Degrade the step and keep the binding check in
   a trusted context that already has the credential (the merge queue, a
   `workflow_run` on trusted code, a deploy job on `main`). Withholding is not
   weakening: the same gate still runs before anything lands.
2. **OIDC or workload identity where the provider offers it.** GitHub Actions
   OIDC to Vercel (`vercel/authenticate-cli-action`, an OIDC policy per
   repository and command), Cloudflare, AWS, GCP, npm trusted publishing; Vercel
   OIDC from functions to cloud providers. No stored long-lived token when a
   short-lived federated one works. An agent creates the trust policy itself
   with a credential it already holds (for example a one-shot workflow that uses
   the existing `VERCEL_TOKEN` to run `vercel oidc-policies create`), then removes
   the stored token once every consumer is on OIDC.
3. **Otherwise an agent sets the stored secret itself, CLI to CLI.** Pipe the
   value from its source store straight into the destination so it is never
   printed, logged, committed, echoed into a model's context, or put in chat, PR
   text or Linear:
   - `doppler secrets get NAME --plain | gh secret set NAME --repo O/R` (add
     `--app dependabot` only for a Dependabot secret, after rule 1 says the
     consumer needs it);
   - `doppler secrets get NAME --plain | vercel env add NAME production`;
   - a value minted by an API call an agent's credential can make goes into the
     pipe directly, never into a variable that is printed or a file that is kept.
   Read names and metadata only (`gh secret list`, `vercel env ls`); never decrypt
   or display a value to check it. Verify by running the consumer.
4. **Tim only when the secret can be minted solely by his own sign-in at the
   provider.** The ask names that one step (the provider, the page and the exact
   setting), says where the agent will pipe the result, and nothing else. Never
   "paste the token here" and never "add NAME to GitHub secrets" when an agent
   can do it.

Asking Tim to set or paste a credential that an agent can set is a failure, and
`lib/tim-ask.mjs --lint` flags it (`secret-ask-cli-settable`,
`secret-paste-in-chat`). Rotating a live credential follows the same pipe and
keeps a rollback (the old value stays valid until the consumer is verified).

Ratchet: the checks apply to new asks; asks already sent are not reopened. The
paydown is the move of each long-lived CI token to OIDC, owned by the Fleet
captain.
