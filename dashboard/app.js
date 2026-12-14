// Token Radar dashboard: renders window.RADAR (written by main.ts from the
// sealed snapshot) with no network, no framework and no hardcoded protocol.
// Sortable board, category / tier / TVL / difficulty filters, and a detail
// drawer per protocol showing the value decomposition and the farm plan.
(function () {
  'use strict';
  var R = window.RADAR;
  var rows = R.rows.slice();
  var state = { sortKey: 'rank', sortDir: 1, search: '', category: '', tier: '', tvl: '', difficulty: '', watch: false };

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function money(v) {
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(0) + 'K';
    return '$' + Math.round(v);
  }
  function pct(v) {
    if (v === null || v === undefined) return '—';
    return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
  }
  function tierBadge(r) {
    if (r.tier === 'house_watchlist') return '<span class="badge watch">watchlist</span>';
    if (r.tier === 'above_floor_unlisted') return '<span class="badge unlisted">above floor · unlisted</span>';
    return '<span class="badge early">early</span>';
  }

  // First screen is evidence: coverage, reconciliation and out-of-sample
  // error before any ranking, so the board's claims can be weighed at once.
  function renderEvidence() {
    var v = R.validation;
    var stats = [
      [R.protocols_total, 'protocols reconciled — every one accounted for below', ''],
      [R.board_rows, 'board rows ranked by implied value', ''],
      [R.watchlist_covered + ' / ' + R.watchlist_size, 'house watchlist covered', ''],
      [R.early_size, 'early protocols below the $50M floor', ''],
      [v.median_fold_error.toFixed(2) + '×', 'median leave-one-out fold error on ' + v.n + ' token peers — this market is noisy', 'warn'],
      [Math.round(v.interval80_hit_rate * 100) + '%', 'of held-out peers land inside the 80% interval — its width is set from leave-one-out residuals so the label matches coverage', 'warn'],
    ];
    document.getElementById('evidence').innerHTML = stats.map(function (s) {
      return '<div class="stat ' + s[2] + '"><b>' + esc(s[0]) + '</b><span>' + esc(s[1]) + '</span></div>';
    }).join('');
  }

  var COLUMNS = [
    { key: 'rank', label: '#', num: true },
    { key: 'name', label: 'Protocol' },
    { key: 'category', label: 'Category' },
    { key: 'tvl_usd', label: 'TVL', num: true },
    { key: 'change_7d', label: '7d', num: true },
    { key: 'age_days', label: 'Tracked', num: true },
    { key: 'implied_value_usd', label: 'Implied value', num: true },
    { key: 'implied_multiple_of_tvl', label: '× TVL', num: true },
    { key: 'farm_difficulty', label: 'Farm' },
  ];

  function renderHead() {
    document.getElementById('head-row').innerHTML = COLUMNS.map(function (c) {
      var arrow = state.sortKey === c.key
        ? ' <span class="arrow">' + (state.sortDir > 0 ? '▲' : '▼') + '</span>' : '';
      return '<th data-key="' + c.key + '"' + (c.num ? ' class="num"' : '') + '>'
        + esc(c.label) + arrow + '</th>';
    }).join('');
    Array.prototype.forEach.call(document.querySelectorAll('#head-row th'), function (th) {
      th.addEventListener('click', function () {
        var key = th.getAttribute('data-key');
        if (state.sortKey === key) state.sortDir = -state.sortDir;
        else { state.sortKey = key; state.sortDir = key === 'name' || key === 'category' ? 1 : -1; }
        if (key === 'rank') state.sortDir = state.sortDir === 0 ? 1 : state.sortDir;
        renderHead(); renderRows();
      });
    });
  }

  function filtered() {
    return rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.category && r.category !== state.category) return false;
      if (state.tier && r.tier !== state.tier) return false;
      if (state.difficulty && r.farm_difficulty.indexOf(state.difficulty) !== 0) return false;
      if (state.tvl) {
        var parts = state.tvl.split('-');
        if (parts.length === 1 && r.tvl_usd < Number(parts[0])) return false;
        if (parts.length === 2 && (r.tvl_usd < Number(parts[0]) || r.tvl_usd >= Number(parts[1]))) return false;
      }
      if (state.search) {
        var hay = (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(state.search.toLowerCase()) === -1) return false;
      }
      return true;
    });
  }

  function renderRows() {
    var list = filtered();
    var key = state.sortKey;
    list.sort(function (a, b) {
      var x = a[key], y = b[key];
      if (x === null || x === undefined) x = typeof y === 'number' ? -Infinity : '';
      if (y === null || y === undefined) y = typeof x === 'number' ? -Infinity : '';
      var cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return cmp * state.sortDir || a.rank - b.rank;
    });
    document.getElementById('count').textContent =
      'Showing ' + list.length + ' of ' + rows.length + ' protocols';
    document.getElementById('rows').innerHTML = list.map(function (r) {
      var change = r.change_7d === null ? '—'
        : '<span class="' + (r.change_7d >= 0 ? 'pos' : 'neg') + '">' + pct(r.change_7d) + '</span>';
      var age = r.age_days === null ? '—' : Math.round(r.age_days / 30.44) + ' mo';
      return '<tr data-slug="' + esc(r.slug) + '">'
        + '<td class="num rank">' + r.rank + '</td>'
        + '<td><span class="name">' + esc(r.name) + '</span> ' + tierBadge(r)
        + '<span class="slug">' + esc(r.slug) + ' · ' + esc(r.chains.join(', ')) + '</span></td>'
        + '<td>' + esc(r.category || '—') + '</td>'
        + '<td class="num">' + money(r.tvl_usd) + '</td>'
        + '<td class="num">' + change + '</td>'
        + '<td class="num">' + age + '</td>'
        + '<td class="num"><span class="implied">' + money(r.implied_value_usd) + '</span>'
        + '<span class="interval">50% ' + money(r.interval50_usd[0]) + '–' + money(r.interval50_usd[1]) + '</span></td>'
        + '<td class="num">' + r.implied_multiple_of_tvl.toFixed(2) + '×</td>'
        + '<td>' + esc(r.farm_difficulty.split(':')[0]) + '<span class="interval">'
        + esc(r.farm_cost_magnitude.replace(' working capital', '')) + '</span></td>'
        + '</tr>';
    }).join('');
    Array.prototype.forEach.call(document.querySelectorAll('#rows tr'), function (tr) {
      tr.addEventListener('click', function () { openDetail(tr.getAttribute('data-slug')); });
    });
  }

  function contribBars(r) {
    var parts = [
      ['Size: a + b·ln(TVL)', r.contributions.size],
      ['Age tracked', r.contributions.age],
      ['Category offset', r.contributions.category],
      ['7d growth', r.contributions.growth],
    ];
    // Bars are scaled among the adjustment terms; the size term is the
    // baseline (a + b*ln TVL) and would flatten every other bar to nothing.
    var max = Math.max.apply(null, parts.slice(1).map(function (p) { return Math.abs(p[1]); }).concat([0.001]));
    return '<div class="contrib">' + parts.map(function (p, i) {
      var w = i === 0 ? 100 : Math.round(Math.abs(p[1]) / max * 100);
      var left = p[1] < 0 ? 100 - w : 0;
      return '<div class="row"><span>' + esc(p[0]) + '</span>'
        + '<span class="bar"><span class="fill' + (p[1] < 0 ? ' neg' : '')
        + '" style="left:' + left + '%;width:' + w + '%"></span></span>'
        + '<span class="val">' + (p[1] >= 0 ? '+' : '') + p[1].toFixed(2) + ' log</span></div>';
    }).join('') + '</div>';
  }

  function openDetail(slug) {
    var r = rows.filter(function (x) { return x.slug === slug; })[0];
    if (!r) return;
    var drawer = document.getElementById('drawer');
    var facts = [
      ['Rank', '#' + r.rank + ' of ' + rows.length],
      ['Tier', r.tier.replace(/_/g, ' ')],
      ['Category', r.category || '—'],
      ['Chains', r.chains.join(', ')],
      ['TVL', money(r.tvl_usd)],
      ['TVL change 7d', pct(r.change_7d)],
      ['Tracked since', r.listed_at || 'not recorded'],
      ['Age', r.age_days === null ? '—' : r.age_days + ' days'],
      ['Calibration peers', r.calibration_peers + ' in category'],
      ['Category offset', (r.category_offset >= 0 ? '+' : '') + r.category_offset.toFixed(2) + ' log'],
      ['Peer median multiple', R.calibration.median_multiple_of_tvl.toFixed(2) + '× TVL across ' + R.calibration.n + ' token peers'],
    ];
    drawer.innerHTML =
      '<button class="close" id="drawer-close">Close ✕</button>'
      + '<p class="kicker">Rank #' + r.rank + ' · ' + esc(r.category || 'uncategorised') + '</p>'
      + '<h2>' + esc(r.name) + '</h2>'
      + '<p>' + tierBadge(r) + ' <span class="slug">' + esc(r.slug)
      + ' — records no token in the snapshot; that is not proof it has none.</span></p>'
      + '<h3>Implied value if a token launched on this record</h3>'
      + '<div class="big-value">' + money(r.implied_value_usd) + '</div>'
      + '<p>' + r.implied_multiple_of_tvl.toFixed(2) + '× TVL · 50% interval '
      + money(r.interval50_usd[0]) + '–' + money(r.interval50_usd[1])
      + ' · 80% interval ' + money(r.interval80_usd[0]) + '–' + money(r.interval80_usd[1])
      + '. Intervals come from calibration residuals; leave-one-out error is on the first screen.</p>'
      + '<h3>Farm plan — ' + esc(r.farm_cost_magnitude) + ', ' + esc(r.farm_time_magnitude) + '</h3>'
      + '<p>Difficulty: ' + esc(r.farm_difficulty) + '. The snapshot carries no points or '
      + 'eligibility data, so step one is always to verify a live program exists.</p>'
      + '<ol class="farm">' + r.farm_steps.map(function (s) {
          return '<li>' + esc(s) + '</li>';
        }).join('') + '</ol>'
      + '<h3>Where the number comes from</h3>' + contribBars(r)
      + '<div class="facts">' + facts.map(function (f) {
          return '<div><span>' + esc(f[0]) + '</span><b>' + esc(f[1]) + '</b></div>';
        }).join('') + '</div>'
      + '<h3>Risk flags</h3>'
      + (r.risk_flags.length
        ? '<ul class="risk">' + r.risk_flags.map(function (f) {
            return '<li>' + esc(f) + '</li>';
          }).join('') + '</ul>'
        : '<p>None raised from the snapshot fields.</p>');
    drawer.hidden = false;
    document.getElementById('scrim').hidden = false;
    drawer.scrollTop = 0;
    document.getElementById('drawer-close').addEventListener('click', closeDetail);
  }
  function closeDetail() {
    document.getElementById('drawer').hidden = true;
    document.getElementById('scrim').hidden = true;
  }
  document.getElementById('scrim').addEventListener('click', closeDetail);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });

  function renderMethod() {
    var m = R.model, v = R.validation, rec = R.reconciliation;
    var reasons = [
      ['On the board (no token recorded, non-derivative)', rec.no_token_recorded_non_derivative || 0],
      ['Set aside: token already recorded', rec.token_recorded || 0],
      ['Set aside: derivative category (bridge / liquid staking / CEX)', rec.derivative_category || 0],
      ['Set aside: version-marker name', rec.version_marker || 0],
      ['Set aside: wrapped / staked name', rec.wrapped_staked_name || 0],
      ['Set aside: exchange product name', rec.exchange_product || 0],
    ];
    var offsets = Object.keys(m.category_offsets).sort().map(function (cat) {
      var o = m.category_offsets[cat];
      return '<tr><td>' + esc(cat) + '</td><td class="num">' + o.n + '</td>'
        + '<td class="num">' + (o.offset >= 0 ? '+' : '') + o.offset.toFixed(2) + '</td></tr>';
    }).join('');
    document.getElementById('method').innerHTML =
      '<div class="card"><h2>Every protocol accounted for</h2>'
      + '<p>Snapshot as of ' + esc(R.as_of) + ' (' + esc(R.source) + '). '
      + 'The watchlist floor is $' + (R.floor_usd / 1e6) + 'M; it is a floor, never a ceiling — '
      + R.early_size + ' board rows sit below it and ' + R.above_floor_unlisted
      + ' above it were left off the house list and are flagged row by row.</p><ul>'
      + reasons.map(function (x) { return '<li>' + esc(x[0]) + ': <b>' + x[1] + '</b></li>'; }).join('')
      + '</ul><p>Total: ' + R.protocols_total + '. Protocols whose token already trades are '
      + 'separated from pre-token ones by the snapshot record itself, never by name.</p></div>'
      + '<div class="card"><h2>The value model</h2>'
      + '<p class="formula">' + esc(m.form) + '</p>'
      + '<p>Fitted on ' + R.calibration.n + ' token-bearing, non-derivative peers with a positive '
      + 'market cap (of ' + R.calibration.token_recorded_total + ' token-recorded protocols; '
      + R.calibration.token_recorded_no_positive_mcap + ' record no positive cap and cannot calibrate). '
      + 'a = ' + m.a.toFixed(3) + ', b = ' + m.b.toFixed(3) + ' (size is a power law, because '
      + 'market-cap/TVL falls with scale), c = ' + m.c.toFixed(3) + ' for years tracked. '
      + 'Category offsets are median residuals shrunk by n/(n+' + m.category_shrink_k + ') and capped at ±'
      + m.category_offset_cap + ' log, so one loud peer cannot move a category far.</p>'
      + '<p>Leave-one-out, refitting every fold: median fold error ' + v.median_fold_error.toFixed(2)
      + '×, 75th percentile ' + v.p75_fold_error.toFixed(2) + '×, 50% interval hit '
      + Math.round(v.interval50_hit_rate * 100) + '%, 80% interval hit '
      + Math.round(v.interval80_hit_rate * 100) + '%. Interval half-widths are the 50th and 80th '
      + 'percentiles of those held-out residuals, not of the in-sample fit, so the labels match '
      + 'held-out coverage. That is the honest precision of this board: '
      + 'use the ranking and the intervals, not the point value.</p></div>'
      + '<div class="card"><h2>Category offsets</h2>'
      + '<p>Log points added per category, with the number of calibration peers behind each. '
      + 'Thin categories are shrunk toward zero and flagged on their rows.</p>'
      + '<table><thead><tr><th>Category</th><th class="num">Peers</th><th class="num">Offset</th></tr></thead>'
      + '<tbody>' + offsets + '</tbody></table></div>';
  }

  function bindControls() {
    var cats = [];
    rows.forEach(function (r) { if (r.category && cats.indexOf(r.category) === -1) cats.push(r.category); });
    cats.sort();
    var sel = document.getElementById('f-category');
    sel.innerHTML = '<option value="">All categories</option>' + cats.map(function (c) {
      return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
    }).join('');
    function on(id, fn) {
      document.getElementById(id).addEventListener('input', function (e) { fn(e.target); renderRows(); });
      document.getElementById(id).addEventListener('change', function (e) { fn(e.target); renderRows(); });
    }
    on('f-search', function (el) { state.search = el.value; });
    on('f-category', function (el) { state.category = el.value; });
    on('f-tier', function (el) { state.tier = el.value; });
    on('f-tvl', function (el) { state.tvl = el.value; });
    on('f-difficulty', function (el) { state.difficulty = el.value; });
    on('f-watch', function (el) { state.watch = el.checked; });
  }

  // Deep links used for the hand-in screenshots and for sharing a view:
  // #detail=<slug>, #category=<name>, #tier=<tier>, #watchlist=1
  function applyHash() {
    var hash = location.hash.replace(/^#/, '');
    hash.split('&').forEach(function (pair) {
      var kv = pair.split('=');
      if (kv.length !== 2) return;
      var value = decodeURIComponent(kv[1]);
      if (kv[0] === 'category') { state.category = value; document.getElementById('f-category').value = value; }
      if (kv[0] === 'tier') { state.tier = value; document.getElementById('f-tier').value = value; }
      if (kv[0] === 'difficulty') { state.difficulty = value; document.getElementById('f-difficulty').value = value; }
      if (kv[0] === 'watchlist' && value === '1') { state.watch = true; document.getElementById('f-watch').checked = true; }
      if (kv[0] === 'detail') setTimeout(function () { openDetail(value); }, 30);
    });
  }

  renderEvidence();
  bindControls();
  renderHead();
  applyHash();
  renderRows();
  renderMethod();
})();
