/* =====================================================================
   app.js — user interface: formulation, LP relaxation, controls,
   dynamic search tree (SVG), feasible-region graph, inspector, results
   ===================================================================== */
(function () {
  "use strict";

  const SVGNS = "http://www.w3.org/2000/svg";
  const $ = id => document.getElementById(id);

  // ---------- the assignment problem ----------
  const DEFAULT_PROBLEM = {
    sense: "max",
    c: [8, 11],
    cons: [
      { a: [5, 7], op: "<=", b: 40 },
      { a: [4, 2], op: "<=", b: 24 }
    ]
  };

  const state = {
    problem: clone(DEFAULT_PROBLEM),
    bnb: null,
    selected: null,
    timer: null,
    freshIds: new Set()
  };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  // ---------- formatting helpers ----------
  const SUB = { 0: "₀", 1: "₁", 2: "₂", 3: "₃", 4: "₄", 5: "₅", 6: "₆", 7: "₇", 8: "₈", 9: "₉" };
  const sub = n => String(n).split("").map(d => SUB[d] || d).join("");
  const OPS = { "<=": "≤", ">=": "≥", "=": "=" };

  function fmt(v, d = 3) {
    if (v === null || v === undefined) return "—";
    if (!isFinite(v)) return v > 0 ? "∞" : "−∞";
    const r = Math.round(v);
    if (Math.abs(v - r) < 1e-9) return String(r).replace("-", "−");
    return String(Math.round(v * 10 ** d) / 10 ** d).replace("-", "−");
  }

  /** Continued-fraction approximation, e.g. 4.8888 -> "44/9" */
  function toFrac(v, maxDen = 500) {
    if (v === null || !isFinite(v)) return null;
    if (Math.abs(v - Math.round(v)) < 1e-9) return null;
    const sign = v < 0 ? "−" : "";
    const target = Math.abs(v);
    let x = target, h0 = 0, h1 = 1, k0 = 1, k1 = 0;
    for (let i = 0; i < 25; i++) {
      const a = Math.floor(x);
      const h2 = a * h1 + h0, k2 = a * k1 + k0;
      if (k2 > maxDen) break;
      h0 = h1; h1 = h2; k0 = k1; k1 = k2;
      if (Math.abs(target - h1 / k1) < 1e-9) return `${sign}${h1}/${k1}`;
      const f = x - a;
      if (f < 1e-12) break;
      x = 1 / f;
    }
    return null;
  }

  function isInt(v) { return Math.abs(v - Math.round(v)) < 1e-6; }

  /** "8x₁ + 11x₂" as HTML */
  function linearHTML(coefs) {
    let out = "", first = true;
    coefs.forEach((c, j) => {
      if (Math.abs(c) < 1e-12) return;
      const neg = c < 0, abs = Math.abs(c);
      const coefTxt = abs === 1 ? "" : fmt(abs);
      if (first) out += (neg ? "−" : "") + coefTxt;
      else out += (neg ? " − " : " + ") + coefTxt;
      out += `<i>x</i><sub>${j + 1}</sub>`;
      first = false;
    });
    return out || "0";
  }

  function boundTxt(bd) { return `x${sub(bd.v + 1)} ${OPS[bd.op]} ${fmt(bd.val)}`; }

  function el(tag, attrs = {}, parent) {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  function escapeHTML(s) {
    return String(s).replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
  }

  // ---------- problem → engine format ----------
  function engineProblem(p) {
    return {
      sense: p.sense,
      c: p.c.slice(),
      A: p.cons.map(k => k.a.slice()),
      b: p.cons.map(k => k.b),
      ops: p.cons.map(k => k.op)
    };
  }

  function options() {
    return {
      nodeSelection: $("opt-select").value,
      branchRule: $("opt-branch").value,
      childOrder: $("opt-child").value,
      roundBound: $("opt-round").checked
    };
  }

  // =====================================================================
  //  1. Formulation
  // =====================================================================
  function renderFormulation() {
    const p = state.problem;
    let html = `<span class="kw">${p.sense === "max" ? "Maximize" : "Minimize"}</span>
      <span><i>z</i> = ${linearHTML(p.c)}</span>
      <span class="kw">Subject to</span><span></span>`;
    p.cons.forEach((k, i) => {
      html += `<span class="con-label">(C${i + 1})</span>
        <span>${linearHTML(k.a)} ${OPS[k.op]} ${fmt(k.b)}</span>`;
    });
    html += `<span></span><span><i>x</i><sub>1</sub>, <i>x</i><sub>2</sub> ≥ 0,&nbsp;&nbsp;
      <i>x</i><sub>1</sub>, <i>x</i><sub>2</sub> ∈ ℤ</span>`;
    $("formulation").innerHTML = html;
  }

  function fillEditor() {
    const p = state.problem;
    $("ed-sense").value = p.sense;
    $("ed-c1").value = p.c[0];
    $("ed-c2").value = p.c[1];
    const tb = $("ed-rows");
    tb.innerHTML = "";
    p.cons.forEach((k, i) => addEditorRow(k, i));
  }

  function addEditorRow(k, i) {
    const tb = $("ed-rows");
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>C${i + 1}</td>
      <td><input type="number" step="any" value="${k.a[0]}"></td>
      <td><input type="number" step="any" value="${k.a[1]}"></td>
      <td><select>
        <option value="<=" ${k.op === "<=" ? "selected" : ""}>≤</option>
        <option value=">=" ${k.op === ">=" ? "selected" : ""}>≥</option>
        <option value="=" ${k.op === "=" ? "selected" : ""}>=</option>
      </select></td>
      <td><input type="number" step="any" value="${k.b}"></td>
      <td><button class="small icon" title="Remove">✕</button></td>`;
    tr.querySelector("button").addEventListener("click", () => {
      tr.remove();
      [...tb.children].forEach((row, idx) => { row.firstElementChild.textContent = `C${idx + 1}`; });
    });
    tb.appendChild(tr);
  }

  function readEditor() {
    const num = v => (v === "" ? NaN : Number(v));
    const c = [num($("ed-c1").value), num($("ed-c2").value)];
    if (c.some(v => !isFinite(v))) throw new Error("Objective coefficients must be numbers.");
    const cons = [...$("ed-rows").children].map((tr, i) => {
      const ins = tr.querySelectorAll("input");
      const a = [num(ins[0].value), num(ins[1].value)];
      const b = num(ins[2].value);
      if (a.some(v => !isFinite(v)) || !isFinite(b)) throw new Error(`Constraint C${i + 1} has an empty or invalid value.`);
      if (a[0] === 0 && a[1] === 0) throw new Error(`Constraint C${i + 1} needs at least one non-zero coefficient.`);
      return { a, op: tr.querySelector("select").value, b };
    });
    if (cons.length === 0) throw new Error("Add at least one constraint.");
    if (cons.length > 8) throw new Error("Please use at most 8 constraints.");
    return { sense: $("ed-sense").value, c, cons };
  }

  // =====================================================================
  //  2. LP relaxation
  // =====================================================================
  function renderRelaxation() {
    const p = engineProblem(state.problem);
    const sign = p.sense === "min" ? -1 : 1;
    const res = Simplex.solveLP(p.c.map(v => sign * v), p.A, p.b, p.ops);
    const box = $("relaxation");
    if (res.status !== "optimal") {
      box.innerHTML = `<div class="note">The LP relaxation is <b>${res.status}</b>.
        ${res.status === "infeasible" ? "Then the integer program is infeasible too." : "Add constraints so the region is bounded."}</div>`;
      return;
    }
    const z = sign * res.z;
    const statFor = (label, v, hl) => {
      const fr = toFrac(v);
      const tag = label === "z" ? "" :
        (isInt(v) ? `<span class="tag int-tag">integer</span>` : `<span class="tag frac-tag">fractional</span>`);
      return `<div class="stat ${hl ? "hl" : ""}">
        <div class="label">${label === "z" ? "Objective z<sub>LP</sub>" : label}${tag}</div>
        <div class="value">${fmt(v)}</div>
        <div class="frac">${fr ? "= " + fr : "&nbsp;"}</div></div>`;
    };
    const fracVars = res.x.map((v, j) => (isInt(v) ? null : `x${sub(j + 1)}`)).filter(Boolean);
    box.innerHTML = `<div class="stat-grid">
        ${statFor("x₁", res.x[0])}${statFor("x₂", res.x[1])}${statFor("z", z, true)}
      </div>
      <div class="note">
        Solved by the two-phase simplex method in <b>${res.iterations}</b> pivot${res.iterations === 1 ? "" : "s"}.
        Because the relaxation allows more solutions, <i>z</i><sub>LP</sub> = ${fmt(z)} is an
        <b>${p.sense === "max" ? "upper" : "lower"} bound</b> on the integer optimum.
        ${fracVars.length
          ? `The solution is not integer (${fracVars.join(", ")} fractional), so Branch-and-Bound is needed.`
          : "The LP solution is already integer, so it is optimal for the IP."}
      </div>`;
  }

  // =====================================================================
  //  Status strip
  // =====================================================================
  function renderStatus() {
    const B = state.bnb;
    const open = B.open.map(id => B.nodes[id]);
    // global bound: best of open-node parent bounds and incumbent
    let gInt = B.incumbent ? B.incumbentInt : -Infinity;
    if (!B.done) {
      if (B.stats.explored === 0) gInt = Infinity;
      open.forEach(n => { gInt = Math.max(gInt, n.parentBound); });
    }
    const gTxt = !isFinite(gInt) ? (gInt > 0 ? "—" : "—") : fmt(B.sign * gInt);
    const status = B.done ? (B.unbounded ? "Unbounded" : "Finished ✓") : B.stats.explored === 0 ? "Ready" : "Running";
    $("status-strip").innerHTML = `
      <div class="chip"><div class="label">Status</div><div class="value">${status}</div></div>
      <div class="chip"><div class="label">Steps / nodes explored</div><div class="value">${B.stats.explored}</div></div>
      <div class="chip"><div class="label">Open nodes</div><div class="value">${B.open.length}</div></div>
      <div class="chip inc"><div class="label">Incumbent z*</div><div class="value">${B.incumbent ? `${B.incumbent.zText} <span style="font-size:.8rem;color:var(--muted)">at (${B.incumbent.x.join(", ")})</span>` : "none yet"}</div></div>
      <div class="chip"><div class="label">Best possible (bound)</div><div class="value">${gTxt}</div></div>`;
  }

  // =====================================================================
  //  3. Search tree (dynamic SVG)
  // =====================================================================
  const NW = 138, NH = 70, HGAP = 22, VGAP = 62;

  const STYLE = {
    pending: { fill: "#ffffff", stroke: "#c7bcd9", dash: "5 4", icon: "…" },
    branched: { fill: "#efe8fa", stroke: "#5e4396", icon: "⑂" },
    integer: { fill: "#e2f4ec", stroke: "#3f9c7d", icon: "★" },
    "pruned-bound": { fill: "#fbf0dc", stroke: "#c98f2a", icon: "✂" },
    "pruned-infeasible": { fill: "#efedf2", stroke: "#9a93a8", icon: "✕" },
    unbounded: { fill: "#efedf2", stroke: "#9a93a8", icon: "∞" }
  };

  function layoutTree(B) {
    const pos = {};
    let leaf = 0;
    (function place(id, depth) {
      const nd = B.nodes[id];
      if (!nd.children.length) { pos[id] = { x: leaf++, y: depth }; return; }
      nd.children.forEach(c => place(c, depth + 1));
      const xs = nd.children.map(c => pos[c].x);
      pos[id] = { x: (xs[0] + xs[xs.length - 1]) / 2, y: depth };
    })(0, 0);
    return { pos, leaves: leaf };
  }

  function renderTree() {
    const B = state.bnb;
    const svg = $("tree");
    svg.innerHTML = "";
    const { pos, leaves } = layoutTree(B);
    const maxDepth = Math.max(...Object.values(pos).map(p => p.y));
    const wrapW = $("tree-wrap").clientWidth || 900;
    const treeW = leaves * (NW + HGAP) + 40;
    const W = Math.max(wrapW - 2, treeW);
    const H = (maxDepth + 1) * (NH + VGAP) + 30;
    const offX = (W - treeW) / 2 + 20 + NW / 2;
    svg.setAttribute("width", W);
    svg.setAttribute("height", H);
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

    const P = id => ({ cx: offX + pos[id].x * (NW + HGAP), top: 20 + pos[id].y * (NH + VGAP) });

    // edges first
    const gE = el("g", {}, svg);
    B.nodes.forEach(nd => {
      if (nd.parent === null) return;
      const a = P(nd.parent), b = P(nd.id);
      const y1 = a.top + NH, y2 = b.top, my = (y1 + y2) / 2;
      el("path", {
        d: `M${a.cx},${y1} C${a.cx},${my} ${b.cx},${my} ${b.cx},${y2}`,
        class: "edge" + (nd.status === "pruned-infeasible" || nd.status === "pruned-bound" ? " dead" : "")
      }, gE);
      // label
      const lx = (a.cx + b.cx) / 2, ly = my;
      const txt = boundTxt(nd.branch);
      const g = el("g", { class: "edge-label" }, gE);
      const w = txt.length * 7 + 14;
      el("rect", { x: lx - w / 2, y: ly - 10, width: w, height: 20, rx: 10 }, g);
      const t = el("text", { x: lx, y: ly + 4, "text-anchor": "middle" }, g);
      t.textContent = txt;
    });

    // nodes
    B.nodes.forEach(nd => {
      const { cx, top } = P(nd.id);
      const st = STYLE[nd.status] || STYLE.pending;
      const isInc = B.incumbent && B.incumbent.nodeId === nd.id;
      const outer = el("g", { transform: `translate(${cx - NW / 2},${top})` }, svg);
      const g = el("g", {
        class: "tnode" + (state.freshIds.has(nd.id) ? " fresh" : ""),
        tabindex: 0, role: "button", "aria-label": `Node ${nd.id}`
      }, outer);

      if (state.selected === nd.id) {
        el("rect", { x: -6, y: -6, width: NW + 12, height: NH + 12, rx: 18, fill: "none", stroke: "#d77fae", "stroke-width": 3, "stroke-dasharray": "2 0" }, g);
      }
      if (B.currentId === nd.id && !B.done) {
        el("rect", { x: -3, y: -3, width: NW + 6, height: NH + 6, rx: 15, fill: "none", stroke: "#b9a3e3", "stroke-width": 2 }, g);
      }
      el("rect", {
        class: "box", x: 0, y: 0, width: NW, height: NH, rx: 12,
        fill: st.fill, stroke: isInc ? "#2f8a6b" : st.stroke,
        "stroke-width": isInc ? 3 : 2, "stroke-dasharray": st.dash || "none"
      }, g);

      // header: node id + icon
      const t1 = el("text", { x: 10, y: 18, "font-size": 12, "font-weight": 700, fill: "#45307a" }, g);
      t1.textContent = `N${nd.id}`;
      const ic = el("text", { x: NW - 10, y: 18, "font-size": 13, "text-anchor": "end", fill: st.stroke, "font-weight": 700 }, g);
      ic.textContent = isInc ? "★ best" : (nd.status === "integer" ? "✓ int" : st.icon);

      // order badge
      if (nd.order !== null) {
        el("circle", { cx: 0, cy: 0, r: 10, fill: "#5e4396" }, g);
        const ob = el("text", { x: 0, y: 4, "font-size": 10, "text-anchor": "middle", fill: "#fff", "font-weight": 700 }, g);
        ob.textContent = nd.order;
      }

      let line2 = "", line3 = "";
      if (nd.status === "pending") {
        line2 = "pending";
        line3 = `bound ≤ ${fmt(B.sign * nd.parentBound, 2)}`;
      } else if (!nd.lp) {
        line2 = "pruned (parent bound)";
        line3 = `≤ ${fmt(B.sign * nd.parentBound, 2)}`;
      } else if (nd.lp.status === "infeasible") {
        line2 = "LP infeasible";
        line3 = "";
      } else if (nd.lp.status === "unbounded") {
        line2 = "LP unbounded";
      } else {
        line2 = `z = ${fmt(nd.lp.z, 2)}`;
        line3 = `x = (${nd.lp.x.map(v => fmt(v, 2)).join(", ")})`;
      }
      const t2 = el("text", { x: NW / 2, y: 41, "font-size": 14, "font-weight": 700, "text-anchor": "middle", fill: "#2c2440" }, g);
      t2.textContent = line2;
      const t3 = el("text", { x: NW / 2, y: 59, "font-size": 11.5, "text-anchor": "middle", fill: "#6f6585" }, g);
      t3.textContent = line3;

      if (state.scrollToSel && state.selected === nd.id) {
        const wrap = $("tree-wrap");
        wrap.scrollLeft = Math.max(0, cx - wrap.clientWidth / 2);
      }
      g.addEventListener("click", () => selectNode(nd.id));
      g.addEventListener("keydown", e => { if (e.key === "Enter") selectNode(nd.id); });
    });
  }

  // =====================================================================
  //  4. Feasible-region graph
  // =====================================================================
  function clipPoly(poly, a, b) {
    // keep points with a·p <= b
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const P = poly[i], Q = poly[(i + 1) % poly.length];
      const fp = a[0] * P[0] + a[1] * P[1] - b;
      const fq = a[0] * Q[0] + a[1] * Q[1] - b;
      if (fp <= 1e-9) out.push(P);
      if ((fp < -1e-9 && fq > 1e-9) || (fp > 1e-9 && fq < -1e-9)) {
        const t = fp / (fp - fq);
        out.push([P[0] + t * (Q[0] - P[0]), P[1] + t * (Q[1] - P[1])]);
      }
    }
    return out;
  }

  function halfplanes(cons, bounds) {
    const hs = [];
    cons.forEach(k => {
      if (k.op === "<=" || k.op === "=") hs.push([k.a, k.b]);
      if (k.op === ">=" || k.op === "=") hs.push([[-k.a[0], -k.a[1]], -k.b]);
    });
    (bounds || []).forEach(bd => {
      const a = [0, 0];
      a[bd.v] = 1;
      if (bd.op === "<=") hs.push([a, bd.val]);
      else hs.push([[-a[0], -a[1]], -bd.val]);
    });
    return hs;
  }

  function region(cons, bounds, BIG) {
    let poly = [[0, 0], [BIG, 0], [BIG, BIG], [0, BIG]];
    for (const [a, b] of halfplanes(cons, bounds)) {
      poly = clipPoly(poly, a, b);
      if (!poly.length) break;
    }
    return poly;
  }

  function satisfies(cons, bounds, x, y) {
    return halfplanes(cons, bounds).every(([a, b]) => a[0] * x + a[1] * y <= b + 1e-9);
  }

  function lineInRect(a, b, X, Y) {
    // points of a0 x + a1 y = b inside [0,X]x[0,Y]
    const pts = [];
    if (Math.abs(a[1]) > 1e-12) {
      [0, X].forEach(x => { const y = (b - a[0] * x) / a[1]; if (y >= -1e-9 && y <= Y + 1e-9) pts.push([x, y]); });
    }
    if (Math.abs(a[0]) > 1e-12) {
      [0, Y].forEach(y => { const x = (b - a[1] * y) / a[0]; if (x >= -1e-9 && x <= X + 1e-9) pts.push([x, y]); });
    }
    // dedupe
    const u = [];
    pts.forEach(p => { if (!u.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-7)) u.push(p); });
    return u.length >= 2 ? [u[0], u[1]] : null;
  }

  function renderGraph() {
    const B = state.bnb;
    const cons = state.problem.cons;
    const svg = $("graph");
    svg.innerHTML = "";
    const W = 560, H = 470, m = { l: 48, r: 22, t: 18, b: 40 };
    const BIG = 1000;

    const root = region(cons, [], BIG);
    let maxX = 5, maxY = 5;
    root.forEach(p => { maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]); });
    if (maxX > BIG - 1) maxX = 12;
    if (maxY > BIG - 1) maxY = 12;
    const X = Math.ceil(maxX * 1.08 + 0.5), Y = Math.ceil(maxY * 1.08 + 0.5);
    const sx = x => m.l + (x / X) * (W - m.l - m.r);
    const sy = y => H - m.b - (y / Y) * (H - m.t - m.b);
    const pts = poly => poly.map(p => `${sx(p[0])},${sy(p[1])}`).join(" ");

    const defs = el("defs", {}, svg);
    const clip = el("clipPath", { id: "plotclip" }, defs);
    el("rect", { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b }, clip);
    const marker = el("marker", { id: "arrow", viewBox: "0 0 10 10", refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, defs);
    el("path", { d: "M0,0 L10,5 L0,10 z", fill: "#5e4396" }, marker);

    // grid
    const stepX = X > 20 ? Math.ceil(X / 10) : 1, stepY = Y > 20 ? Math.ceil(Y / 10) : 1;
    const grid = el("g", {}, svg);
    for (let i = 0; i <= X; i += stepX) {
      el("line", { x1: sx(i), y1: sy(0), x2: sx(i), y2: sy(Y), stroke: "#f0ebf7" }, grid);
      const t = el("text", { x: sx(i), y: sy(0) + 16, "font-size": 11, "text-anchor": "middle", fill: "#6f6585" }, grid);
      t.textContent = i;
    }
    for (let j = 0; j <= Y; j += stepY) {
      el("line", { x1: sx(0), y1: sy(j), x2: sx(X), y2: sy(j), stroke: "#f0ebf7" }, grid);
      const t = el("text", { x: sx(0) - 8, y: sy(j) + 4, "font-size": 11, "text-anchor": "end", fill: "#6f6585" }, grid);
      t.textContent = j;
    }
    el("line", { x1: sx(0), y1: sy(0), x2: sx(X), y2: sy(0), stroke: "#6f6585", "stroke-width": 1.4 }, grid);
    el("line", { x1: sx(0), y1: sy(0), x2: sx(0), y2: sy(Y), stroke: "#6f6585", "stroke-width": 1.4 }, grid);
    const ax = el("text", { x: sx(X) - 4, y: sy(0) - 8, "font-size": 13, "text-anchor": "end", "font-style": "italic", fill: "#45307a" }, grid);
    ax.textContent = "x₁";
    const ay = el("text", { x: sx(0) + 8, y: sy(Y) + 12, "font-size": 13, "font-style": "italic", fill: "#45307a" }, grid);
    ay.textContent = "x₂";

    const plot = el("g", { "clip-path": "url(#plotclip)" }, svg);

    // original region
    if (root.length >= 3) el("polygon", { points: pts(root), fill: "#e9dff8", stroke: "#b9a3e3", "stroke-width": 1.5, opacity: 0.9 }, plot);

    // selected node region
    const sel = state.selected !== null ? B.nodes[state.selected] : B.nodes[0];
    const selBounds = sel ? sel.bounds : [];
    if (sel && sel.bounds.length) {
      const r = region(cons, sel.bounds, BIG);
      if (r.length >= 3) el("polygon", { points: pts(r), fill: "rgba(215,127,174,0.35)", stroke: "#d77fae", "stroke-width": 2 }, plot);
    }

    // constraint lines
    cons.forEach((k, i) => {
      const seg = lineInRect(k.a, k.b, X, Y);
      if (!seg) return;
      el("line", { x1: sx(seg[0][0]), y1: sy(seg[0][1]), x2: sx(seg[1][0]), y2: sy(seg[1][1]), stroke: "#8a74b8", "stroke-width": 1.6 }, plot);
      // label near the end that is higher up
      const lp = seg[0][1] > seg[1][1] ? seg[0] : seg[1];
      const t = el("text", { x: Math.min(sx(lp[0]) + 6, W - m.r - 26), y: Math.max(sy(lp[1]) + 14, m.t + 12), "font-size": 11, "font-weight": 700, fill: "#8a74b8" }, plot);
      t.textContent = `C${i + 1}`;
    });

    // branching lines of selected node
    selBounds.forEach(bd => {
      const a = [0, 0]; a[bd.v] = 1;
      const seg = lineInRect(a, bd.val, X, Y);
      if (!seg) return;
      el("line", { x1: sx(seg[0][0]), y1: sy(seg[0][1]), x2: sx(seg[1][0]), y2: sy(seg[1][1]), stroke: "#d77fae", "stroke-width": 1.6, "stroke-dasharray": "6 4" }, plot);
      const tx = bd.v === 0 ? sx(bd.val) + 4 : sx(X) - 4;
      const ty = bd.v === 0 ? m.t + 14 : sy(bd.val) - 5;
      const t = el("text", { x: tx, y: ty, "font-size": 11, "font-weight": 700, fill: "#b04f86", "text-anchor": bd.v === 0 ? "start" : "end" }, plot);
      t.textContent = boundTxt(bd);
    });

    // integer lattice
    const lat = el("g", {}, plot);
    if ((X + 1) * (Y + 1) <= 2500) {
      for (let i = 0; i <= X; i++) for (let j = 0; j <= Y; j++) {
        const feas = satisfies(cons, [], i, j);
        const inSel = feas && satisfies(cons, selBounds, i, j);
        el("circle", {
          cx: sx(i), cy: sy(j), r: feas ? (inSel && selBounds.length ? 4.2 : 3.4) : 1.6,
          fill: feas ? (inSel && selBounds.length ? "#b04f86" : "#5e4396") : "#d3cce0"
        }, lat);
      }
    }

    // objective line + arrow through selected node's LP optimum
    const c = state.problem.c;
    const lpNode = sel && sel.lp && sel.lp.status === "optimal" ? sel : null;
    if (lpNode) {
      const z = c[0] * lpNode.lp.x[0] + c[1] * lpNode.lp.x[1];
      const seg = lineInRect(c, z, X, Y);
      if (seg) el("line", { x1: sx(seg[0][0]), y1: sy(seg[0][1]), x2: sx(seg[1][0]), y2: sy(seg[1][1]), stroke: "#5e4396", "stroke-width": 1.4, "stroke-dasharray": "7 5", opacity: 0.8 }, plot);
      // improving direction arrow (in screen space)
      const dir = state.problem.sense === "max" ? 1 : -1;
      const px = sx(lpNode.lp.x[0]), py = sy(lpNode.lp.x[1]);
      const gx = dir * c[0] / X * (W - m.l - m.r), gy = -dir * c[1] / Y * (H - m.t - m.b);
      const L = Math.hypot(gx, gy) || 1;
      el("line", { x1: px, y1: py, x2: px + gx / L * 34, y2: py + gy / L * 34, stroke: "#5e4396", "stroke-width": 1.8, "marker-end": "url(#arrow)" }, plot);
    }

    // other explored LP points (small)
    B.nodes.forEach(nd => {
      if (!nd.lp || nd.lp.status !== "optimal" || (sel && nd.id === sel.id)) return;
      el("circle", { cx: sx(nd.lp.x[0]), cy: sy(nd.lp.x[1]), r: 3, fill: "#fff", stroke: "#a99bc4", "stroke-width": 1.5 }, plot);
    });

    // incumbent star
    if (B.incumbent) {
      const [ix, iy] = B.incumbent.x;
      const s = el("text", { x: sx(ix), y: sy(iy) + 7, "font-size": 22, "text-anchor": "middle", fill: "#2f8a6b", stroke: "#fff", "stroke-width": 1 }, plot);
      s.textContent = "★";
    }

    // selected LP point
    if (lpNode) {
      const px = sx(lpNode.lp.x[0]), py = sy(lpNode.lp.x[1]);
      el("circle", { cx: px, cy: py, r: 7, fill: "#fff", stroke: "#5e4396", "stroke-width": 3 }, plot);
      const lbl = `N${lpNode.id}: (${lpNode.lp.x.map(v => fmt(v, 2)).join(", ")})`;
      const t = el("text", { x: Math.min(px + 10, W - m.r - 4), y: py - 10, "font-size": 12, "font-weight": 700, fill: "#45307a", "text-anchor": px + 10 > W - 150 ? "end" : "start", stroke: "#fff", "stroke-width": 3, "paint-order": "stroke" }, plot);
      t.textContent = lbl;
    }

    $("graph-caption").textContent = sel
      ? (sel.id === 0 ? "Root node (LP relaxation)" : `Node N${sel.id}: ${sel.bounds.map(boundTxt).join(", ")}`)
      : "Root LP relaxation";
  }

  // =====================================================================
  //  Inspector
  // =====================================================================
  const STATUS_TXT = {
    pending: "Pending (open)",
    branched: "Branched",
    integer: "Integer solution",
    "pruned-bound": "Pruned by bound",
    "pruned-infeasible": "Pruned: infeasible",
    unbounded: "Unbounded"
  };

  function renderInspector() {
    const B = state.bnb;
    const box = $("inspector");
    const id = state.selected !== null ? state.selected : 0;
    const nd = B.nodes[id];
    if (!nd) { box.innerHTML = ""; return; }
    const isInc = B.incumbent && B.incumbent.nodeId === nd.id;

    let html = `<h3>Node N${nd.id}
      <span class="pill ${nd.status}">${isInc ? "★ Current incumbent" : STATUS_TXT[nd.status]}</span></h3>
      <p class="sub">Depth ${nd.depth}${nd.order !== null ? ` · processed ${ordinal(nd.order)}` : " · not processed yet"}</p>`;

    html += `<div class="section-label">Constraints added on the path from the root</div><div class="cons-chips">`;
    html += nd.bounds.length
      ? nd.bounds.map(bd => `<span class="cchip">${boundTxt(bd)}</span>`).join("")
      : `<span class="cchip none">None: this is the original LP relaxation</span>`;
    html += `</div>`;

    html += `<div class="section-label">LP relaxation at this node</div>`;
    if (!nd.lp) {
      html += `<table class="kv">
        <tr><td>LP status</td><td class="v">${nd.status === "pending" ? "Not solved yet" : "Skipped (pruned before solving)"}</td></tr>
        <tr><td>Inherited bound</td><td class="v">z ${B.sign > 0 ? "≤" : "≥"} ${fmt(B.sign * nd.parentBound)} (from parent N${nd.parent})</td></tr></table>`;
    } else if (nd.lp.status !== "optimal") {
      html += `<table class="kv"><tr><td>LP status</td><td class="v">${nd.lp.status}</td></tr>
        <tr><td>Simplex pivots</td><td class="v">${nd.lp.iterations}</td></tr></table>`;
    } else {
      const row = (name, v) => {
        const fr = toFrac(v);
        const tag = isInt(v) ? `<span class="tag int-tag">integer</span>` : `<span class="tag frac-tag">fractional</span>`;
        return `<tr><td>${name}</td><td class="v">${fmt(v)}${fr ? ` <span style="color:var(--muted);font-weight:500">(${fr})</span>` : ""} ${tag}</td></tr>`;
      };
      html += `<table class="kv">
        ${row("x₁", nd.lp.x[0])}${row("x₂", nd.lp.x[1])}
        <tr><td>Objective z</td><td class="v">${fmt(nd.lp.z)}${toFrac(nd.lp.z) ? ` <span style="color:var(--muted);font-weight:500">(${toFrac(nd.lp.z)})</span>` : ""}</td></tr>
        <tr><td>Simplex pivots</td><td class="v">${nd.lp.iterations}</td></tr>
      </table>`;
    }

    html += `<div class="section-label">Decision</div>`;
    if (nd.status === "pending") {
      html += `<div class="decision">This node is waiting in the open list. Its LP value can be no better than its parent's bound (${fmt(B.sign * nd.parentBound)}).</div>`;
    } else {
      html += `<div class="decision ${nd.status}">${escapeHTML(nd.reason)}${isInc ? "" : (nd.superseded ? " A better incumbent was found later." : "")}</div>`;
    }

    html += `<div class="nav-links">`;
    if (nd.parent !== null) html += `<button class="small" data-go="${nd.parent}">↑ Parent N${nd.parent}</button>`;
    nd.children.forEach(cid => {
      const ch = B.nodes[cid];
      html += `<button class="small" data-go="${cid}">↓ N${cid} (${boundTxt(ch.branch)})</button>`;
    });
    html += `</div>`;
    box.innerHTML = html;
    box.querySelectorAll("[data-go]").forEach(b => b.addEventListener("click", () => selectNode(Number(b.dataset.go))));
  }

  function ordinal(n) {
    const s = ["th", "st", "nd", "rd"], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  // =====================================================================
  //  5. Results
  // =====================================================================
  function renderResults() {
    const B = state.bnb;
    const S = B.stats;
    const root = B.nodes[0];
    const box = $("results");
    let hero;
    if (!B.done) {
      hero = `<div class="result-hero waiting">
        <div class="big">${S.explored === 0 ? "Not started" : "Searching…"}</div>
        <div class="small">${B.incumbent
          ? `Best integer solution so far: x = (${B.incumbent.x.join(", ")}), z = ${B.incumbent.zText}. It is not proven optimal until every open node is closed.`
          : "Press Step to process the root node, or Finish to run everything."}</div></div>`;
    } else if (B.unbounded) {
      hero = `<div class="result-hero waiting"><div class="big">Unbounded</div><div class="small">The LP relaxation is unbounded.</div></div>`;
    } else if (!B.incumbent) {
      hero = `<div class="result-hero waiting"><div class="big">Infeasible</div><div class="small">No integer point satisfies all constraints.</div></div>`;
    } else {
      hero = `<div class="result-hero">
        <div class="small">Optimal integer solution</div>
        <div class="big"><i>x</i><sub>1</sub> = ${B.incumbent.x[0]}, &nbsp;<i>x</i><sub>2</sub> = ${B.incumbent.x[1]}</div>
        <div class="big" style="font-size:1.6rem">z* = ${B.incumbent.zText}</div>
        <div class="small">Found at node N${B.incumbent.nodeId} and proven optimal after ${S.explored} explored nodes.</div></div>`;
    }

    const lpz = root.lp && root.lp.status === "optimal" ? root.lp.z : null;
    const gap = (B.done && B.incumbent && lpz !== null && B.incumbent.z !== 0)
      ? `${fmt(Math.abs(lpz - B.incumbent.z) / Math.abs(B.incumbent.z) * 100, 2)}%` : "—";

    const stat = (label, v) => `<div class="stat"><div class="label">${label}</div><div class="value" style="font-size:1.3rem">${v}</div></div>`;
    let html = hero + `<div class="result-grid">
      ${stat("Nodes explored", S.explored)}
      ${stat("Nodes created", S.created)}
      ${stat("LPs solved", S.lpSolved)}
      ${stat("Branched", S.branched)}
      ${stat("Pruned by bound", S.prunedBound)}
      ${stat("Pruned: infeasible", S.prunedInfeasible)}
      ${stat("Integer solutions found", S.integer)}
      ${stat("Simplex pivots (total)", S.pivots)}
      ${stat("LP bound → IP gap", gap)}
    </div>`;
    if (B.history.length) {
      html += `<div class="history"><div class="section-label">Incumbent history</div><ol>` +
        B.history.map(h => `<li>Step ${h.step}: node N${h.nodeId} gave x = (${h.x.join(", ")}), z = ${fmt(h.z)}</li>`).join("") +
        `</ol></div>`;
    }
    box.innerHTML = html;
  }

  // =====================================================================
  //  Log
  // =====================================================================
  function renderLog() {
    const B = state.bnb;
    const ul = $("log");
    if (!B.log.length) {
      ul.innerHTML = `<li class="log-empty" style="cursor:default;display:block">No steps yet. Press <b>Step</b> to begin.</li>`;
      return;
    }
    const WHO = { branch: "Branch", incumbent: "New incumbent", prune: "Prune", stop: "Stop", done: "Done" };
    ul.innerHTML = B.log.map((e, i) => `
      <li class="${e.type}" data-node="${e.nodeId === null ? "" : e.nodeId}">
        <span class="stepno">#${e.step}</span>
        <span><span class="who">${e.nodeId !== null ? `N${e.nodeId} · ` : ""}${WHO[e.type]}</span>${escapeHTML(e.text)}</span>
      </li>`).join("");
    ul.querySelectorAll("li[data-node]").forEach(li => {
      if (li.dataset.node === "") return;
      li.addEventListener("click", () => selectNode(Number(li.dataset.node)));
    });
    ul.scrollTop = ul.scrollHeight;
  }

  // =====================================================================
  //  Strategy comparison
  // =====================================================================
  function renderCompare() {
    const base = options();
    const P = engineProblem(state.problem);
    const sels = [["dfs", "Depth-first"], ["bfs", "Breadth-first"], ["best", "Best-bound"]];
    const brs = [["mostfrac", "Most fractional"], ["first", "First fractional"], ["leastfrac", "Least fractional"]];
    const rows = [];
    sels.forEach(([s, sn]) => brs.forEach(([b, bn]) => {
      const E = new BnB.BranchAndBound(P, Object.assign({}, base, { nodeSelection: s, branchRule: b }));
      E.runAll(5000);
      rows.push({ s, b, label: `${sn} + ${bn}`, explored: E.stats.explored, lp: E.stats.lpSolved, pivots: E.stats.pivots,
        z: E.incumbent ? E.incumbent.zText : "—", x: E.incumbent ? `(${E.incumbent.x.join(", ")})` : "—",
        firstInc: E.history.length ? E.history[0].step : "—" });
    }));
    const minE = Math.min(...rows.map(r => r.explored));
    $("compare").innerHTML = `<div style="overflow:auto"><table class="compare">
      <thead><tr><th>Strategy</th><th>Nodes explored</th><th>LPs solved</th><th>Simplex pivots</th><th>First incumbent at step</th><th>Optimal x</th><th>z*</th></tr></thead>
      <tbody>${rows.map(r => `<tr class="${r.explored === minE ? "best" : ""} ${r.s === base.nodeSelection && r.b === base.branchRule ? "current" : ""}">
        <td>${r.label}${r.s === base.nodeSelection && r.b === base.branchRule ? " (current)" : ""}</td>
        <td>${r.explored}</td><td>${r.lp}</td><td>${r.pivots}</td><td>${r.firstInc}</td><td>${r.x}</td><td>${r.z}</td></tr>`).join("")}
      </tbody></table></div>
      <p class="sub" style="margin-top:8px">Green rows explore the fewest nodes. Every strategy reaches the same optimal value. Only the amount of work changes.</p>`;
  }

  // =====================================================================
  //  Control flow
  // =====================================================================
  function selectNode(id) {
    state.selected = id;
    renderTree();
    renderGraph();
    renderInspector();
  }

  function renderAll() {
    renderStatus();
    state.scrollToSel = true;
    renderTree();
    state.scrollToSel = false;
    state.freshIds = new Set(); // animate new nodes only once
    renderGraph();
    renderInspector();
    renderResults();
    renderLog();
    updateButtons();
  }

  function reset() {
    stopRun();
    state.bnb = new BnB.BranchAndBound(engineProblem(state.problem), options());
    state.selected = 0;
    state.freshIds = new Set([0]);
    renderAll();
  }

  function doStep() {
    const B = state.bnb;
    if (B.done) { stopRun(); return; }
    const before = B.nodes.length;
    const ev = B.step();
    state.freshIds = new Set();
    for (let i = before; i < B.nodes.length; i++) state.freshIds.add(i);
    if (ev && ev.node) state.selected = ev.node.id;
    if (B.done) stopRun();
    renderAll();
  }

  function finish() {
    stopRun();
    const B = state.bnb;
    const before = B.nodes.length;
    B.runAll();
    state.freshIds = new Set();
    for (let i = before; i < B.nodes.length; i++) state.freshIds.add(i);
    state.selected = B.incumbent ? B.incumbent.nodeId : 0;
    renderAll();
  }

  function startRun() {
    if (state.bnb.done) return;
    $("btn-run").textContent = "Pause ⏸";
    const tick = () => {
      doStep();
      if (!state.bnb.done && state.timer !== null) state.timer = setTimeout(tick, Number($("speed").max) + Number($("speed").min) - Number($("speed").value));
    };
    state.timer = setTimeout(tick, 50);
  }

  function stopRun() {
    if (state.timer !== null) clearTimeout(state.timer);
    state.timer = null;
    $("btn-run").textContent = "Run ▶";
  }

  function updateButtons() {
    const done = state.bnb.done;
    $("btn-step").disabled = done;
    $("btn-run").disabled = done;
    $("btn-finish").disabled = done;
  }

  function applyProblem(p) {
    state.problem = p;
    renderFormulation();
    renderRelaxation();
    const allIntC = p.c.every(Number.isInteger);
    $("opt-round").disabled = !allIntC;
    if (!allIntC) $("opt-round").checked = false;
    renderCompare();
    reset();
  }

  // ---------- wire up ----------
  function init() {
    $("btn-step").addEventListener("click", () => { stopRun(); doStep(); });
    $("btn-run").addEventListener("click", () => (state.timer !== null ? stopRun() : startRun()));
    $("btn-finish").addEventListener("click", finish);
    $("btn-reset").addEventListener("click", reset);
    ["opt-select", "opt-branch", "opt-child", "opt-round"].forEach(id =>
      $(id).addEventListener("change", () => { renderCompare(); reset(); }));

    $("btn-edit").addEventListener("click", () => {
      const ed = $("editor");
      const open = ed.classList.toggle("open");
      $("btn-edit").textContent = open ? "Close editor" : "Edit problem";
      if (open) fillEditor();
    });
    $("btn-add-row").addEventListener("click", () => {
      const n = $("ed-rows").children.length;
      if (n >= 8) return;
      addEditorRow({ a: [1, 1], op: "<=", b: 10 }, n);
    });
    $("btn-apply").addEventListener("click", () => {
      try {
        const p = readEditor();
        $("ed-err").textContent = "";
        applyProblem(p);
      } catch (e) { $("ed-err").textContent = e.message; }
    });
    $("btn-default").addEventListener("click", () => {
      applyProblem(clone(DEFAULT_PROBLEM));
      fillEditor();
      $("ed-err").textContent = "";
    });

    document.addEventListener("keydown", e => {
      const tag = (e.target.tagName || "").toLowerCase();
      if (["input", "select", "textarea"].includes(tag)) return;
      if (tag === "button" && (e.key === " " || e.key === "Enter")) return; // let the button act
      if (e.key === "ArrowRight" || e.key === "n" || e.key === "N") { e.preventDefault(); stopRun(); doStep(); }
      else if (e.key === " ") { e.preventDefault(); state.timer !== null ? stopRun() : startRun(); }
      else if (e.key === "f" || e.key === "F") finish();
      else if (e.key === "r" || e.key === "R") reset();
    });

    let rT = null;
    window.addEventListener("resize", () => { clearTimeout(rT); rT = setTimeout(renderTree, 120); });

    applyProblem(clone(DEFAULT_PROBLEM));
  }

  document.addEventListener("DOMContentLoaded", init);
})();
