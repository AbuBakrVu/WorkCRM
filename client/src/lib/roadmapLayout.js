// Раскладка дорожной карты: модули идут по центральной линии, функции — ветками то справа, то слева.
// Всё считается из размеров, без измерения DOM: те же числа используют узлы и линии.
const NODE_H = 46, GAP = 8, SECTION_H = 48, SECTION_GAP = 44, BLOCK_GAP = 26;

export function layoutRoadmap(modules, width) {
  const colW = Math.min(330, Math.floor((width - 80) * 0.335));
  const midW = Math.min(260, width - colW * 2 - 96);
  const cx = width / 2;
  const left = cx - midW / 2, right = cx + midW / 2;
  const gapX = Math.min(72, (width - midW) / 2 - colW);
  const nodes = [], lines = [];
  const bottom = { l: 0, r: 0 };
  let prev = null;

  modules.forEach((s, i) => {
    const side = i % 2 ? 'l' : 'r';
    const h = Math.max(NODE_H, s.items.length * (NODE_H + GAP) - GAP);
    // Блок функций центрируется по модулю, но не наезжает на предыдущий блок с той же стороны
    const minY = prev === null ? 0 : prev + SECTION_H + SECTION_GAP;
    const blockTop = Math.max(minY + SECTION_H / 2 - h / 2, bottom[side], 0);
    const y = Math.max(minY, blockTop);
    const cy = y + SECTION_H / 2;
    if (prev !== null) lines.push({ key: `s${s.id}`, spine: true, d: `M${cx} ${prev + SECTION_H} V${y}` });
    nodes.push({ type: 'module', item: s, index: i, x: left, y, w: midW, h: SECTION_H });
    s.items.forEach((t, k) => {
      const ty = blockTop + k * (NODE_H + GAP), tcy = ty + NODE_H / 2;
      const x = side === 'r' ? right + gapX : left - gapX - colW;
      const from = side === 'r' ? right : left, to = side === 'r' ? x : x + colW, mid = (from + to) / 2;
      lines.push({ key: `t${t.id}`, status: t.status, d: `M${from} ${cy} C${mid} ${cy} ${mid} ${tcy} ${to} ${tcy}` });
      nodes.push({ type: 'item', item: t, x, y: ty, w: colW, h: NODE_H });
    });
    bottom[side] = blockTop + h + BLOCK_GAP;
    prev = y;
  });
  return { nodes, lines, height: Math.max(bottom.l, bottom.r, (prev ?? 0) + SECTION_H + 8) };
}
