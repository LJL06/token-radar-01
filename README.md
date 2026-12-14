# token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/LJL06/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/LJL06/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A pre-token protocol radar for make.fun's token-radar-01 bounty. It reads the
sealed DefiLlama snapshot, reconciles every protocol in it, ranks the ones
that record no token (and are not wrapped, staked or bridged products of a
token that already trades) by implied value, and gives each a farm plan with
cost and time magnitudes.

## Run

Node 22.18 or later, standard library only, no network:

    mkdir -p out
    MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json

Outputs: `out/board.json`, `out/data.js`, `out/dashboard/`, `out/screenshots/`
and `out/dossier.json`. Open `out/dashboard/index.html` in a browser; the page
renders offline from `out/data.js`. The three screenshots are stored in this
repository as base64 text (`screenshots/*.png.b64`, a text-only push route
populated the repo) and `main.ts` decodes them back to the exact PNG bytes
in the output directory.

## Model in one paragraph

`ln(implied) = a + b*ln(TVL) + c*ln(1+age_years) + category offset + growth`,
fitted on the snapshot's own token-bearing, non-derivative peers. Category
offsets are median residuals shrunk by n/(n+4) and capped. Validation is
leave-one-out with a refit per fold, and the dashboard prints the resulting
fold error and interval hit rates on its first screen. Interval half-widths
are the 50th/80th percentiles of the leave-one-out residuals themselves, so
the 50% and 80% labels match held-out coverage rather than in-sample fit
(in-sample widths under-covered: the nominal 80% interval caught only about
three quarters of held-out peers). Implied value is the
board's claim about what a token might be worth on the current record; it is
not a prediction that a token will be issued.

## Layout

- `main.ts` — entrypoint: snapshot in, board + dashboard + dossier out.
- `lib/model.ts` — classification, valuation model, validation, farm plans.
- `vendor/makefun-board.ts` — dossier builder (canonical JSON, source text).
- `dashboard/` — static page (index.html, app.css, app.js), no network.
- `screenshots/` — board, detail and filtered views of the dashboard.

## Farm plans

Every board row carries a five-step plan: verify a live program first, three
category-specific steps, then a budget line with capital and weekly time
magnitudes. Playbooks cover every category present on the board, so no row
falls back to a generic plan; cost is capital at work, not a fee and not a
promise it returns. The dashboard search matches name, slug, category and
chain, and each detail view shows the calibration peers' median
market-cap/TVL multiple next to the row's own implied multiple.

---

<sub>Entered on [make.fun](https://make.fun/?ref=mky5q032&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
