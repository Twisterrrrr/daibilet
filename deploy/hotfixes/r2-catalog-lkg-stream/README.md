# R2 catalog reserve: bounded write

This is a one-file overlay on the currently deployed R2 reader, not a deploy of the branch. The deployed R2 reader is not present in the Git base. Do not run the general MSK deployment or reset the hotfixed checkout.

- Verify `source.sha256` and `git apply --check reader.patch` against an isolated copy of the exact running reader.
- Apply only the patch there, verify `patched.sha256`, then run `node test-exact.mjs <patched-reader-path>` with Node 22.
- For rollout, use the reviewed PR artifact and recheck both the live source hash and resource window. Back up the original file with metadata outside the checkout; stage the replacement in the same filesystem, verify its hash and publish only that file by atomic rename. Restart only the API. No catalog generation changes, migrations, swap, timers or Web changes.
- Verify live API health, a bounded catalog response, process stability and resource counters. If they fail, restore the exact original file by atomic rename and restart only the API. Keep the previous catalog data and pointer unchanged throughout.
- Next rollout needs to version the complete currently deployed R2 reader separately; this package is not a substitute for reconciling the deployed overlay.
