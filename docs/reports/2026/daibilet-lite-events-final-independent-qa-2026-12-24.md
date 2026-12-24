# DAIBILET Lite #208 — independent final Linux QA

Runtime exact perf HEAD `473fa8cec19db50795254105a27954b623154f36`. Only the test harness locally corrected: successive publishes sequence 2..7, real verified rollback to original full generation 1, watermark never decreases, no filesystem generation deletion/recreation and no PID restart between repeats; hash whitelist on each in-flight switch response. Original and patched harness, sampler and diff enclosed.

**Functional PASS. Peak PSS aggregate cells PASS 35/35. Full strict all-metric release criteria HOLD/owner decision.**

Same exact historic control 3,852 snapshot rows (03 Dec, SHA in receipt), frozen replay without production DB; functional audit emulates hydration, bench uses frozen slots. Runtime archive retained 14 Dec with matching tsx/pg/Prisma major versions, not a new full install of current lock; source exact. Linux Node 22.13.1, same isolated container 2CPU/3GiB and network off. No live database, API, Web, deployment or flag changes.

- 181/181 parity with zero mismatch, 2885 cards, 8944 slots, 11/11 audit scenarios (expired/stale/corrupt/missing/failure/rollback etc).
- Six actual cycles each on PID Lite 411 / R2 423; 13,440 measured matrix requests (32 per wave, C=1/4/8/16/32, 7 scenarios). Lite 0 failures; R2 4 (multi-city C32 repeats 2,3).
- Six publications 2..7 and six verified rollback to full generation1; 4301 in-flight responses checked, 0 unexpected, 0 switch error or fallback.
- External /proc smaps_rollup 21,008/20,822 samples, no read errors; requested 30ms, actual median34/p9536/max100/101ms. Absolute entire-run PSS 190.17/190.99 MiB, RSS 233.55/234.41 MiB. Peak samples are observed, not a theoretical continuous bound.
- Absolute max-over-six for each cell: Lite 165–176 vs R2 190–191 MiB, all 35 pass by 14–26 MiB. Each independently paired repeat is *not* universally better: 17/210 cells fail, max +15 MiB primarily initial warm-up. See JSON. All 35 median p95/p99 better; least advantage 32.43/31.33ms. Warm p95 10.84 vs 47.82ms; health p95 31.71 vs 513.37ms; switch median ~7.04s, 0 errors.
- Per-repeat peak *wave* PSS Lite 165,157,176,142,167,166 vs R2 175,187,190,190,190,191 MiB; no monotonic growth shown across six cycles. Entire-run absolute sampler peak includes transitions and idle. This does not prove no leak for all future workloads.
- **Remaining trade-offs:** idle 60s/120s Lite PSS 158/158 vs R2 113/114 MiB (+45/+44). Cold Lite 286.92 vs R2 122.19ms (+164.73); one post-wave heap median standup-concerts C32 66/65 MiB (peak heap passes). RSS idle 202 vs 156/158 MiB. Loaded city/facet cache working footprint, not observed accumulation. Owner may accept operational trade-offs explicitly, but do not mutate gate or claim strict PASS.
- #208 actual draft OPEN nonmergeable head 816648c85… (not tested perf). Perf +40 descendant; current base 1e79e815 has diverged 16 commits from common abe0eed6; only overlap package.json `test:ts`, preserve both test lists. Separate integration acceptance still required; no push/merge.

Container `dot-lite-473fa8ce-final` exited 0 and is removed; no dangling owned containers. No private catalog snapshot, runtime tar, full source archive or provider secrets in this package.

Evidence ZIP SHA-256 `290997939073b3da95c03777037f51b3c035cef9343a58300e2664f8e49765fd`; aggregate bench JSON `dc149db52b045ba4644d5357caaca35f903af4d9e40dd211fa74b2b33982db39`; audit JSON `372be9a1f288f7f244d2dd08765b7ced6cd8fc1ddf1f255f8cf76a827126f662`; raw external Lite `b884eea6368935d7f282e35c535808070c6ea401c1a7823392a58af94b68a76c`, R2 `d94396a79c39b4dcfee855975c5e16b3d897d236c75125478bc95cfcce7b33ce`. Source, proof and original data are distinct; package retained privately.
