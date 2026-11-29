(() => {
  const canvas = document.querySelector(".stream-surface");
  const duck = document.querySelector(".scene-art .duck");
  const riverbank = document.querySelector(".scene-art .riverbank");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const mask = new Image();
  mask.src = new URL("art/home/water-mask.png", document.currentScript.src).href;

  // The mask follows the waterline behind the cat and the little petal boat.
  const riverTop = 680;
  const artWidth = 899;
  const riverHeight = 1750 - riverTop;
  const context = canvas.getContext("2d", { alpha: true });
  const photo = document.createElement("canvas");
  const photoContext = photo.getContext("2d");
  const framePeriod = 1000 / 30;
  let loaded = false;
  let raf = 0;
  let previousTime = null;
  let time = 0;

  function sizeWater() {
    if (!loaded) return;
    const width = Math.min(720, Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2)));
    const height = Math.round(width * riverHeight / artWidth);
    if (!width || width === photo.width && height === photo.height) return;
    canvas.width = photo.width = width;
    canvas.height = photo.height = height;
    photoContext.drawImage(riverbank, 0, riverTop, artWidth, riverHeight, 0, 0, photo.width, photo.height);
  }

  const clamp = value => Math.min(1, Math.max(0, value));

  function surface(t, duckX, duckY) {
    const width = canvas.width;
    const height = canvas.height;
    const scale = width / artWidth;
    // Refraction increases toward the near bank. Each strip shares its edges with
    // the next. The short additional strips around the duck carry its reflection.
    const openWater = [0, 310, 600, artWidth];
    const underDuck = [0, 420, 555, 641, 835, artWidth];
    let top = 0;
    for (let row = 0; row < height; row += 3) {
      const end = Math.min(row + 3, height);
      const y = riverTop + end / scale;
      const depth = clamp((y - riverTop) / 820);
      const reflection = clamp((y - 1112) / 47) * clamp((1358 - y) / 58);
      const waveY = Math.sin(y * .048 - t * 2.6) * (1.4 + 3.3 * depth)
        + Math.sin(y * .029 + t * 1.65) * (1.3 + depth);
      const bottom = end === height ? height : Math.min(height, Math.round(end + scale * (waveY + duckY * reflection * .68)));
      if (bottom <= top) continue;

      const splits = reflection > 0 ? underDuck : openWater;
      let left = 0;
      for (let index = 1; index < splits.length; index++) {
        const x = splits[index];
        const waveX = Math.sin(y * .055 + x * .006 - t * 2) * (4.8 + 7 * depth)
          + Math.sin(y * .103 - x * .009 + t * 2.5) * (1.7 + 1.8 * depth);
        const followsDuck = reflection * clamp((x - 530) / 105);
        const right = x === artWidth ? width : Math.round(scale * (x + waveX + duckX * followsDuck));
        const sourceX = Math.round(splits[index - 1] * scale);
        const sourceEnd = Math.round(x * scale);
        context.drawImage(photo, sourceX, row, sourceEnd - sourceX, end - row, left, top, right - left, bottom - top);
        left = right;
      }
      top = bottom;
    }
    context.globalCompositeOperation = "destination-in";
    context.drawImage(mask, 0, 0, width, height);
    context.globalCompositeOperation = "source-over";
  }

  function animate(now) {
    raf = requestAnimationFrame(animate);
    if (previousTime === null) previousTime = now - framePeriod;
    const delta = now - previousTime;
    if (delta < framePeriod - .4) return;
    previousTime = now;
    time += Math.min(delta, 80) / 1000;
    const stroke = time * 2 * Math.PI / 8;
    const bob = time * 2 * Math.PI / 2.8;
    const x = -22 * (1 - Math.cos(stroke)) - 3 * Math.sin(stroke * 2);
    const y = -5.8 * Math.sin(bob) + 1.6 * Math.sin(stroke);
    const tilt = -1.9 * Math.sin(bob) + .75 * Math.sin(stroke);
    duck.style.transform = `translate(${x / 323 * 100}%, ${y / 240 * 100}%) rotate(${tilt}deg)`;
    if (loaded && canvas.width) surface(time, x, y);
  }

  function schedule() {
    cancelAnimationFrame(raf);
    previousTime = null;
    if (reduceMotion.matches) {
      duck.style.removeProperty("transform");
      time = 0;
    } else if (!document.hidden) {
      sizeWater();
      raf = requestAnimationFrame(animate);
    }
  }

  if (context && photoContext) {
    Promise.all([mask.decode(), riverbank.decode()]).then(() => {
      loaded = true;
      sizeWater();
    }).catch(() => { /* The original water surface is already visible. */ });
    new ResizeObserver(sizeWater).observe(canvas);
  }
  reduceMotion.addEventListener("change", schedule);
  document.addEventListener("visibilitychange", schedule);
  schedule();
})();
