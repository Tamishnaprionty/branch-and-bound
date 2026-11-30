/* =====================================================================
   simplex.js — a small two-phase simplex solver (written from scratch)
   ---------------------------------------------------------------------
   Solves:   maximize  c·x
             subject to  A x (<=, >=, =) b ,   x >= 0
   Uses a dense tableau and Bland's rule (no cycling).
   Returns { status, x, z, iterations }
     status: "optimal" | "infeasible" | "unbounded" | "iteration_limit"
   ===================================================================== */
(function (global) {
  "use strict";

  const EPS = 1e-9;

  function flip(op) {
    if (op === "<=") return ">=";
    if (op === ">=") return "<=";
    return "=";
  }

  function solveLP(c, A, b, ops) {
    const n = c.length;
    const m = A.length;

    // 1) Make every right-hand side non-negative
    const rows = [], rhs = [], op = [];
    for (let i = 0; i < m; i++) {
      let r = A[i].slice(), v = b[i], o = ops[i];
      if (v < 0) { r = r.map(x => -x); v = -v; o = flip(o); }
      rows.push(r); rhs.push(v); op.push(o);
    }

    // 2) Build the tableau: original | slack/surplus | artificial | RHS
    const nS = op.filter(o => o !== "=").length;
    const nA = op.filter(o => o !== "<=").length;
    const N = n + nS + nA;
    const T = [];
    const basis = [];
    const isArt = new Array(N).fill(false);
    let s = n, a = n + nS;

    for (let i = 0; i < m; i++) {
      const row = new Array(N + 1).fill(0);
      for (let j = 0; j < n; j++) row[j] = rows[i][j];
      if (op[i] === "<=") {
        row[s] = 1; basis.push(s); s++;
      } else if (op[i] === ">=") {
        row[s] = -1; s++;
        row[a] = 1; isArt[a] = true; basis.push(a); a++;
      } else {
        row[a] = 1; isArt[a] = true; basis.push(a); a++;
      }
      row[N] = rhs[i];
      T.push(row);
    }

    let iterations = 0;

    function pivot(r, col) {
      const pr = T[r];
      const pv = pr[col];
      for (let j = 0; j <= N; j++) pr[j] /= pv;
      for (let i = 0; i < m; i++) {
        if (i === r) continue;
        const f = T[i][col];
        if (Math.abs(f) > EPS) {
          const ri = T[i];
          for (let j = 0; j <= N; j++) ri[j] -= f * pr[j];
        }
      }
      basis[r] = col;
      iterations++;
    }

    // Primal simplex for "maximize cost·x" over the allowed columns
    function run(cost, allowed) {
      for (let guard = 0; guard < 5000; guard++) {
        // Entering variable: smallest index with positive reduced cost (Bland)
        let enter = -1;
        for (let j = 0; j < N; j++) {
          if (!allowed[j]) continue;
          let rc = cost[j];
          for (let i = 0; i < m; i++) rc -= cost[basis[i]] * T[i][j];
          if (rc > 1e-9) { enter = j; break; }
        }
        if (enter < 0) return "optimal";

        // Leaving variable: minimum ratio test (ties -> smallest basis index)
        let leave = -1, best = Infinity;
        for (let i = 0; i < m; i++) {
          const v = T[i][enter];
          if (v > EPS) {
            const ratio = T[i][N] / v;
            if (ratio < best - 1e-12 ||
               (Math.abs(ratio - best) <= 1e-12 && basis[i] < basis[leave])) {
              best = ratio; leave = i;
            }
          }
        }
        if (leave < 0) return "unbounded";
        pivot(leave, enter);
      }
      return "iteration_limit";
    }

    // 3) Phase I — drive artificial variables to zero
    if (nA > 0) {
      const cost1 = isArt.map(t => (t ? -1 : 0));
      const all = new Array(N).fill(true);
      run(cost1, all);
      let artSum = 0;
      for (let i = 0; i < m; i++) if (isArt[basis[i]]) artSum += T[i][N];
      if (artSum > 1e-7) {
        return { status: "infeasible", x: null, z: null, iterations };
      }
      // Pivot any remaining (zero-valued) artificials out of the basis
      for (let i = 0; i < m; i++) {
        if (!isArt[basis[i]]) continue;
        for (let j = 0; j < N; j++) {
          if (!isArt[j] && Math.abs(T[i][j]) > 1e-9) { pivot(i, j); break; }
        }
      }
    }

    // 4) Phase II — optimize the real objective
    const cost2 = new Array(N).fill(0);
    for (let j = 0; j < n; j++) cost2[j] = c[j];
    const allowed = isArt.map(t => !t);
    const status = run(cost2, allowed);
    if (status !== "optimal") return { status, x: null, z: null, iterations };

    const x = new Array(n).fill(0);
    for (let i = 0; i < m; i++) if (basis[i] < n) x[basis[i]] = T[i][N];
    for (let j = 0; j < n; j++) {
      const r = Math.round(x[j]);
      if (Math.abs(x[j] - r) < 1e-9) x[j] = r; // clean floating-point noise
    }
    let z = 0;
    for (let j = 0; j < n; j++) z += c[j] * x[j];
    return { status: "optimal", x, z, iterations };
  }

  const api = { solveLP };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.Simplex = api;
})(typeof window !== "undefined" ? window : globalThis);
