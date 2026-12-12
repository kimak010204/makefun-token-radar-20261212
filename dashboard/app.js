// Token Launch Radar dashboard. All data arrives in window.RADAR (data.js, written by
// main.ts from the sealed snapshot); this page only renders, sorts, filters and explains.
// No network, no framework. State lives in the URL hash so a view can be linked:
//   #p=<slug>            open a protocol's detail
//   #view=live|model     switch tabs
//   #cat=..&cohort=..&q=..&chain=..&sort=..   board filters
(function () {
  'use strict';
  var D = window.RADAR;
  if (!D) {
    document.getElementById('rows').innerHTML =
      '<tr><td colspan="8">Radar data failed to load (data.js missing).</td></tr>';
    return;
  }

  // ---------------------------------------------------------- formatting helpers
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function money(n) {
    if (n == null) return '—';
    var abs = Math.abs(n);
    if (abs >= 1e9) return '$' + trim(n / 1e9) + 'B';
    if (abs >= 1e6) return '$' + trim(n / 1e6) + 'M';
    if (abs >= 1e3) return '$' + trim(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function trim(n) {
    return n >= 100 ? String(Math.round(n)) : String(Math.round(n * 10) / 10);
  }
  function moneyFull(n) {
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function pct(n) {
    if (n == null) return '<span class="flat">n/a</span>';
    var cls = n > 0.05 ? 'up' : n < -0.05 ? 'down' : 'flat';
    var sign = n > 0 ? '+' : '';
    return '<span class="' + cls + '">' + sign + (Math.round(n * 10) / 10) + '%</span>';
  }
  function ageLabel(days) {
    if (days == null) return 'unknown';
    if (days >= 730) return (Math.round(days / 36.5) / 10) + ' yrs';
    if (days >= 60) return Math.round(days / 30.4) + ' mo';
    return days + ' d';
  }
  function chainsLabel(chains) {
    if (!chains || chains.length === 0) return '';
    var shown = chains.slice(0, 3).join(' · ');
    return chains.length > 3 ? shown + ' +' + (chains.length - 3) : shown;
  }

  // ---------------------------------------------------------- header + stats
  var watchCount = D.rows.filter(function (r) { return r.watchlist; }).length;
  var earlyCount = D.rows.length - watchCount;
  var topImplied = D.rows.length ? D.rows[0].implied_value_usd : 0;
  var boardTvl = D.rows.reduce(function (sum, r) { return sum + r.tvl_usd; }, 0);

  document.getElementById('snapshot-meta').innerHTML =
    'Snapshot <strong>' + esc(D.as_of) + '</strong><br>' +
    esc(D.protocol_count) + ' protocols · watchlist floor ' + money(D.floor_usd);
  document.getElementById('foot-source').textContent =
    'Data: ' + D.source + '. Board computed by the entry program from that snapshot alone.';

  document.getElementById('stats').innerHTML = [
    stat(D.rows.length, 'pre-token protocols ranked', watchCount + ' watchlist + ' + earlyCount + ' beyond it'),
    stat(watchCount + '/' + D.watchlist_size, 'watchlist covered', 'every ≥$50M no-token protocol'),
    stat(money(boardTvl), 'TVL under the radar', 'across the ranked board'),
    stat(D.calibration.sample_size, 'live peers calibrating', 'global median mcap/TVL ' + D.calibration.global_median_ratio + '×'),
    stat(money(topImplied), 'top implied value', D.rows.length ? D.rows[0].name + ' at rank 1' : ''),
  ].join('');
  function stat(value, label, sub) {
    return '<div class="stat"><div class="value">' + esc(value) + '</div>' +
      '<div class="label">' + esc(label) + '</div>' +
      '<div class="sub">' + esc(sub) + '</div></div>';
  }

  // ---------------------------------------------------------- state from the hash
  function hashParams() {
    var out = {};
    location.hash.replace(/^#/, '').split('&').forEach(function (pair) {
      var at = pair.indexOf('=');
      if (at > 0) out[pair.slice(0, at)] = decodeURIComponent(pair.slice(at + 1));
    });
    return out;
  }
  var initial = hashParams();
  var state = {
    view: initial.view || 'board',
    q: initial.q || '',
    category: initial.cat || 'all',
    cohort: initial.cohort || 'all',
    chain: initial.chain || 'all',
    sort: initial.sort || 'rank',
    selected: initial.p || (D.rows.length ? D.rows[0].slug : null),
  };

  function writeHash() {
    var parts = [];
    if (state.view !== 'board') parts.push('view=' + state.view);
    if (state.selected) parts.push('p=' + encodeURIComponent(state.selected));
    if (state.category !== 'all') parts.push('cat=' + encodeURIComponent(state.category));
    if (state.cohort !== 'all') parts.push('cohort=' + state.cohort);
    if (state.chain !== 'all') parts.push('chain=' + encodeURIComponent(state.chain));
    if (state.q) parts.push('q=' + encodeURIComponent(state.q));
    if (state.sort !== 'rank') parts.push('sort=' + state.sort);
    history.replaceState(null, '', parts.length ? '#' + parts.join('&') : location.pathname);
  }

  // ---------------------------------------------------------- filter controls
  var categories = unique(D.rows.map(function (r) { return r.category || 'Uncategorised'; }));
  var chains = unique([].concat.apply([], D.rows.map(function (r) { return r.chains; })));
  function unique(list) {
    var seen = {}, out = [];
    list.forEach(function (v) { if (!seen[v]) { seen[v] = 1; out.push(v); } });
    return out.sort();
  }
  fillSelect('f-category', categories, 'All categories');
  fillSelect('f-chain', chains, 'All chains');
  function fillSelect(id, values, allLabel) {
    var el = document.getElementById(id);
    el.innerHTML = '<option value="all">' + esc(allLabel) + '</option>' +
      values.map(function (v) { return '<option value="' + esc(v) + '">' + esc(v) + '</option>'; }).join('');
  }
  var qEl = document.getElementById('q');
  var catEl = document.getElementById('f-category');
  var cohortEl = document.getElementById('f-cohort');
  var chainEl = document.getElementById('f-chain');
  var sortEl = document.getElementById('f-sort');
  qEl.value = state.q;
  catEl.value = state.category;
  cohortEl.value = state.cohort;
  chainEl.value = state.chain;
  sortEl.value = state.sort;

  qEl.addEventListener('input', function () { state.q = qEl.value; renderBoard(); });
  catEl.addEventListener('change', function () { state.category = catEl.value; renderBoard(); });
  cohortEl.addEventListener('change', function () { state.cohort = cohortEl.value; renderBoard(); });
  chainEl.addEventListener('change', function () { state.chain = chainEl.value; renderBoard(); });
  sortEl.addEventListener('change', function () { state.sort = sortEl.value; renderBoard(); });
  document.querySelectorAll('th.sortable').forEach(function (th) {
    th.addEventListener('click', function () {
      state.sort = th.getAttribute('data-sort');
      sortEl.value = state.sort;
      renderBoard();
    });
  });

  // ---------------------------------------------------------- the board
  var SORTS = {
    rank: function (a, b) { return a.rank - b.rank; },
    tvl: function (a, b) { return b.tvl_usd - a.tvl_usd || a.rank - b.rank; },
    change: function (a, b) { return (b.change_7d == null ? -1e9 : b.change_7d) - (a.change_7d == null ? -1e9 : a.change_7d) || a.rank - b.rank; },
    age: function (a, b) { return (b.age_days || 0) - (a.age_days || 0) || a.rank - b.rank; },
    multiple: function (a, b) { return b.valuation.category_multiple - a.valuation.category_multiple || a.rank - b.rank; },
  };

  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    return D.rows.filter(function (r) {
      if (state.category !== 'all' && (r.category || 'Uncategorised') !== state.category) return false;
      if (state.cohort === 'watchlist' && !r.watchlist) return false;
      if (state.cohort === 'early' && r.watchlist) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) === -1) return false;
      if (q) {
        var hay = (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    }).sort(SORTS[state.sort] || SORTS.rank);
  }

  function renderBoard() {
    var rows = visibleRows();
    document.getElementById('count').textContent =
      'Showing ' + rows.length + ' of ' + D.rows.length + ' ranked protocols';
    document.getElementById('empty').hidden = rows.length > 0;
    document.querySelectorAll('th.sortable').forEach(function (th) {
      th.classList.toggle('sorted', th.getAttribute('data-sort') === state.sort);
    });
    document.getElementById('rows').innerHTML = rows.map(function (r) {
      var barPct = topImplied > 0 ? Math.max(1.5, (r.implied_value_usd / topImplied) * 100) : 0;
      return '<tr data-slug="' + esc(r.slug) + '"' +
        (r.slug === state.selected ? ' class="selected' + (r.rank <= 3 ? ' top3' : '') + '"' :
          r.rank <= 3 ? ' class="top3"' : '') + '>' +
        '<td class="num rank">' + r.rank + '</td>' +
        '<td class="proto"><span class="name">' + esc(r.name) + '</span>' +
          (r.watchlist
            ? '<span class="badge watch">WATCHLIST</span>'
            : '<span class="badge early">PRE-TOKEN</span>') +
          '<br><span class="slug">' + esc(r.slug) + '</span>' +
          (r.chains.length ? ' <span class="chains">' + esc(chainsLabel(r.chains)) + '</span>' : '') +
        '</td>' +
        '<td class="cat">' + esc(r.category || 'Uncategorised') + '</td>' +
        '<td class="num money">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + ageLabel(r.age_days) + '</td>' +
        '<td class="num">' + r.valuation.category_multiple + '×</td>' +
        '<td class="num implied"><span class="amount">' + money(r.implied_value_usd) + '</span>' +
          '<div class="bar"><i style="width:' + barPct.toFixed(1) + '%"></i></div></td>' +
        '</tr>';
    }).join('');
    document.querySelectorAll('#rows tr').forEach(function (tr) {
      tr.addEventListener('click', function () { select(tr.getAttribute('data-slug')); });
    });
    writeHash();
  }

  // ---------------------------------------------------------- detail view
  function select(slug) {
    state.selected = slug;
    renderBoard();
    renderDetail();
  }

  function renderDetail() {
    var r = null;
    for (var i = 0; i < D.rows.length; i++) if (D.rows[i].slug === state.selected) r = D.rows[i];
    var el = document.getElementById('detail');
    if (!r) {
      el.innerHTML = '<p class="sub">Select a protocol to see its valuation and farm plan.</p>';
      return;
    }
    var v = r.valuation;
    var peers = v.category_sample > 0
      ? v.category_sample + ' live ' + esc(r.category || 'uncategorised') +
        (v.category_sample === 1 ? ' peer' : ' peers') + ', median ' +
        v.category_median_ratio + '×, shrunk toward the global ' + D.calibration.global_median_ratio + '×'
      : 'no live peers in this category — the global median ' + D.calibration.global_median_ratio + '× applies';
    el.innerHTML =
      '<p class="kicker">Rank ' + r.rank + ' of ' + D.rows.length + ' · ' +
        (r.watchlist ? 'watchlist' : 'beyond the watchlist') + ' · records no token</p>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<p class="sub">' + esc(r.category || 'Uncategorised') +
        (r.chains.length ? ' · ' + esc(r.chains.join(', ')) : '') + '</p>' +
      '<div class="headline"><span class="amount">' + money(r.implied_value_usd) + '</span>' +
        '<span class="of">implied launch value<br>' + moneyFull(r.implied_value_usd) + '</span></div>' +
      '<div class="facts">' +
        fact('TVL', moneyFull(r.tvl_usd)) +
        fact('7-day change', r.change_7d == null ? 'not reported' : (r.change_7d > 0 ? '+' : '') + r.change_7d + '%') +
        fact('Tracked since', r.listed_at || 'unknown') +
        fact('Age without a token', ageLabel(r.age_days) + (r.age_days != null ? ' (' + r.age_days + ' days)' : '')) +
        fact('Chains', r.chains.length ? String(r.chains.length) : '—') +
        fact('Category multiple', v.category_multiple + '× TVL') +
      '</div>' +
      '<h3>How the value is derived</h3>' +
      '<div class="equation">' +
        money(r.tvl_usd) + ' <span class="op">TVL ×</span> ' + v.category_multiple +
        ' <span class="op">category ×</span> ' + v.growth_factor +
        ' <span class="op">growth ×</span> ' + v.longevity_factor +
        ' <span class="op">longevity =</span> <span class="res">' + money(r.implied_value_usd) + '</span>' +
      '</div>' +
      '<p class="equation-note">Category multiple from ' + peers + '. Growth factor is ' +
        '1 + 0.35·tanh(' + (r.change_7d == null ? '0, unreported' : r.change_7d) + ' / 25); ' +
        'longevity rewards ' + ageLabel(r.age_days) + ' of running with no token.</p>' +
      '<h3 id="farm-heading">Farm plan — ' + r.farm_steps.length + ' steps</h3>' +
      '<ol class="farm">' + r.farm_steps.map(function (step) {
        return '<li>' + esc(step).replace(/(Cost: [^.]*\. Time: [^.]*\.)/, '<span class="cost">$1</span>') + '</li>';
      }).join('') + '</ol>';
    function fact(k, val) {
      return '<div class="fact"><div class="k">' + esc(k) + '</div><div class="v">' + esc(val) + '</div></div>';
    }
  }

  // ---------------------------------------------------------- live + model views
  document.getElementById('live-rows').innerHTML = D.live.map(function (r) {
    return '<tr><td class="proto"><span class="name">' + esc(r.name) + '</span><br>' +
      '<span class="slug">' + esc(r.slug) + '</span> <span class="chains">' + esc(chainsLabel(r.chains)) + '</span></td>' +
      '<td class="symbol">' + esc(r.symbol || '—') + '</td>' +
      '<td class="cat">' + esc(r.category || 'Uncategorised') + '</td>' +
      '<td class="num money">' + money(r.tvl_usd) + '</td>' +
      '<td class="num money">' + money(r.mcap_usd) + '</td>' +
      '<td class="num">' + (r.ratio == null ? '—' : r.ratio + '×') + '</td>' +
      '<td class="num">' + pct(r.change_7d) + '</td></tr>';
  }).join('');

  document.getElementById('calibration-note').textContent =
    'Calibrated on ' + D.calibration.sample_size + ' live-token protocols with at least $5M TVL ' +
    '(wrapped, bridged and exchange records excluded). Global median market-cap/TVL is ' +
    D.calibration.global_median_ratio + '×; each category below blends its own median with that ' +
    'global figure at ' + D.calibration.shrinkage + ' pseudo-observations.';
  document.getElementById('calibration-rows').innerHTML = D.calibration.categories.map(function (c) {
    return '<tr><td>' + esc(c.category) + '</td><td class="num">' + c.sample + '</td>' +
      '<td class="num">' + c.median_ratio + '×</td><td class="num money">' + c.multiple_used + '×</td></tr>';
  }).join('');

  // ---------------------------------------------------------- tabs
  var VIEWS = ['board', 'live', 'model'];
  function showView(view) {
    state.view = VIEWS.indexOf(view) === -1 ? 'board' : view;
    VIEWS.forEach(function (v) {
      document.getElementById('view-' + v).hidden = v !== state.view;
      document.getElementById('tab-' + v).classList.toggle('active', v === state.view);
    });
    writeHash();
  }
  VIEWS.forEach(function (v) {
    document.getElementById('tab-' + v).addEventListener('click', function () { showView(v); });
  });

  renderBoard();
  renderDetail();
  showView(state.view);
  if (initial.scroll === 'farm') {
    var heading = document.getElementById('farm-heading');
    var panel = document.getElementById('detail');
    if (heading && panel) panel.scrollTop = Math.max(0, heading.offsetTop - 330);
  }
})();
