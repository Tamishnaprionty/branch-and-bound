/* =====================================================================
   branchbound.js — Branch-and-Bound engine (implemented from scratch)
   ---------------------------------------------------------------------
   The engine is a step-by-step state machine so the UI can show every
   decision. Each call to step() takes ONE node from the open list and:
     1. prunes it right away if its parent's bound cannot beat the incumbent
     2. solves its LP relaxation (simplex.js)
     3. prunes by infeasibility, prunes by bound, accepts a new incumbent,
        or branches on a fractional variable (creating two child nodes)
   ===================================================================== */
(function (global) {
  "use strict";

  const Simplex = (typeof module !== "undefined" && module.exports)
    ? require("./simplex.js")
    : global.Simplex;

  const INT_TOL = 1e-6;
  const BOUND_TOL = 1e-9;

  function isInt(v) { return Math.abs(v - Math.round(v)) < INT_TOL; }

  class BranchAndBound {
    /**
     * problem: { c:[..], A:[[..]], b:[..], ops:["<=",...], sense:"max"|"min" }
     * options: { nodeSelection:"dfs"|"bfs"|"best",
     *            branchRule:"mostfrac"|"first"|"leastfrac",
     *            childOrder:"down"|"up",
     *            roundBound:boolean }
     */
    constructor(problem, options = {}) {
      this.p = problem;
      this.opt = Object.assign({
        nodeSelection: "dfs",
        branchRule: "mostfrac",
        childOrder: "down",
        roundBound: false
      }, options);
      this.n = problem.c.length;
      this.sign = problem.sense === "min" ? -1 : 1;   // internally always maximize
      this.cInt = problem.c.map(v => this.sign * v);

      this.nodes = [];
      this.open = [];
      this.incumbent = null;        // { x, z, nodeId }  (z in original sense)
      this.incumbentInt = -Infinity;// internal (maximize) value
      this.history = [];            // incumbent updates
      this.stepNo = 0;
      this.done = false;
      this.log = [];
      this.stats = {
        created: 0, explored: 0, lpSolved: 0, pivots: 0,
        prunedInfeasible: 0, prunedBound: 0, integer: 0, branched: 0
      };
      this.currentId = null;

      const root = this._newNode(null, [], null);
      this.open.push(root.id);
    }

    _newNode(parent, bounds, branch) {
      const node = {
        id: this.nodes.length,
        parent: parent ? parent.id : null,
        depth: parent ? parent.depth + 1 : 0,
        bounds,                 // [{ v, op, val }]  (added branching constraints)
        branch,                 // the constraint that created this node
        parentBound: parent ? parent.lp.zInt : Infinity,
        children: [],
        status: "pending",
        order: null,            // processing order (1, 2, 3, ...)
        lp: null,
        reason: "",
        branchVar: null,
        branchVal: null,
        bornStep: this.stepNo
      };
      this.nodes.push(node);
      this.stats.created++;
      if (parent) parent.children.push(node.id);
      return node;
    }

    /** value used for pruning: optionally floor(z) when all c are integers */
    _boundValue(zInt) {
      if (this.opt.roundBound && this.cInt.every(Number.isInteger)) {
        return Math.floor(zInt + 1e-9);
      }
      return zInt;
    }

    _pickNext() {
      if (this.open.length === 0) return null;
      const sel = this.opt.nodeSelection;
      if (sel === "bfs") return this.open.shift();
      if (sel === "best") {
        let bi = 0;
        for (let i = 1; i < this.open.length; i++) {
          const a = this.nodes[this.open[i]], b = this.nodes[this.open[bi]];
          if (a.parentBound > b.parentBound + 1e-12 ||
             (Math.abs(a.parentBound - b.parentBound) <= 1e-12 && a.id < b.id)) bi = i;
        }
        return this.open.splice(bi, 1)[0];
      }
      return this.open.pop(); // dfs (stack)
    }

    _chooseBranchVar(x) {
      let best = -1, bestScore = null;
      for (let j = 0; j < x.length; j++) {
        if (isInt(x[j])) continue;
        const f = x[j] - Math.floor(x[j]);
        const dist = Math.abs(f - 0.5);     // 0 = most fractional
        if (this.opt.branchRule === "first") return j;
        const score = this.opt.branchRule === "mostfrac" ? dist : -dist;
        if (best < 0 || score < bestScore - 1e-12) { best = j; bestScore = score; }
      }
      return best;
    }

    _buildLP(node) {
      const A = this.p.A.map(r => r.slice());
      const b = this.p.b.slice();
      const ops = this.p.ops.slice();
      for (const bd of node.bounds) {
        const row = new Array(this.n).fill(0);
        row[bd.v] = 1;
        A.push(row); b.push(bd.val); ops.push(bd.op);
      }
      return { A, b, ops };
    }

    fmt(v) {
      if (v === null || v === undefined || !isFinite(v)) return String(v);
      const r = Math.round(v);
      if (Math.abs(v - r) < 1e-9) return String(r);
      return (Math.round(v * 1000) / 1000).toString();
    }

    zText(zInt) { return this.fmt(this.sign * zInt); }

    /** Process one node. Returns an event object describing what happened. */
    step() {
      if (this.done) return null;
      const id = this._pickNext();
      if (id === null) { this._finish(); return { type: "finished" }; }

      this.stepNo++;
      const node = this.nodes[id];
      node.order = ++this.stats.explored;
      this.currentId = id;
      const label = `N${id}`;

      // (a) Prune before solving if the parent's bound can no longer win
      if (this.incumbent && node.parent !== null &&
          this._boundValue(node.parentBound) <= this.incumbentInt + BOUND_TOL) {
        node.status = "pruned-bound";
        node.reason = `Parent bound z ≤ ${this.zText(node.parentBound)} cannot beat the incumbent ` +
          `z* = ${this.incumbent.zText}, so this node is pruned without solving its LP.`;
        this.stats.prunedBound++;
        this._log(node, "prune", node.reason);
        if (this.open.length === 0) this._finish();
        return { type: "pruned-bound", node };
      }

      // (b) Solve LP relaxation
      const { A, b, ops } = this._buildLP(node);
      const res = Simplex.solveLP(this.cInt, A, b, ops);
      this.stats.lpSolved++;
      this.stats.pivots += res.iterations;
      node.lp = {
        status: res.status,
        x: res.x,
        zInt: res.status === "optimal" ? res.z : null,
        z: res.status === "optimal" ? this.sign * res.z : null,
        iterations: res.iterations
      };

      if (res.status === "infeasible") {
        node.status = "pruned-infeasible";
        node.reason = "The LP relaxation has no feasible solution, so this node is pruned by infeasibility.";
        this.stats.prunedInfeasible++;
        this._log(node, "prune", node.reason);
      } else if (res.status === "unbounded") {
        node.status = "unbounded";
        node.reason = "The LP relaxation is unbounded. Branch-and-bound stops here (add constraints to bound the problem).";
        this._log(node, "stop", node.reason);
        this.open = [];
        this.unbounded = true;
      } else if (res.status !== "optimal") {
        node.status = "pruned-infeasible";
        node.reason = "The simplex method hit its iteration limit.";
        this._log(node, "prune", node.reason);
      } else {
        const zTxt = this.fmt(node.lp.z);
        const allInt = res.x.every(isInt);
        const bv = this._boundValue(res.z);
        const roundedNote = (this.opt.roundBound && bv !== res.z)
          ? ` (rounded to ${this.zText(bv)} because every objective coefficient is an integer)` : "";

        if (this.incumbent && bv <= this.incumbentInt + BOUND_TOL) {
          node.status = "pruned-bound";
          node.reason = `LP bound z = ${zTxt}${roundedNote} is not better than the incumbent ` +
            `z* = ${this.incumbent.zText}, so no solution below this node can improve. Pruned by bound.`;
          this.stats.prunedBound++;
          this._log(node, "prune", node.reason);
        } else if (allInt) {
          node.status = "integer";
          const xs = res.x.map(v => Math.round(v));
          const prev = this.incumbent;
          this.incumbent = { x: xs, z: node.lp.z, zText: zTxt, nodeId: id };
          this.incumbentInt = res.z;
          this.history.push({ step: this.stepNo, nodeId: id, z: node.lp.z, x: xs });
          this.stats.integer++;
          node.reason = `The LP solution is integer, so it is feasible for the IP. ` +
            (prev ? `It beats the old incumbent z* = ${prev.zText} and becomes the new incumbent.`
                  : `It becomes the first incumbent (best known integer solution).`) +
            ` The node is fathomed (no need to branch).`;
          if (prev) this.nodes[prev.nodeId].superseded = true;
          this._log(node, "incumbent", node.reason);
        } else {
          const j = this._chooseBranchVar(res.x);
          const v = res.x[j];
          const fl = Math.floor(v), ce = Math.ceil(v);
          node.status = "branched";
          node.branchVar = j;
          node.branchVal = v;
          const ruleTxt = { mostfrac: "most fractional", first: "first fractional", leastfrac: "least fractional" }[this.opt.branchRule];
          node.reason = `LP bound z = ${zTxt}${this.incumbent ? ` beats the incumbent z* = ${this.incumbent.zText}` : " (no incumbent yet)"}, ` +
            `but x${j + 1} = ${this.fmt(v)} is fractional (${ruleTxt} rule). ` +
            `Branch: x${j + 1} ≤ ${fl}  or  x${j + 1} ≥ ${ce}.`;
          this.stats.branched++;

          const down = this._newNode(node, node.bounds.concat([{ v: j, op: "<=", val: fl }]), { v: j, op: "<=", val: fl });
          const up = this._newNode(node, node.bounds.concat([{ v: j, op: ">=", val: ce }]), { v: j, op: ">=", val: ce });
          // Order in the open list so the preferred child is processed first
          const first = this.opt.childOrder === "down" ? down : up;
          const second = first === down ? up : down;
          if (this.opt.nodeSelection === "dfs") this.open.push(second.id, first.id);
          else this.open.push(first.id, second.id);
          this._log(node, "branch", node.reason);
        }
      }

      if (this.open.length === 0) this._finish();
      return { type: node.status, node };
    }

    runAll(maxSteps = 10000) {
      let k = 0;
      while (!this.done && k++ < maxSteps) this.step();
    }

    _finish() {
      if (this.done) return;
      this.done = true;
      this.currentId = this.currentId;
      const msg = this.unbounded
        ? "Stopped: the relaxation is unbounded."
        : this.incumbent
          ? `Open list is empty. The incumbent z* = ${this.incumbent.zText} at x = (${this.incumbent.x.join(", ")}) is optimal.`
          : "Open list is empty and no integer solution was found, so the IP is infeasible.";
      this.log.push({ step: this.stepNo, type: "done", text: msg, nodeId: null });
    }

    _log(node, type, text) {
      this.log.push({ step: this.stepNo, type, text, nodeId: node.id });
    }
  }

  const api = { BranchAndBound, isInt };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.BnB = api;
})(typeof window !== "undefined" ? window : globalThis);
