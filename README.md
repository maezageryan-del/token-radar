# Launch Ledger

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/maezageryan-del/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/maezageryan-del/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

An evidence-first pre-token radar. For every pre-token protocol in the snapshot it estimates
**what a launch could be worth**, **how likely a token looks from peer history**, and **whether
farming it pays after fees and carry** — and it puts every model term on trial out of sample
before letting it move a number. Terms that fail the trial, including shuffled-growth placebos,
are rejected in public on the dashboard.

## Run

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22+, standard library only, no network. Deterministic: the same snapshot produces a
byte-identical `board.json`. Output: `board.json`, an offline `dashboard/` (open
`dashboard/index.html`), `screenshots/`, and `dossier.json`.

## Methodology

**Classification.** Pre-token means no gecko id and no symbol. Bridges, liquid staking,
exchange products and versioned/wrapped names are set aside before ranking — their TVL belongs
to a parent product or someone else's token. The remaining pre-token protocols with TVL are
ranked and badged watchlist / off-list (above the $50m floor) / early. Every one of the 758
snapshot protocols lands in exactly one accounting bucket on the dashboard.

**Value if it launches.** Huber ridge regression of log10(market cap) on a size curve
(log10 TVL, centred at $100m) plus shrunk category effects, fitted at runtime on the 94
live-token protocols with a usable cap (bridges, liquid staking and exchanges excluded).
Huber weights stop a few moonshot cap/TVL ratios from bending the curve; the category penalty
shrinks thin categories toward ×1.

**Token odds.** Logistic ridge on 518 dated peers (327 with a token recorded): no-token age,
size, 7d growth, category group and a parent/versioned flag. This is a peer-record rate —
the share of comparable listed protocols that have a token — not a promise of a launch.
Implied value = value if it launches × token odds; the board ranks by implied value.

**Validation courts.** Three courts run at build time and render on the cover. Value terms are
kept only if fold RMSE falls on both hash folds and walk-forward median miss does not worsen;
odds terms only if Brier falls on both folds. Both courts include a shuffled-growth placebo.
A range court measures how often held-out launch values land inside the stated P25–P75 and
P10–P90 bands. Rank ranges and verdict stability come from 200 seeded bootstrap refits of
both models. The dashboard also refits both models in the browser from compact inputs and
checks its total against the board.

**Farm economics.** Default plan: $10,000 deposit, farmers collectively receive 7.5% of
implied value split by TVL share (floored at $50m), 12 weeks, 4% annual carry, 15 transactions
at cheapest-chain gas, 2.75 hands-on hours. *Farm now* clears fees and carry, *Marginal* clears
fees only, *Skip* clears neither. Each protocol gets a sensitivity matrix, break-evens, an
exit trigger, nearest priced peers with leave-one-out misses, and an 8-step category-aware
farm plan. Dashboard controls recompute verdicts live.

## Measured validation (snapshot 2026-11-14)

- 198 ranked (40 watchlist, 20 off-list, 138 early); 94 priced comps; 518 peers.
- Value model: intercept 7.16 at $100m TVL, slope 0.42, category factors ×0.78–×1.23.
  Walk-forward median miss 2.09×, leave-one-out 3.69×. Growth, age, chain count and the
  placebo were rejected.
- Token odds: fold Brier 0.183 / 0.172, AUC 0.787 / 0.824; walk-forward Brier 0.216,
  AUC 0.757. Chain count and the placebo were rejected.
- Range honesty: 50.0% of held-out values inside the stated 50% band, 79.2% inside the
  stated 80% band; 49.3% within ×3.
- Board: total implied $998m; #1 Steakhouse Financial at 61.5% odds and $39.3m implied;
  26 of the top 40 are watchlist. Verdicts at the default plan: 6 Farm now, 168 Marginal,
  24 Skip. The greedy $50k basket (five $10k Farm-now slots) expects about $63 net after
  carry for 13.75 hands-on hours — small, and reported as such.
- Verified locally: two runs produce byte-identical `board.json` and `dossier.json`; a
  foreign-cwd run with only `MAKEFUN_INPUT_DIR`/`MAKEFUN_OUTPUT_DIR` set exits 0; the
  browser refit of both models reproduces the board total to within 0.01%.

## Limitations

Peer-record odds are not a launch promise. One snapshot cannot see points programmes, team
intent or tokenomics. Launch values miss by roughly 2–3.7× at the median out of sample, so
implied values are an ordering tool with wide bands, not prices. Farm maths assumes a drop
share and TVL-share split real programmes may not follow, and gas is a per-chain estimate.
Nothing here is financial advice.

---

Entered on [make.fun](https://make.fun/bounty/token-radar-01) for the token-radar-01 bounty.
