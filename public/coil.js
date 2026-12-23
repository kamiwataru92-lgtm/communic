const NS = "http://www.w3.org/2000/svg";
const TURNS = 3.25;
const STEPS = 160;

// 中心から外へ向かう渦。火は外側から中心へ進む
const points = Array.from({ length: STEPS + 1 }, (_, i) => {
  const t = i / STEPS;
  const angle = t * TURNS * 2 * Math.PI;
  const r = 3 + 25 * t;
  return [32 + r * Math.cos(angle), 32 + r * Math.sin(angle)].map((n) => +n.toFixed(2));
});
const path = (list) => "M" + list.map((p) => p.join(" ")).join("L");

/** svg に残り割合 (0〜1) の蚊取り線香を描く */
export function drawCoil(svg, left) {
  if (!svg.firstChild) {
    svg.setAttribute("viewBox", "0 0 64 64");
    for (const [tag, cls] of [["path", "ash"], ["path", "left"], ["circle", "ember"]]) {
      const el = document.createElementNS(NS, tag);
      el.setAttribute("class", cls);
      svg.append(el);
    }
    svg.children[0].setAttribute("d", path(points));
    svg.children[2].setAttribute("r", "3.2");
  }
  const tip = Math.max(1, Math.round(Math.min(1, left) * STEPS));
  svg.children[1].setAttribute("d", path(points.slice(0, tip + 1)));
  svg.children[2].setAttribute("cx", points[tip][0]);
  svg.children[2].setAttribute("cy", points[tip][1]);
}
