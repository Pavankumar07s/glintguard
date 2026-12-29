# How changes reach people

| | Test | Production |
|---|---|---|
| Branch | `room-view` (until the Final), feature branches | `master` |
| App | "GlintGuard R3", next to the real one, public debug key | "GlintGuard", our own release key |
| Starts | by itself, when app code is pushed | by hand: Actions → Release → Run workflow |
| Who may | everyone with write access | only the owner, who approves it once more |
| Result | proof that it builds; the APK too, when `SHARE_TEST_APK` is `yes` | a **draft** release that nobody sees until it is published by hand |

**Every push and pull request (`ci.yml`)**: nothing private in the repo, types, app tests, no new lint errors, and every `tools/test_*.py` on its own
machine. A new Python test file is found by itself. `master` only takes pull requests whose "All checks passed" is green.

**The way of a change:** branch → pull request → green checks → merge. For a release: pull request into `master`, then the Release workflow, then look at
the draft, install its APK over the old version on a phone, and only then publish it.

**What the checks can't do:** camera, torch and heat. A green check never replaces a scan with a phone in a dark room.

## Not switched on yet
- **No release before the Final is over** (2–3 January 2027).
- **`SHARE_TEST_APK`** is not set, for the same reason: everyone with a GitHub account can download the files of a public repository.
- **The release key is not on GitHub.** Without it the Release workflow stops at its first step. The owner alone decides that. To add it:
  Settings → Environments → production → secrets `RELEASE_KEYSTORE_BASE64` (`base64 -w0` of the keystore) and `RELEASE_KEYSTORE_PASS`.
  Never as a secret of the whole repository: then every branch could read it.

## Lint
There were 87 errors when this was made. `.github/lint-limit` is the number that is allowed. It may only go down.
