import * as THREE from "./vendor/three.module.min.js";
import {
  clay,
  clayStudioLighting,
  releaseModel,
  sculptFlower,
} from "./specimen.js?v=clay-3";

import { ClayVolume } from "./clay-volume.js";
import { renderFlowerCard } from "./flower-card.js";
import { cloudEnabled, ensureGardenSession, publishWork } from "./garden-cloud.js";

const byId = (id) => document.getElementById(id);
const stage = byId("stage");
const tip = byId("stageTip");
const saveLabel = cloudEnabled ? "完成并发布" : "预览花卡";
byId("save").querySelector("span").textContent = saveLabel;
const shapeNames = {
  free: "自由泥花",
  calla: "卷瓣花",
  knot: "彩环花",
  puff: "泡泡花",
};
// Compose a fresh name from words, rather than choosing a prewritten title.
const nameMoods = [
  "轻轻", "软软", "甜甜", "暖暖", "慢慢", "小小", "绵绵", "弯弯",
  "圆圆", "浅浅", "悠悠", "清清", "柔柔", "悄悄", "晶莹", "明亮",
  "蓬松", "温柔", "微甜", "轻盈", "安静", "闪亮", "透明", "香甜",
  "澄澈", "斑斓", "朦胧", "细软", "莹润", "晴朗", "玲珑", "绚丽",
  "轻快", "清新", "自在", "暖心", "柔和", "灵动", "天真", "微光",
];
const nameScenes = [
  "薄荷", "云朵", "月光", "星星", "晚风", "晨露", "春雨", "晴空",
  "桃花", "樱花", "海棠", "桂花", "茉莉", "铃兰", "青叶", "竹影",
  "溪水", "涟漪", "山谷", "小岛", "森林", "原野", "草地", "花园",
  "雪花", "白云", "银河", "星河", "霞光", "朝阳", "落日", "夏夜",
  "秋叶", "冬雪", "海风", "潮汐", "雨声", "萤火", "蝴蝶", "飞鸟",
  "草莓", "蜜桃", "青柠", "奶糖", "杏子", "葡萄", "柚子", "蜂蜜",
];
const nameKeepsakes = [
  "小梦", "来信", "心愿", "小诗", "童话", "花语", "问候", "约定",
  "铃铛", "舞步", "拥抱", "微笑", "回声", "呢喃", "歌谣", "序曲",
  "圆舞曲", "小夜曲", "秘密", "时光", "旅行", "奇遇", "礼物", "花束",
  "风铃", "画册", "口袋", "摇篮", "梦乡", "纸船", "灯火", "小调",
];
let lastFlowerName = "";
try { lastFlowerName = sessionStorage.getItem("clay-garden.last-flower-name") || ""; } catch { /* Names also work without browser storage. */ }
function rememberFlowerName(name) {
  lastFlowerName = name.trim();
  try { sessionStorage.setItem("clay-garden.last-flower-name", lastFlowerName); } catch { /* Keep the current name in memory. */ }
}
function createFlowerName() {
  const words = new Uint32Array(4);
  const randomize = () => {
    if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(words);
    else for (let i = 0; i < words.length; i++) words[i] = Math.floor(Math.random() * 0x100000000);
  };
  randomize();
  const mood = nameMoods[words[0] % nameMoods.length];
  const scene = nameScenes[words[1] % nameScenes.length];
  let ending = words[2] % nameKeepsakes.length;
  const pattern = words[3] % 3;
  const compose = () => pattern === 0
    ? mood + scene + nameKeepsakes[ending]
    : pattern === 1
      ? scene + "里的" + mood + nameKeepsakes[ending]
      : mood + "的" + scene + nameKeepsakes[ending];
  let name = compose();
  // Even an identical random draw cannot repeat the preceding flower's name.
  if (name === lastFlowerName) {
    ending = (ending + 1) % nameKeepsakes.length;
    name = compose();
  }
  rememberFlowerName(name);
  return name;
}
const defaultInks = ["#86bfe5", "#f785bb", "#9468d6", "#ffad57"];
const roundPetals = Array.from({ length: 6 }, (_, i) => ({
  a: i * 60 + (i % 2) * 4,
  l: 29 + (i % 2) * 4,
  w: 17,
  c: i % 2,
}));
const instructions = {
  sculpt: "单指慢慢捏，双指转动、缩放",
  paint: "手指涂抹上色，双指转动",
  draw: "轻点放泥，按住更饱满，拖动连接",
};
const storageKey = "clay-garden.phone-draft.3";
const previousStorageKey = "clay-garden.phone-draft.2";
const legacyStorageKey = "clay-garden.phone-draft.1";
const $all = (selector) => [...document.querySelectorAll(selector)];
const vector = (point) => new THREE.Vector3().fromArray(point);
const coordinates = (p) =>
  p.toArray().map((n) => Math.round(n * 10000) / 10000);
const clamp = THREE.MathUtils.clamp;
const isInk = (value) =>
  typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value);

let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
  });
} catch {
  tip.textContent = "请用支持 WebGL 的浏览器打开捏花台";
  $all(
    "[data-mode],[data-shape],[data-color],[data-size],#openStarts,#save,#undo,#redo",
  ).forEach((b) => {
    b.disabled = true;
  });
}
if (renderer) startStudio(renderer);

function makeFlower(kind) {
  const inks =
    kind === "puff"
      ? ["#fb99b0", "#ffc1bc", "#80c89e", "#ffc44f"]
      : defaultInks;
  const flower = sculptFlower(kind, inks, { petals: roundPetals });
  // The gallery reuses one sphere. Give each editable petal its own geometry.
  flower.traverse((mesh) => {
    if (mesh.isMesh && mesh.geometry.type === "SphereGeometry")
      mesh.geometry = mesh.geometry.clone();
  });
  return flower;
}

// Build one mesh with rounded ends so a whole stroke can be picked, painted and pulled.
function makeCord(points, ink, radius = 0.073) {
  let geometry;
  if (points.length === 1) {
    geometry = new THREE.SphereGeometry(radius, 18, 14);
    geometry.translate(...points[0]);
  } else {
    const path = new THREE.CatmullRomCurve3(
      points.map(vector),
      false,
      "catmullrom",
      0.44,
    );
    const steps = clamp(Math.ceil(path.getLength() * 28), 8, 220);
    const frames = path.computeFrenetFrames(steps, false);
    const centers = path.getSpacedPoints(steps);
    const verts = [],
      uv = [],
      faces = [];
    const sides = 14,
      v = new THREE.Vector3();
    function ring(index, along, r) {
      for (let j = 0; j <= sides; j++) {
        const angle = (j / sides) * Math.PI * 2;
        v.copy(centers[index]).addScaledVector(frames.tangents[index], along);
        v.addScaledVector(frames.normals[index], r * Math.cos(angle));
        v.addScaledVector(frames.binormals[index], r * Math.sin(angle));
        verts.push(v.x, v.y, v.z);
        uv.push(j / sides, (index + along) / steps);
      }
    }
    for (let j = 0; j < 4; j++) {
      const a = (j * Math.PI) / 8;
      ring(0, -radius * Math.cos(a), Math.max(0.0001, radius * Math.sin(a)));
    }
    for (let i = 0; i <= steps; i++) ring(i, 0, radius);
    for (let j = 1; j <= 4; j++) {
      const a = (j * Math.PI) / 8;
      ring(steps, radius * Math.sin(a), Math.max(0.0001, radius * Math.cos(a)));
    }
    const rings = verts.length / (3 * (sides + 1));
    for (let i = 0; i < rings - 1; i++) {
      for (let j = 0; j < sides; j++) {
        const a = i * (sides + 1) + j,
          b = a + sides + 1;
        faces.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(verts, 3),
    );
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geometry.setIndex(faces);
    geometry.computeVertexNormals();
  }
  const mesh = new THREE.Mesh(geometry, clay(ink));
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

// Distances are measured in world space even on a thin, nonuniformly scaled leaf.
function preparePull(mesh, point, radius) {
  mesh.updateWorldMatrix(true, false);
  const positions = mesh.geometry.attributes.position;
  const original = positions.array.slice();
  const weights = new Float32Array(positions.count);
  const v = new THREE.Vector3();
  for (let i = 0; i < positions.count; i++) {
    v.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld);
    const t = Math.max(0, 1 - v.distanceTo(point) / radius);
    weights[i] = t * t * (3 - 2 * t);
  }
  return { mesh, original, weights };
}

function moveClay(pull, delta) {
  const { mesh, original, weights } = pull;
  const geometry = mesh.geometry;
  const p = geometry.attributes.position;
  // Transform the displacement as a vector, keeping the point of contact under the finger.
  const linearInverse = new THREE.Matrix3()
    .setFromMatrix4(mesh.matrixWorld)
    .invert();
  const v = delta.clone().applyMatrix3(linearInverse);
  for (let i = 0; i < weights.length; i++) {
    if (!weights[i]) continue;
    p.setXYZ(
      i,
      original[i * 3] + v.x * weights[i],
      original[i * 3 + 1] + v.y * weights[i],
      original[i * 3 + 2] + v.z * weights[i],
    );
  }
  p.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
}

function startStudio(renderer) {
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.style.touchAction = "none";
  stage.append(canvas);
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setClearColor(0, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene();
  clayStudioLighting(scene, true);
  const volume = new ClayVolume();
  const artwork = new THREE.Mesh(
    volume.geometry(),
    clay("#ffffff", { vertexColors: true }),
  );
  artwork.castShadow = artwork.receiveShadow = true;
  scene.add(artwork);
  const set = new THREE.Group();
  scene.add(set);
  const base = new THREE.Mesh(
    new THREE.CylinderGeometry(1.66, 1.67, 0.012, 80),
    clay("#eee4d4", { roughness: 0.95 }),
  );
  base.position.y = -0.01;
  base.receiveShadow = true;
  set.add(base);
  const contactMap = document.createElement("canvas");
  contactMap.width = contactMap.height = 128;
  const contactContext = contactMap.getContext("2d");
  const contactGradient = contactContext.createRadialGradient(
    64,
    64,
    0,
    64,
    64,
    64,
  );
  contactGradient.addColorStop(0, "rgba(81,62,44,.23)");
  contactGradient.addColorStop(0.45, "rgba(81,62,44,.11)");
  contactGradient.addColorStop(1, "rgba(81,62,44,0)");
  contactContext.fillStyle = contactGradient;
  contactContext.fillRect(0, 0, 128, 128);
  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(contactMap),
      transparent: true,
      depthWrite: false,
    }),
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = -0.002;
  contactShadow.visible = false;
  set.add(contactShadow);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(200, 200),
    new THREE.ShadowMaterial({ color: "#554534", opacity: 0.16 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.025;
  floor.receiveShadow = true;
  set.add(floor);
  const camera = new THREE.OrthographicCamera(-1.5, 1.5, 1.5, -1.5, 0.1, 28);
  const target = new THREE.Vector3(0, 0.84, 0),
    caster = new THREE.Raycaster();
  let yaw = 0.06,
    pitch = 0.31,
    zoom = 1,
    mode = "draw",
    size = "medium",
    sculpt = "pull",
    ink = "#98e5bc",
    shape = "free";
  let history = [],
    cursor = 0,
    baseField = null,
    flowerName = "",
    baseName = "",
    gesture = null,
    request = 0,
    tipTimer = 0;
  let restoring = false,
    initializing = true;
  const fingers = new Map();
  let orbit = null,
    waitForLift = false;
  const cardDialog = byId("modal"),
    nameInput = byId("cardName");
  let cardArtwork = null,
    captionTimer = 0;
  const brushes = { small: 0.32, medium: 0.46, large: 0.63 };
  const radii = { small: 0.14, medium: 0.205, large: 0.275 };
  const rounded = (p) => p.map((n) => Math.round(n * 10000) / 10000);
  const clampPoint = (p, r = 0.08) => [
    clamp(p[0], -1.43 + r, 1.43 - r),
    clamp(p[1], r * 0.78, 2.86 - r),
    clamp(p[2], -1.43 + r, 1.43 - r),
  ];
  const hasClay = () => volume.occupied > 0;
  function aim() {
    camera.position
      .set(
        6 * Math.sin(yaw) * Math.cos(pitch),
        6 * Math.sin(pitch),
        6 * Math.cos(yaw) * Math.cos(pitch),
      )
      .add(target);
    camera.lookAt(target);
    camera.updateMatrixWorld();
  }
  function render() {
    if (request) cancelAnimationFrame(request);
    request = 0;
    renderer.render(scene, camera);
  }
  function redraw() {
    if (!request) request = requestAnimationFrame(render);
  }
  function fitComposition() {
    if (!stage.clientWidth || !stage.clientHeight) return;
    aim();
    const aspect = stage.clientWidth / stage.clientHeight;
    const span = Math.max(2.9, 3.15 / aspect) / zoom;
    camera.top = span / 2;
    camera.bottom = -span / 2;
    camera.right = (span * aspect) / 2;
    camera.left = -camera.right;
    camera.updateProjectionMatrix();
  }
  function resize() {
    renderer.setSize(stage.clientWidth, stage.clientHeight, false);
    fitComposition();
    render();
  }
  function remesh() {
    const previous = artwork.geometry;
    artwork.geometry = volume.geometry();
    previous.dispose();
    artwork.visible = hasClay();
    artwork.updateMatrixWorld(true);
    const bounds = artwork.geometry.boundingBox;
    contactShadow.visible = hasClay();
    if (hasClay()) {
      contactShadow.position.x = (bounds.min.x + bounds.max.x) / 2;
      contactShadow.position.z = (bounds.min.z + bounds.max.z) / 2;
      contactShadow.scale.set(
        Math.max(0.25, (bounds.max.x - bounds.min.x) * 1.15),
        Math.max(0.25, (bounds.max.z - bounds.min.z) * 1.2),
        1,
      );
      contactShadow.material.opacity = Math.exp(-Math.max(0, bounds.min.y) * 5);
    }
    redraw();
  }
  function apply(cmd) {
    if (cmd.type === "shape") {
      volume.clear();
      shape = cmd.kind;
      flowerName = cmd.flowerName || "";
      if (shape !== "free") {
        const group = makeFlower(shape);
        const meshes = [];
        group.updateMatrixWorld(true);
        group.traverse((o) => {
          if (o.isMesh) meshes.push(o);
        });
        volume.importMeshes(meshes);
        releaseModel(group);
      }
    } else if (cmd.type === "add") {
      for (const p of cmd.points) volume.add(p, cmd.radius, cmd.ink);
    } else if (cmd.type === "deform") {
      for (const step of cmd.strokes || [cmd])
        volume.deform(volume.snapshot(), step.point, cmd.radius, step.delta);
    } else if (cmd.type === "smooth") {
      for (const p of cmd.points) volume.smooth(p, cmd.radius, cmd.strength);
    } else if (cmd.type === "paint") {
      for (const p of cmd.points) volume.paint(p, cmd.radius, cmd.ink);
    }
  }
  function ensureWorkName() {
    if (!hasClay() || flowerName.trim()) return false;
    renameFlower(createFlowerName());
    return true;
  }
  function draftSnapshot() {
    return {
          version: 3,
          baseField,
          baseName,
          history,
          cursor,
          ink,
          yaw,
          pitch,
          zoom,
          flowerName,
          size,
          mode,
          sculpt,
          hasClay: hasClay(),
    };
  }
  function persist() {
    if (restoring) return;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(draftSnapshot()));
    } catch {
      showTip("当前作品保留在此页，保存花卡可留存", 4000);
    }
  }
  function rebuild() {
    volume.clear();
    shape = "free";
    flowerName = baseName;
    let first = 0;
    for (let i = cursor - 1; i >= 0; i--)
      if (history[i].type === "shape") {
        first = i;
        break;
      }
    if (
      first === 0 &&
      baseField &&
      (cursor === 0 || history[0]?.type !== "shape")
    )
      volume.deserialize(baseField);
    for (let i = first; i < cursor; i++) apply(history[i]);
    remesh();
    sync();
  }
  function commit(command, previewed = false) {
    if (!previewed) apply(command);
    history = history.slice(0, cursor);
    history.push(command);
    cursor++;
    remesh();
    ensureWorkName();
    sync();
    persist();
  }
  function validCommand(cmd) {
    const point = (p) =>
      Array.isArray(p) &&
      p.length === 3 &&
      p.every((n) => Number.isFinite(n) && Math.abs(n) < 5);
    if (!cmd || typeof cmd !== "object") return false;
    if (cmd.type === "shape")
      return (
        Object.hasOwn(shapeNames, cmd.kind) &&
        (cmd.flowerName === undefined || typeof cmd.flowerName === "string")
      );
    if (!Number.isFinite(cmd.radius) || cmd.radius < 0.08 || cmd.radius > 1)
      return false;
    if (cmd.type === "deform")
      return cmd.strokes
        ? Array.isArray(cmd.strokes) &&
            cmd.strokes.length > 0 &&
            cmd.strokes.length <= 256 &&
            cmd.strokes.every((s) => point(s.point) && point(s.delta))
        : point(cmd.point) && point(cmd.delta);
    if (
      !["add", "smooth", "paint"].includes(cmd.type) ||
      !Array.isArray(cmd.points) ||
      !cmd.points.length ||
      cmd.points.length > 1200 ||
      !cmd.points.every(point)
    )
      return false;
    if (cmd.type === "smooth")
      return (
        Number.isFinite(cmd.strength) && cmd.strength > 0 && cmd.strength <= 1
      );
    return isInk(cmd.ink);
  }
  function importOld(draft, legacy) {
    if (
      !draft ||
      !Array.isArray(draft.history) ||
      !Number.isInteger(draft.cursor) ||
      draft.cursor < 0 ||
      draft.cursor > draft.history.length
    )
      throw new Error("Invalid legacy draft");
    let group = new THREE.Group(),
      parts = [];
    const replace = (kind) => {
      releaseModel(group);
      group.clear();
      if (kind !== "free") group.add(makeFlower(kind));
      parts = [];
      group.updateMatrixWorld(true);
      group.traverse((o) => {
        if (o.isMesh) parts.push(o);
      });
    };
    replace(legacy ? "calla" : draft.baseShape || "free");
    try {
      for (const cmd of draft.history.slice(0, draft.cursor)) {
        if (cmd.type === "shape") replace(cmd.kind);
        else if (cmd.type === "draw") {
          if (
            !Array.isArray(cmd.points) ||
            !cmd.points.length ||
            cmd.points.length > 256 ||
            !isInk(cmd.ink)
          )
            throw new Error("Invalid legacy stroke");
          const mesh = makeCord(cmd.points, cmd.ink, cmd.radius);
          group.add(mesh);
          parts.push(mesh);
          group.updateMatrixWorld(true);
        } else if (cmd.type === "paint") {
          const material = [].concat(parts[cmd.part]?.material || [])[cmd.slot];
          if (material && isInk(cmd.ink)) material.color.set(cmd.ink);
        } else if (cmd.type === "pull" && parts[cmd.part]) {
          const patch = preparePull(
            parts[cmd.part],
            vector(cmd.point),
            cmd.radius,
          );
          moveClay(patch, vector(cmd.delta));
        }
      }
      const bounds = new THREE.Box3().setFromObject(group);
      if (!bounds.isEmpty()) {
        const extent = bounds.getSize(new THREE.Vector3()),
          center = bounds.getCenter(new THREE.Vector3());
        const needsFit =
          bounds.min.x < -1.4 ||
          bounds.max.x > 1.4 ||
          bounds.min.z < -1.4 ||
          bounds.max.z > 1.4 ||
          bounds.min.y < 0 ||
          bounds.max.y > 2.85;
        if (needsFit) {
          const fit = Math.min(
            1,
            2.7 / Math.max(extent.x, extent.z),
            2.7 / extent.y,
          );
          group.scale.setScalar(fit);
          group.position.set(
            -center.x * fit,
            -bounds.min.y * fit + 0.035,
            -center.z * fit,
          );
          group.updateMatrixWorld(true);
        }
      }
      volume.importMeshes(parts);
      remesh();
      baseField = hasClay() ? volume.serialize() : null;
      if (baseField) {
        volume.deserialize(baseField);
        remesh();
      }
      flowerName = baseName =
        typeof draft.flowerName === "string"
          ? draft.flowerName.slice(0, 32)
          : "";
      showTip("已接回上次的泥花，可以继续捏", 4000);
    } finally {
      releaseModel(group);
    }
  }
  function restore() {
    restoring = true;
    try {
      const current = sessionStorage.getItem(storageKey);
      if (current) {
        const d = JSON.parse(current);
        if (
          d.version !== 3 ||
          !Array.isArray(d.history) ||
          !d.history.every(validCommand) ||
          !Number.isInteger(d.cursor) ||
          d.cursor < 0 ||
          d.cursor > d.history.length
        )
          throw new Error("Invalid draft");
        baseField = typeof d.baseField === "string" ? d.baseField : null;
        history = d.history;
        cursor = d.cursor;
        baseName =
          typeof d.baseName === "string" ? d.baseName.slice(0, 32) : "";
        if (isInk(d.ink)) ink = d.ink;
        if (Object.hasOwn(radii, d.size)) size = d.size;
        if (Object.hasOwn(instructions, d.mode)) mode = d.mode;
        if (["pull", "press", "smooth"].includes(d.sculpt)) sculpt = d.sculpt;
        if (Number.isFinite(d.yaw)) yaw = d.yaw;
        if (Number.isFinite(d.pitch)) pitch = clamp(d.pitch, -0.08, 1.15);
        if (Number.isFinite(d.zoom)) zoom = clamp(d.zoom, 0.65, 1.8);
        rebuild();
        if (typeof d.flowerName === "string")
          flowerName = d.flowerName.slice(0, 32);
      } else {
        const old = sessionStorage.getItem(previousStorageKey),
          legacy = sessionStorage.getItem(legacyStorageKey);
        if (old || legacy) {
          const draft = JSON.parse(old || legacy);
          if (old || draft.history?.length || draft.flowerName)
            importOld(draft, !old);
        }
      }
    } catch (error) {
      // Leave the original stored draft untouched if it cannot be loaded.
      console.warn("Draft could not be loaded", error);
      history = [];
      cursor = 0;
      baseField = null;
      volume.clear();
      remesh();
      showTip("旧草稿暂时无法载入，原始记录仍保留", 5000);
    } finally {
      restoring = false;
    }
  }
  function sync() {
    const empty = !hasClay();
    if (empty) mode = "draw";
    Object.assign(document.body.dataset, {
      empty: String(empty),
      mode,
      shape,
      tool: mode,
      sculpt,
    });
    canvas.setAttribute(
      "aria-label",
      "立体捏花台。" + instructions[mode] + "。方向键也能转动视角。",
    );
    const press = (b, on) => {
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    };
    $all("button[data-mode]").forEach((b) => {
      b.disabled = empty && b.dataset.mode !== "draw";
      press(b, b.dataset.mode === mode);
    });
    $all("button[data-shape]").forEach((b) =>
      press(b, b.dataset.shape === shape),
    );
    $all("[data-color]").forEach((b) => press(b, b.dataset.color === ink));
    $all("[data-size]").forEach((b) => press(b, b.dataset.size === size));
    $all("button[data-sculpt]").forEach((b) =>
      press(b, b.dataset.sculpt === sculpt),
    );
    $all("[data-panel]").forEach((p) => {
      p.hidden =
        p.dataset.panel === "color"
          ? mode === "sculpt"
          : p.dataset.panel === "sculpt"
            ? mode !== "sculpt"
            : p.dataset.panel === "size"
              ? false
              : false;
    });
    const colorName =
      $all("[data-color]")
        .find((b) => b.dataset.color === ink)
        ?.getAttribute("aria-label") || "";
    byId("contextTitle").textContent =
      mode === "sculpt"
        ? { pull: "轻轻拉开", press: "按出凹窝", smooth: "抹平指痕" }[sculpt]
        : colorName;
    byId("contextTitle").style.setProperty("--current-ink", ink);
    byId("sizeTitle").textContent = mode === "draw" ? "泥团大小" : "手指范围";
    byId("undo").disabled = cursor === 0;
    byId("redo").disabled = cursor === history.length;
    byId("save").disabled = empty;
    if (!gesture && !initializing) showTip();
  }
  function showTip(message, duration = 3000) {
    clearTimeout(tipTimer);
    tip.textContent =
      message ||
      (mode === "sculpt"
        ? {
            pull: "按住泥面慢慢拖，双指转动",
            press: "按住泥面压出凹窝",
            smooth: "轻轻来回抹，软化接缝",
          }[sculpt]
        : instructions[mode]);
    if (message && duration > 0)
      tipTimer = setTimeout(() => showTip(), duration);
  }
  function rayAt(x, y) {
    const r = canvas.getBoundingClientRect();
    caster.setFromCamera(
      new THREE.Vector2(
        ((x - r.left) / r.width) * 2 - 1,
        1 - ((y - r.top) / r.height) * 2,
      ),
      camera,
    );
    return caster.ray;
  }
  function pick(x, y) {
    rayAt(x, y);
    artwork.updateMatrixWorld(true);
    return hasClay() ? caster.intersectObject(artwork, false)[0] : null;
  }
  function planeAt(point) {
    return new THREE.Plane().setFromNormalAndCoplanarPoint(
      camera.getWorldDirection(new THREE.Vector3()),
      point,
    );
  }
  function projected(e, plane) {
    return rayAt(e.clientX, e.clientY).intersectPlane(
      plane,
      new THREE.Vector3(),
    );
  }
  function contactAt(e) {
    const r = canvas.getBoundingClientRect();
    stage.style.setProperty("--touch-x", e.clientX - r.left + "px");
    stage.style.setProperty("--touch-y", e.clientY - r.top + "px");
    const radius = mode === "draw" ? radii[size] : brushes[size];
    stage.style.setProperty(
      "--brush-size",
      ((radius * 2) / (camera.top - camera.bottom)) * r.height + "px",
    );
  }
  function haptic() {
    if (navigator.vibrate) navigator.vibrate(8);
  }
  function addBetween(g, point) {
    const previous = g.points.at(-1),
      distance = Math.hypot(...point.map((v, i) => v - previous[i]));
    const steps = Math.ceil(distance / (g.radius * 0.44));
    if (!steps) return;
    for (let i = 1; i <= Math.min(steps, 60); i++) {
      const p = rounded(
        previous.map((v, k) => v + ((point[k] - v) * i) / steps),
      );
      g.points.push(p);
      volume.add(p, g.radius, g.ink);
    }
  }
  function updateGesture(g) {
    if (gesture !== g) return;
    if (
      g.type === "sculpt" &&
      g.action === "pull" &&
      g.pending &&
      g.strokes.length < 256
    ) {
      const delta = g.pending
        .clone()
        .sub(g.lastProjected)
        .multiplyScalar(0.75)
        .clampLength(0, g.radius * 0.24);
      const next = clampPoint(g.point.map((v, i) => v + delta.getComponent(i)));
      const applied = rounded(next.map((v, i) => v - g.point[i]));
      if (Math.hypot(...applied) > 0.0005) {
        volume.deform(volume.snapshot(), g.point, g.radius, applied);
        g.strokes.push({ point: g.point.slice(), delta: applied });
        g.point = rounded(next);
      }
      g.lastProjected.copy(g.pending);
      g.pending = null;
    }
    if (g.type === "sculpt" && g.action === "press") {
      const amount = Math.min(1, (performance.now() - g.time) / 750);
      g.delta = g.normal.map((n) => -n * g.radius * 0.3 * amount);
      volume.deform(g.before, g.point, g.radius, g.delta);
    }
    if (g.type === "draw" && !g.moved) {
      g.radius =
        g.baseRadius *
        (1 + Math.min(0.28, (performance.now() - g.time) / 2400));
      volume.restore(g.before);
      volume.add(g.points[0], g.radius, g.ink);
    }
    remesh();
    if (
      (g.type === "draw" && !g.moved && performance.now() - g.time < 700) ||
      (g.type === "sculpt" &&
        g.action === "press" &&
        performance.now() - g.time < 800)
    )
      g.frame = requestAnimationFrame(() => updateGesture(g));
    else g.frame = 0;
  }
  function queueGesture(g) {
    if (!g.frame)
      g.frame = requestAnimationFrame(() => {
        g.frame = 0;
        updateGesture(g);
      });
  }
  function start(e) {
    if (gesture || e.button !== 0) return;
    const hit = pick(e.clientX, e.clientY);
    if (mode !== "draw" && !hit) {
      showTip("手指先放在泥面上");
      return;
    }
    const g = {
      empty: !hasClay(),
      id: e.pointerId,
      type: mode,
      action: sculpt,
      before: volume.snapshot(),
      time: performance.now(),
      x: e.clientX,
      y: e.clientY,
      points: [],
      radius: brushes[size],
      ink,
      moved: false,
      frame: 0,
      delta: [0, 0, 0],
    };
    if (mode === "draw") {
      g.radius = g.baseRadius = radii[size];
      const initial = hit
        ? hit.point
            .clone()
            .addScaledVector(hit.normal || hit.face.normal, g.radius * 0.55)
        : new THREE.Vector3(0, g.radius, 0);
      g.plane = planeAt(initial);
      const projectedPoint = projected(e, g.plane) || initial;
      // The first handful rests on the board. Subsequent additions attach to
      // the surface at the touched depth and merge with the existing clay.
      if (!hasClay()) projectedPoint.y = g.radius * 0.85;
      g.points = [rounded(clampPoint(projectedPoint.toArray(), g.radius))];
      volume.add(g.points[0], g.radius, ink);
    } else {
      g.point = rounded(hit.point.toArray());
      g.normal = (hit.normal || hit.face.normal).toArray();
      g.plane = planeAt(hit.point);
      g.start = projected(e, g.plane);
      g.lastProjected = g.start.clone();
      g.strokes = [];
      if (mode === "paint") {
        g.points = [g.point];
        volume.paint(g.point, g.radius, ink);
      }
      if (mode === "sculpt" && sculpt === "smooth") {
        g.points = [g.point];
        volume.smooth(g.point, g.radius, 0.55);
      }
    }
    gesture = g;
    stage.dataset.touching = mode;
    contactAt(e);
    haptic();
    queueGesture(g);
    e.preventDefault();
  }
  function move(e) {
    const g = gesture;
    if (!g || e.pointerId !== g.id) return;
    contactAt(e);
    const distance = Math.hypot(e.clientX - g.x, e.clientY - g.y);
    if (distance < 4 && !g.moved) return;
    g.moved = true;
    const point = projected(e, g.plane);
    if (!point) return;
    if (g.type === "draw") {
      const next = clampPoint(point.toArray(), g.radius);
      if (g.empty) next[1] = g.radius * 0.85;
      if (g.points.length < 1100) addBetween(g, next);
    } else if (g.type === "sculpt" && g.action === "pull") {
      g.pending = point;
    } else if (g.type === "paint" || g.action === "smooth") {
      const hit = pick(e.clientX, e.clientY);
      if (!hit) return;
      const p = rounded(hit.point.toArray());
      if (
        g.points.length &&
        Math.hypot(...p.map((v, i) => v - g.points.at(-1)[i])) < 0.035
      )
        return;
      if (g.points.length >= 1100) return;
      g.points.push(p);
      if (g.type === "paint") volume.paint(p, g.radius, g.ink);
      else volume.smooth(p, g.radius, 0.55);
    }
    queueGesture(g);
    e.preventDefault();
  }
  function finish(e, cancelled = false) {
    const g = gesture;
    if (!g || (e && e.pointerId !== g.id)) return;
    if (e && !cancelled) move(e);
    if (g.frame) cancelAnimationFrame(g.frame);
    if (!cancelled) updateGesture(g);
    if (g.frame) cancelAnimationFrame(g.frame);
    gesture = null;
    delete stage.dataset.touching;
    if (cancelled) {
      volume.restore(g.before);
      remesh();
      sync();
      return;
    }
    let command;
    if (g.type === "draw")
      command = { type: "add", points: g.points, radius: g.radius, ink: g.ink };
    else if (g.type === "paint")
      command = {
        type: "paint",
        points: g.points,
        radius: g.radius,
        ink: g.ink,
      };
    else if (g.action === "smooth")
      command = {
        type: "smooth",
        points: g.points,
        radius: g.radius,
        strength: 0.55,
      };
    else if (g.action === "pull" && g.strokes.length)
      command = { type: "deform", radius: g.radius, strokes: g.strokes };
    else if (Math.hypot(...g.delta) > 0.001)
      command = {
        type: "deform",
        point: g.point,
        radius: g.radius,
        delta: g.delta,
      };
    if (command) {
      volume.restore(g.before);
      apply(command);
      commit(command, true);
      haptic();
    } else {
      volume.restore(g.before);
      remesh();
      showTip("按住泥面，慢慢拖动");
    }
  }
  function pairPose() {
    const [a, b] = fingers.values();
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      span: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }
  function orbitTo(next) {
    yaw -= ((next.x - orbit.x) * 2 * Math.PI) / canvas.clientWidth;
    pitch = clamp(
      pitch + ((next.y - orbit.y) * 2) / canvas.clientHeight,
      -0.08,
      1.15,
    );
    if (next.span > 24 && orbit.span > 24)
      zoom = clamp((zoom * next.span) / orbit.span, 0.65, 1.8);
    orbit = next;
    fitComposition();
    redraw();
  }
  function endOrbit() {
    if (orbit) {
      orbit = null;
      persist();
      showTip();
    }
  }
  function down(e) {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    if (e.pointerType !== "touch") {
      if (!fingers.size) start(e);
      return;
    }
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 1 && !waitForLift) start(e);
    else if (fingers.size === 2 && !waitForLift) {
      finish(null, true);
      waitForLift = true;
      orbit = pairPose();
      showTip("双指移动转动，张合缩放", 0);
    } else endOrbit();
  }
  function pointerMove(e) {
    if (e.pointerType === "touch") {
      if (!fingers.has(e.pointerId)) return;
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (orbit) {
        orbitTo(pairPose());
        return;
      }
      if (waitForLift) return;
    }
    move(e);
  }
  function pointerEnd(e, cancelled) {
    if (e.pointerType !== "touch") {
      finish(e, cancelled);
      return;
    }
    if (!fingers.has(e.pointerId)) return;
    if (orbit) endOrbit();
    else if (!waitForLift) finish(e, cancelled);
    fingers.delete(e.pointerId);
    if (!fingers.size) waitForLift = false;
  }
  function interruptInput() {
    finish(null, true);
    endOrbit();
    waitForLift = fingers.size > 0;
  }
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", pointerMove);
  canvas.addEventListener("pointerup", (e) => pointerEnd(e, false));
  canvas.addEventListener("pointercancel", (e) => pointerEnd(e, true));
  canvas.addEventListener("lostpointercapture", (e) => pointerEnd(e, true));
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("keydown", (e) => {
    if (fingers.size || gesture) return;
    if (e.key === "ArrowLeft") yaw -= 0.12;
    else if (e.key === "ArrowRight") yaw += 0.12;
    else if (e.key === "ArrowUp") pitch = clamp(pitch + 0.12, -0.08, 1.15);
    else if (e.key === "ArrowDown") pitch = clamp(pitch - 0.12, -0.08, 1.15);
    else return;
    e.preventDefault();
    fitComposition();
    persist();
    redraw();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      interruptInput();
      fingers.clear();
      waitForLift = false;
    }
  });
  $all("[data-mode]")
    .filter((b) => b.tagName === "BUTTON")
    .forEach((b) =>
      b.addEventListener("click", () => {
        interruptInput();
        mode = b.dataset.mode;
        sync();
        persist();
      }),
    );
  $all("[data-sculpt]")
    .filter((b) => b.tagName === "BUTTON")
    .forEach((b) =>
      b.addEventListener("click", () => {
        interruptInput();
        sculpt = b.dataset.sculpt;
        sync();
        persist();
      }),
    );
  $all("[data-color]").forEach((b) =>
    b.addEventListener("click", () => {
      interruptInput();
      ink = b.dataset.color;
      sync();
      persist();
    }),
  );
  $all("[data-size]").forEach((b) =>
    b.addEventListener("click", () => {
      interruptInput();
      size = b.dataset.size;
      sync();
      persist();
    }),
  );
  $all("button[data-shape]").forEach((b) =>
    b.addEventListener("click", () => {
      interruptInput();
      const kind = b.dataset.shape;
      if (kind !== shape || hasClay()) {
        if (flowerName.trim()) rememberFlowerName(flowerName);
        commit({ type: "shape", kind });
        mode = kind === "free" ? "draw" : "sculpt";
        zoom = 1;
        fitComposition();
        sync();
        persist();
      }
      const chooser = byId("startChooser");
      if (chooser?.matches(":popover-open")) chooser.hidePopover();
    }),
  );
  function step(offset) {
    if (cursor + offset < 0 || cursor + offset > history.length) return;
    interruptInput();
    cursor += offset;
    rebuild();
    ensureWorkName();
    persist();
    showTip(offset < 0 ? "已撤销，可以继续捏" : "已重做");
  }
  byId("undo").addEventListener("click", () => step(-1));
  byId("redo").addEventListener("click", () => step(1));
  function renderCardArtwork() {
    artwork.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(artwork, true),
      center = bounds.getCenter(new THREE.Vector3());
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion),
      up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion),
      back = new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion);
    let maxX = 0.2,
      maxY = 0.2;
    const v = new THREE.Vector3(),
      pos = artwork.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).sub(center);
      maxX = Math.max(maxX, Math.abs(v.dot(right)));
      maxY = Math.max(maxY, Math.abs(v.dot(up)));
    }
    const w = 1040,
      h = 1120,
      aspect = w / h,
      top = Math.max(maxY, maxX / aspect) * 1.14;
    const shot = new THREE.OrthographicCamera(
      -top * aspect,
      top * aspect,
      top,
      -top,
      0.1,
      40,
    );
    shot.position.copy(center).addScaledVector(back, 10);
    shot.quaternion.copy(camera.quaternion);
    shot.updateMatrixWorld();
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    const oldSize = renderer.getSize(new THREE.Vector2()),
      ratio = renderer.getPixelRatio();
    try {
      set.visible = false;
      renderer.setPixelRatio(1);
      renderer.setSize(w, h, false);
      renderer.render(scene, shot);
      out.getContext("2d").drawImage(canvas, 0, 0);
    } finally {
      set.visible = true;
      renderer.setPixelRatio(ratio);
      renderer.setSize(oldSize.x, oldSize.y, false);
      render();
    }
    return out;
  }
  function palette() {
    const colors = artwork.geometry.attributes.color,
      bins = new Map(),
      color = new THREE.Color();
    for (let i = 0; i < colors.count; i += 3) {
      color.fromBufferAttribute(colors, i).convertLinearToSRGB();
      const rgb = [color.r, color.g, color.b],
        key = rgb.map((v) => Math.round(v * 8)).join(",");
      const sample = bins.get(key);
      if (sample) sample.count++;
      else bins.set(key, { rgb, count: 1 });
    }
    const selected = [];
    for (const candidate of [...bins.values()].sort(
      (a, b) => b.count - a.count,
    )) {
      if (
        selected.every(
          (other) =>
            Math.hypot(...candidate.rgb.map((v, i) => v - other[i])) > 0.24,
        )
      )
        selected.push(candidate.rgb);
      if (selected.length === 6) break;
    }
    return selected.map(
      (rgb) =>
        "#" +
        new THREE.Color().setRGB(...rgb, THREE.SRGBColorSpace).getHexString(),
    );
  }
  function printCaption() {
    clearTimeout(captionTimer);
    captionTimer = 0;
    if (!cardArtwork) return;
    if (ensureWorkName()) persist();
    const title = flowerName.trim(),
      postcard = renderFlowerCard({
        artworkCanvas: cardArtwork,
        title,
        date: new Date(),
        palette: palette(),
      });
    const url = postcard.toDataURL("image/png");
    byId("preview").src = byId("download").href = byId("printSheet").src = url;
    byId("preview").alt = "《" + title + "》的手作花卡";
    byId("download").download =
      "捏捏花园-" + title.replace(/[\\/:*?"<>|]/g, "－") + ".png";
  }
  function renameFlower(name) {
    // An empty input is an unfinished edit, not a replacement for a real name.
    if (!name.trim()) return;
    flowerName = name;
    rememberFlowerName(name);
    let i = cursor - 1;
    while (i >= 0 && history[i].type !== "shape") i--;
    if (i < 0) baseName = name;
    else history[i].flowerName = name;
  }
  byId("save").addEventListener("click", async () => {
    const button = byId("save");
    if (
      !hasClay() ||
      cardDialog.open ||
      button.getAttribute("aria-busy") === "true"
    )
      return;
    interruptInput();
    button.setAttribute("aria-busy", "true");
    button.querySelector("span").textContent = "生成中…";
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
    try {
      if (ensureWorkName()) persist();
      cardArtwork = renderCardArtwork();
      nameInput.value = flowerName;
      nameInput.placeholder = "给这朵花起个名字";
      printCaption();
      byId("downloadStatus").textContent = "";
      resetPublishState();
      cardDialog.showModal();
    } catch (error) {
      console.error(error);
      showTip("花卡生成失败，请再试一次");
    } finally {
      button.removeAttribute("aria-busy");
      button.querySelector("span").textContent = saveLabel;
    }
  });
  nameInput.addEventListener("input", () => {
    renameFlower(nameInput.value.slice(0, 32));
    resetPublishState();
    persist();
    clearTimeout(captionTimer);
    captionTimer = setTimeout(printCaption, 170);
  });
  nameInput.addEventListener("blur", () => {
    if (!nameInput.value.trim()) nameInput.value = flowerName;
  });
  let publishing = false;
  const publishCacheKey = "clay-garden.publish-request.1";
  byId("publishPanel").hidden = !cloudEnabled;
  function resetPublishState() {
    if (!cloudEnabled || publishing) return;
    byId("publishFlower").disabled = false;
    byId("publishFlower").textContent = "发布到花园广场";
    byId("publishStatus").textContent = "";
    byId("publishedLink").hidden = true;
  }
  async function publicationRequest(model) {
    // Only the artwork, its name and chosen view define a new publication.
    const content = JSON.stringify({
      baseField: model.baseField, baseName: model.baseName,
      history: model.history.slice(0, model.cursor), flowerName: model.flowerName,
      yaw: model.yaw, pitch: model.pitch, zoom: model.zoom,
    });
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
    const fingerprint = [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2, "0")).join("");
    let previous;
    try { previous = JSON.parse(sessionStorage.getItem(publishCacheKey)); } catch { /* An older request can be discarded. */ }
    if (previous?.fingerprint === fingerprint && typeof previous.clientRequestId === "string") return previous;
    const next = { fingerprint, clientRequestId: crypto.randomUUID() };
    try { sessionStorage.setItem(publishCacheKey, JSON.stringify(next)); } catch { /* This dialog still keeps the request for retries. */ }
    return next;
  }
  let lastPublishRequest = null;
  byId("publishFlower").addEventListener("click", async () => {
    if (!cloudEnabled || publishing || !hasClay()) return;
    publishing = true;
    const button = byId("publishFlower");
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = "正在发布…";
    nameInput.disabled = true;
    byId("close").disabled = true;
    byId("publishStatus").textContent = "正在把这朵花送到广场…";
    byId("publishedLink").hidden = true;
    try {
      nameInput.value = flowerName;
      if (captionTimer) printCaption();
      await ensureGardenSession();
      const model = draftSnapshot();
      const request = await publicationRequest(model);
      if (lastPublishRequest?.fingerprint !== request.fingerprint) lastPublishRequest = request;
      const thumbnail = document.createElement("canvas");
      thumbnail.width = 640;
      thumbnail.height = Math.round(640 * cardArtwork.height / cardArtwork.width);
      const context = thumbnail.getContext("2d");
      context.fillStyle = "#eeebf1";
      context.fillRect(0, 0, thumbnail.width, thumbnail.height);
      context.drawImage(cardArtwork, 0, 0, thumbnail.width, thumbnail.height);
      const {work} = await publishWork({
        name: flowerName.trim(),
        previewDataUrl: thumbnail.toDataURL("image/png"), model,
        clientRequestId: lastPublishRequest.clientRequestId,
      });
      const pending = work.status === "pending";
      button.textContent = pending ? "已提交审核" : "已发布到广场";
      byId("publishStatus").textContent = pending
        ? "花已保存，审核通过后会出现在广场。"
        : "你的花已经在广场了，大家可以为它投票。";
      const link = byId("publishedLink");
      link.href = "../square.html?view=mine&work=" + encodeURIComponent(work.id);
      link.hidden = false;
    } catch (error) {
      button.disabled = false;
      button.textContent = "重试发布";
      byId("publishStatus").textContent = error?.message || "发布没有完成，作品仍在这里，可以重试。";
    } finally {
      publishing = false;
      button.removeAttribute("aria-busy");
      nameInput.disabled = false;
      byId("close").disabled = false;
    }
  });
  cardDialog.addEventListener("cancel", (event) => {
    if (publishing) event.preventDefault();
  });
  byId("close").addEventListener("click", () => cardDialog.close());
  byId("download").addEventListener("click", () => {
    if (captionTimer) printCaption();
    byId("downloadStatus").textContent = "已请求下载，也可长按花卡保存";
  });
  byId("print").addEventListener("click", async () => {
    if (captionTimer) printCaption();
    try {
      await byId("printSheet").decode();
    } catch {
      return;
    }
    window.print();
  });
  window.addEventListener("beforeprint", () => {
    if (!cardDialog.open) return;
    if (captionTimer) printCaption();
    document.body.classList.add("printing-card");
    cardDialog.close();
  });
  window.addEventListener("afterprint", () => {
    if (document.body.classList.contains("printing-card")) {
      document.body.classList.remove("printing-card");
      cardDialog.showModal();
    }
  });
  function shapeSamples() {
    const sampleScene = new THREE.Scene();
    clayStudioLighting(sampleScene, false);
    const view = new THREE.OrthographicCamera(-1.5, 1.5, 1.18, -1.18, 0.1, 20);
    view.position.set(0.2, 1.8, 6);
    view.lookAt(0, 0.98, 0);
    const oldSize = renderer.getSize(new THREE.Vector2()),
      ratio = renderer.getPixelRatio();
    renderer.setPixelRatio(1);
    try {
      for (const b of $all("button[data-shape]")) {
        const sample = b.querySelector("canvas");
        if (!sample) continue;
        const model = makeFlower(b.dataset.shape);
        sampleScene.add(model);
        view.right = (view.top * sample.width) / sample.height;
        view.left = -view.right;
        view.updateProjectionMatrix();
        renderer.setSize(sample.width, sample.height, false);
        renderer.render(sampleScene, view);
        sample
          .getContext("2d")
          .drawImage(canvas, 0, 0, sample.width, sample.height);
        sample.dataset.ready = "true";
        sampleScene.remove(model);
        releaseModel(model);
      }
    } finally {
      renderer.setPixelRatio(ratio);
      renderer.setSize(oldSize.x, oldSize.y, false);
      render();
    }
  }
  restore();
  initializing = false;
  sync();
  resize();
  if (hasClay()) {
    ensureWorkName();
    persist();
  }
  requestAnimationFrame(() => requestAnimationFrame(shapeSamples));
  new ResizeObserver(resize).observe(stage);
}
