# Branch & Bound Studio

An interactive web app that shows how the **Branch-and-Bound** algorithm solves an integer programming problem.

**Default problem**

```
Maximize    z = 8x1 + 11x2
subject to  5x1 + 7x2 <= 40
            4x1 + 2x2 <= 24
            x1, x2 >= 0 and integer
```

LP relaxation: x = (44/9, 20/9), z = 63.556 · Integer optimum: **x = (1, 5), z = 63**

## Features
- Problem formulation display, with an editor for other 2-variable problems (max/min, ≤ / ≥ / =)
- LP relaxation solved with a two-phase simplex method written from scratch (`js/simplex.js`)
- Branch-and-Bound logic written from scratch (`js/branchbound.js`): branching, bounding, and pruning by infeasibility, bound, and integrality
- Step-by-step, auto-run, or finish modes, with keyboard shortcuts (→, Space, F, R)
- Search tree generated dynamically as an SVG; click any node to inspect it
- Feasible-region graph that highlights the selected node's subregion, branching cuts, integer points, LP optimum, objective line, and the incumbent
- Options for node selection (DFS / BFS / best-bound), branching variable (most / first / least fractional), child order, and integer-bound rounding
- Final results (optimal solution, objective value, nodes explored, pruning counts) and a decision log
- Strategy comparison table across all rule combinations

## Run locally
Open `index.html` in a browser. No build step and no libraries are needed.

## Files
```
index.html          page structure
style.css           styling
js/simplex.js       two-phase simplex LP solver
js/branchbound.js   Branch-and-Bound engine
js/app.js           user interface, tree and graph rendering
```

Built by Tamishna Prionty, Industrial Engineering, University of South Florida.
