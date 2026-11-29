const WIDTH = 1200;
const HEIGHT = 1800;
const sans = '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
const serif = '"Songti SC", "STSong", "Noto Serif CJK SC", serif';

function characters(text) {
  if (typeof Intl.Segmenter === "function") {
    return [
      ...new Intl.Segmenter("zh", { granularity: "grapheme" }).segment(text),
    ].map((item) => item.segment);
  }
  return Array.from(text);
}

function titleLines(context, title) {
  const glyphs = characters(title).slice(0, 32);
  for (const size of [112, 96, 80, 66, 56, 46]) {
    context.font = `600 ${size}px ${serif}`;
    const lines = [""];
    for (const glyph of glyphs) {
      const last = lines.length - 1;
      if (lines[last] && context.measureText(lines[last] + glyph).width > 1008)
        lines.push(glyph);
      else lines[last] += glyph;
    }
    if (lines.length <= 2) return { lines, size };
  }
  return {
    lines: [glyphs.slice(0, 16).join(""), glyphs.slice(16).join("")],
    size: 46,
  };
}

function artworkBounds(artwork) {
  const context = artwork.getContext("2d", { willReadFrequently: true });
  const { width, height } = artwork;
  if (!context) return { x: 0, y: 0, width, height };
  const pixels = context.getImageData(0, 0, width, height).data;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] < 24) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left) return { x: 0, y: 0, width, height };
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** Lay out a printable 10 × 15 cm card around a transparent artwork rendering. */
export function renderFlowerCard({
  artworkCanvas,
  title = "我的泥花",
  date = new Date(),
  palette = [],
}) {
  const card = document.createElement("canvas");
  card.width = WIDTH;
  card.height = HEIGHT;
  const ctx = card.getContext("2d");
  ctx.fillStyle = "#f8f4e9";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // Low-contrast paper fibres stay deterministic while a flower is renamed.
  let seed = 47;
  for (let i = 0; i < 17000; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const x = seed % WIDTH;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const y = seed % HEIGHT;
    ctx.fillStyle = i % 2 ? "#a58d6a09" : "#ffffff2b";
    ctx.fillRect(x, y, 1, 2);
  }

  ctx.fillStyle = "#604b3b";
  ctx.font = `600 35px ${sans}`;
  ctx.fillText("捏捏花园", 92, 124);
  ctx.fillStyle = "#8d7d6b";
  ctx.font = `400 28px ${sans}`;
  ctx.textAlign = "right";
  ctx.fillText("手作花卡", 1108, 123);
  ctx.textAlign = "left";
  ctx.strokeStyle = "#d9cfbc";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(92, 164);
  ctx.lineTo(1108, 164);
  ctx.stroke();

  const halo = ctx.createRadialGradient(575, 726, 40, 600, 742, 535);
  halo.addColorStop(0, "#ffffffb8");
  halo.addColorStop(0.65, "#fffdf488");
  halo.addColorStop(1, "#fffdf400");
  ctx.fillStyle = halo;
  ctx.fillRect(40, 196, 1120, 1080);

  if (artworkCanvas?.width && artworkCanvas?.height) {
    const bounds = artworkBounds(artworkCanvas);
    const ratio = Math.min(944 / bounds.width, 1000 / bounds.height);
    const width = bounds.width * ratio;
    const height = bounds.height * ratio;
    ctx.drawImage(
      artworkCanvas,
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      (WIDTH - width) / 2,
      232 + (1000 - height) / 2,
      width,
      height,
    );
  }

  const name = String(title).replace(/\s+/g, " ").trim() || "我的泥花";
  ctx.fillStyle = "#8c735c";
  ctx.font = `400 28px ${sans}`;
  ctx.fillText("亲手捏成", 92, 1341);
  const { lines, size } = titleLines(ctx, name);
  ctx.fillStyle = "#3f352c";
  ctx.textBaseline = "alphabetic";
  const baseline = lines.length === 1 ? 1488 : 1446;
  lines.forEach((line, index) =>
    ctx.fillText(line, 86, baseline + index * (size + 20)),
  );

  ctx.strokeStyle = "#d9cfbc";
  ctx.beginPath();
  ctx.moveTo(92, 1624);
  ctx.lineTo(1108, 1624);
  ctx.stroke();
  const recordedDate = date instanceof Date ? date : new Date(date);
  const validDate = Number.isFinite(recordedDate.getTime())
    ? recordedDate
    : new Date();
  const dateText = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(validDate)
    .replaceAll("/", ".");
  ctx.fillStyle = "#7f705e";
  ctx.font = `400 30px ${sans}`;
  ctx.fillText(dateText, 92, 1701);

  const colors = [...new Set(palette)]
    .filter(
      (color) => typeof color === "string" && /^#[a-f\d]{6}$/i.test(color),
    )
    .slice(0, 8);
  for (let index = 0; index < colors.length; index++) {
    const x = 1094 - (colors.length - 1 - index) * 39;
    ctx.fillStyle = colors[index];
    ctx.beginPath();
    ctx.ellipse(x, 1688, 13, 14, -0.15, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#63513b22";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  return card;
}
