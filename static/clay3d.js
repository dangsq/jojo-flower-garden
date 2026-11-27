import * as THREE from "./vendor/three.module.min.js";
import { clay, lightGarden, lump, releaseModel, sculptFlower } from "./specimen.js";

const byId = id => document.getElementById(id);
const stage = byId("stage");
const tip = byId("stageTip");
const shapeNames = { free: "我的泥花", calla: "卷瓣花", knot: "彩环花", puff: "泡泡花" };
const defaultInks = ["#86bfe5", "#f785bb", "#9468d6", "#ffad57"];
const roundPetals = Array.from({length: 6}, (_, i) => ({
  a: i*60 + (i%2)*4, l: 29 + (i%2)*4, w: 17, c: i%2,
}));
const instructions = {
  sculpt: "单指拉动彩泥，双指转动",
  paint: "轻点彩泥上色，双指转动",
  draw: "轻点放泥团，拖动添泥条",
};
function editName(command) {
  if (command.type === "shape") return command.kind === "free" ? "换到空台" : "换花形";
  if (command.type === "draw") return command.points.length === 1 ? "放泥团" : "添泥条";
  return command.type === "pull" ? "捏形" : "上色";
}
const storageKey = "clay-garden.phone-draft.2";
const legacyStorageKey = "clay-garden.phone-draft.1";
const claySizes = {
  small:  { ball: .115, cord: .052 },
  medium: { ball: .175, cord: .083 },
  large:  { ball: .245, cord: .125 },
};
const $all = selector => [...document.querySelectorAll(selector)];
const vector = (point) => new THREE.Vector3().fromArray(point);
const coordinates = (p) => p.toArray().map(n => Math.round(n * 10000)/10000);
const clamp = THREE.MathUtils.clamp;
const isInk = value => typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value);

let renderer;
try {
  renderer = new THREE.WebGLRenderer({antialias: true, alpha: true, preserveDrawingBuffer: true});
} catch {
  tip.textContent = "请用支持 WebGL 的浏览器打开捏花台";
  $all("[data-mode],[data-shape],[data-color],[data-size],#openStarts,#save,#undo,#redo").forEach(b => { b.disabled = true; });
}
if (renderer) startStudio(renderer);

function makeFlower(kind) {
  const inks = kind === "puff" ? ["#fb99b0", "#ffc1bc", "#80c89e", "#ffc44f"] : defaultInks;
  const flower = sculptFlower(kind, inks, {petals: roundPetals});
  // The gallery reuses one sphere. Give each editable petal its own geometry.
  flower.traverse(mesh => {
    if (mesh.isMesh && mesh.geometry.type === "SphereGeometry") mesh.geometry = mesh.geometry.clone();
  });
  return flower;
}

// Build one mesh with rounded ends so a whole stroke can be picked, painted and pulled.
function makeCord(points, ink, radius = .073) {
  let geometry;
  if (points.length === 1) {
    geometry = new THREE.SphereGeometry(radius, 18, 14);
    geometry.translate(...points[0]);
  } else {
    const path = new THREE.CatmullRomCurve3(points.map(vector), false, "catmullrom", .44);
    const steps = clamp(Math.ceil(path.getLength()*28),8,220);
    const frames = path.computeFrenetFrames(steps, false);
    const centers = path.getSpacedPoints(steps);
    const verts = [], uv = [], faces = [];
    const sides = 14, v = new THREE.Vector3();
    function ring(index, along, r) {
      for (let j = 0; j <= sides; j++) {
        const angle = j/sides * Math.PI * 2;
        v.copy(centers[index]).addScaledVector(frames.tangents[index], along);
        v.addScaledVector(frames.normals[index], r*Math.cos(angle));
        v.addScaledVector(frames.binormals[index], r*Math.sin(angle));
        verts.push(v.x,v.y,v.z);
        uv.push(j/sides, (index+along)/steps);
      }
    }
    for (let j=0; j<4; j++) {
      const a = j*Math.PI/8;
      ring(0, -radius*Math.cos(a), Math.max(.0001,radius*Math.sin(a)));
    }
    for (let i=0; i<=steps; i++) ring(i,0,radius);
    for (let j=1; j<=4; j++) {
      const a = j*Math.PI/8;
      ring(steps,radius*Math.sin(a),Math.max(.0001,radius*Math.cos(a)));
    }
    const rings = verts.length / (3*(sides+1));
    for (let i=0; i<rings-1; i++) {
      for (let j=0; j<sides; j++) {
        const a = i*(sides+1)+j, b = a+sides+1;
        faces.push(a,a+1,b, a+1,b+1,b);
      }
    }
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position",new THREE.Float32BufferAttribute(verts,3));
    geometry.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
    geometry.setIndex(faces);
    geometry.computeVertexNormals();
  }
  const mesh = new THREE.Mesh(geometry,clay(ink));
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

// Distances are measured in world space even on a thin, nonuniformly scaled leaf.
function preparePull(mesh, point, radius) {
  mesh.updateWorldMatrix(true,false);
  const positions = mesh.geometry.attributes.position;
  const original = positions.array.slice();
  const weights = new Float32Array(positions.count);
  const v = new THREE.Vector3();
  for (let i=0; i<positions.count; i++) {
    v.fromBufferAttribute(positions,i).applyMatrix4(mesh.matrixWorld);
    const t = Math.max(0, 1 - v.distanceTo(point)/radius);
    weights[i] = t*t*(3 - 2*t);
  }
  return {mesh, original, weights};
}

function moveClay(pull, delta) {
  const {mesh,original,weights} = pull;
  const geometry = mesh.geometry;
  const p = geometry.attributes.position;
  // Transform the displacement as a vector, keeping the point of contact under the finger.
  const linearInverse = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert();
  const v = delta.clone().applyMatrix3(linearInverse);
  for (let i=0; i<weights.length; i++) {
    if (!weights[i]) continue;
    p.setXYZ(i, original[i*3]+v.x*weights[i], original[i*3+1]+v.y*weights[i], original[i*3+2]+v.z*weights[i]);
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
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1,2));
  renderer.setClearColor(0,0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = .97;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  lightGarden(scene,true);
  const camera = new THREE.OrthographicCamera(-1.5,1.5,1.5,-1.5,.1,28);
  const artwork = new THREE.Group(), set = new THREE.Group();
  scene.add(artwork,set);
  // A shallow, irregular piece of clay supports the flower without blocking the leaves.
  const base = lump(set,"#f2cdbb",[0,-.105,0],[1.04,.113,.70]);
  base.rotation.y = -.18;
  const shadowMap = document.createElement("canvas");
  shadowMap.width = shadowMap.height = 128;
  const sctx = shadowMap.getContext("2d");
  const blur = sctx.createRadialGradient(64,64,0,64,64,64);
  blur.addColorStop(0,"rgba(83,68,89,.30)");
  blur.addColorStop(.58,"rgba(89,66,87,.15)");
  blur.addColorStop(1,"rgba(87,68,89,0)");
  sctx.fillStyle = blur; sctx.fillRect(0,0,128,128);
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(2.65,1.87),
    new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(shadowMap),transparent:true,depthWrite:false}));
  shadow.rotation.x = -Math.PI/2;
  shadow.position.y = -.224;
  set.add(shadow);

  const target = new THREE.Vector3(0,.89,0);
  const caster = new THREE.Raycaster();
  let yaw = .04, pitch = .16;
  // Older saved histories start with a calla even when the first command is a pull.
  let baseShape = "free", baseName = "";
  let shape = "free", mode = "draw", size = "medium";
  const fingers = new Map();
  let orbit = null, waitForLift = false;
  let ink = $all("[data-color]")[0]?.dataset.color || defaultInks[0];
  let parts = [], gesture = null, previewStroke = null;
  let history = [], cursor = 0, tipTimer, request = 0;
  const cardDialog = byId("modal");
  const nameInput = byId("cardName");
  let flowerName = "", postcard = null, captionTimer = 0;
  const postcardFont = '"PingFang SC","Microsoft YaHei",system-ui,sans-serif';
  const shore = new Image();
  shore.src = "./art/clay-meadow.jpg";

  function aim() {
    camera.position.set(6*Math.sin(yaw)*Math.cos(pitch),6*Math.sin(pitch),6*Math.cos(yaw)*Math.cos(pitch)).add(target);
    camera.lookAt(target);
    camera.updateMatrixWorld();
  }
  function render() {
    if (request) cancelAnimationFrame(request);
    request = 0;
    renderer.render(scene,camera);
  }
  function redraw() {
    if (!request) request = requestAnimationFrame(render);
  }
  function fitComposition() {
    if (!stage.clientWidth || !stage.clientHeight) return;
    aim();
    const aspect = stage.clientWidth / stage.clientHeight;
    let span = Math.max(2.96, 2.30 / aspect);
    // Keep the starting view until a finished edit would cross the edge of the stage.
    const box = new THREE.Box3().setFromObject(artwork);
    if (box.isEmpty()) box.setFromObject(base);
    const right = new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
    const up = new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion);
    const corner = new THREE.Vector3();
    for (const x of [box.min.x,box.max.x]) {
      for (const y of [box.min.y,box.max.y]) {
        for (const z of [box.min.z,box.max.z]) {
          corner.set(x,y,z).sub(target);
          span = Math.max(span, 2*Math.abs(corner.dot(up))/.83, 2*Math.abs(corner.dot(right))/(aspect*.90));
        }
      }
    }
    camera.top = span/2; camera.bottom = -span/2;
    camera.right = span*aspect/2; camera.left = -camera.right;
    camera.updateProjectionMatrix();
  }
  function resize() {
    if (!stage.clientWidth || !stage.clientHeight) return;
    renderer.setSize(stage.clientWidth,stage.clientHeight,false);
    fitComposition(); render();
  }
  function setFlower(kind) {
    releaseModel(artwork);
    artwork.clear();
    if (kind !== "free") artwork.add(makeFlower(kind));
    shape = kind;
    parts = [];
    artwork.traverse(obj => { if (obj.isMesh) parts.push(obj); });
    artwork.updateMatrixWorld(true);
  }
  function addCord(points, color, radius) {
    const mesh = makeCord(points,color,radius);
    artwork.add(mesh); parts.push(mesh);
  }

  function apply(cmd) {
    switch (cmd.type) {
      case "shape": setFlower(cmd.kind); break;
      case "draw": addCord(cmd.points,cmd.ink,cmd.radius); break;
      case "paint": {
        const material = [].concat(parts[cmd.part]?.material ?? [])[cmd.slot];
        if (!material) throw new Error("Missing clay part");
        material.color.set(cmd.ink);
        break;
      }
      case "pull": {
        if (!parts[cmd.part]) throw new Error("Missing clay part");
        const patch = preparePull(parts[cmd.part],vector(cmd.point),cmd.radius);
        moveClay(patch,vector(cmd.delta));
        break;
      }
    }
  }
  function lastShapeIndex() {
    let index = cursor-1;
    while (index>=0 && history[index].type!=="shape") index--;
    return index;
  }
  function renameFlower(name) {
    flowerName = name;
    const index = lastShapeIndex();
    if (index < 0) baseName = name;
    else history[index].flowerName = name;
  }
  function rebuild() {
    const first = lastShapeIndex();
    setFlower(first < 0 ? baseShape : history[first].kind);
    flowerName = first < 0 ? baseName : (history[first].flowerName || "");
    for (let i=first+1; i<cursor; i++) apply(history[i]);
    fitComposition(); sync();
    render();
  }
  function persist() {
    try {
      const draft = {baseShape,baseName,history,cursor,ink,yaw,pitch,flowerName,size,mode,hasClay:parts.length>0};
      sessionStorage.setItem(storageKey,JSON.stringify(draft));
    } catch { /* In-memory editing remains available in private or full storage. */ }
  }
  function commit(command, previewed=false) {
    if (!previewed) apply(command);
    history = history.slice(0,cursor);
    history.push(command); cursor++;
    if (command.type !== "paint") fitComposition();
    persist(); sync(); redraw();
  }
  function validCommand(cmd) {
    if (!cmd || typeof cmd !== "object") return false;
    const point = p => Array.isArray(p) && p.length===3 && p.every(n=>Number.isFinite(n)&&Math.abs(n)<32);
    if (cmd.type==="shape") return Object.hasOwn(shapeNames,cmd.kind)
      && (cmd.flowerName===undefined || (typeof cmd.flowerName==="string" && cmd.flowerName.length<=32));
    if (cmd.type==="draw") return isInk(cmd.ink) && Array.isArray(cmd.points) && cmd.points.length>0 && cmd.points.length<=256 && cmd.points.every(point)
      && (cmd.radius===undefined || (Number.isFinite(cmd.radius) && cmd.radius>=.035 && cmd.radius<=.30));
    if (!Number.isInteger(cmd.part) || cmd.part<0) return false;
    if (cmd.type==="paint") return isInk(cmd.ink) && Number.isInteger(cmd.slot) && cmd.slot>=0 && cmd.slot<3;
    return cmd.type==="pull" && point(cmd.point) && point(cmd.delta) && cmd.radius>=.16 && cmd.radius<=.90;
  }
  function restore() {
    try {
      const saved = sessionStorage.getItem(storageKey);
      const draft = JSON.parse(saved ?? sessionStorage.getItem(legacyStorageKey));
      if (!draft || !Array.isArray(draft.history) || !draft.history.every(validCommand)) return;
      if (!Number.isInteger(draft.cursor) || draft.cursor<0 || draft.cursor>draft.history.length) return;
      // A legacy tab with only a selected color or viewing angle has no user-made work.
      if (saved === null && draft.history.length === 0 && !draft.flowerName?.trim()) return;
      if (saved !== null && !["free","calla"].includes(draft.baseShape)) return;
      baseShape = saved === null ? "calla" : draft.baseShape;
      if (typeof draft.baseName === "string") baseName = draft.baseName.slice(0,32);
      history = draft.history; cursor = draft.cursor;
      if ($all("[data-color]").some(b=>b.dataset.color===draft.ink)) ink=draft.ink;
      if (Object.hasOwn(claySizes,draft.size)) size = draft.size;
      mode = Object.hasOwn(instructions,draft.mode) ? draft.mode : (baseShape==="calla" ? "sculpt" : "draw");
      if (Number.isFinite(draft.yaw)) yaw=draft.yaw;
      if (Number.isFinite(draft.pitch)) pitch=clamp(draft.pitch,-.18,.68);
      rebuild();
      if (saved === null) {
        if (typeof draft.flowerName === "string") renameFlower(draft.flowerName.slice(0,32));
        persist();
      }
    } catch {
      history = []; cursor = 0; baseShape="free"; baseName=""; flowerName=""; mode="draw";
      setFlower("free");
    }
  }

  function sync() {
    const empty = parts.length === 0;
    if (empty) mode = "draw";
    document.body.dataset.empty = String(empty);
    document.body.dataset.mode = mode;
    document.body.dataset.shape = shape;
    document.body.dataset.tool = mode;
    canvas.setAttribute("aria-label","立体捏花台。"+instructions[mode]+(mode==="draw" ? "，双指转动" : "")+"。也可使用方向键转动视角");
    function press(b,on) {
      b.classList.toggle("active",on); b.setAttribute("aria-pressed",String(on));
    }
    $all("button[data-mode]").forEach(b=>{
      b.disabled = empty && b.dataset.mode !== "draw";
      press(b,b.dataset.mode===mode);
    });
    $all("button[data-shape]").forEach(b=>press(b,b.dataset.shape===shape));
    $all("[data-color]").forEach(b=>press(b,b.dataset.color===ink));
    $all("button[data-size]").forEach(b=>press(b,b.dataset.size===size));
    $all("[data-panel]").forEach(p => {
      const panel = p.dataset.panel;
      p.hidden = panel==="size" ? mode!=="draw" : panel !== (mode==="sculpt" ? "sculpt" : "color");
    });
    const colorName = $all("[data-color]").find(b=>b.dataset.color===ink)?.getAttribute("aria-label") || "";
    byId("contextTitle").textContent = mode==="sculpt" ? "捏形" : colorName;
    byId("contextTitle").style.setProperty("--current-ink",ink);
    byId("undo").disabled = cursor===0;
    byId("redo").disabled = cursor===history.length;
    const setHistoryLabel = (button, name, command) => {
      const label = name + (command ? editName(command) : "");
      button.title = label;
      button.setAttribute("aria-label",label);
    };
    setHistoryLabel(byId("undo"), "撤销", history[cursor-1]);
    setHistoryLabel(byId("redo"), "重做", history[cursor]);
    byId("save").disabled = empty;
    if (!gesture) showTip();
  }
  function showTip(message, duration=2800) {
    clearTimeout(tipTimer);
    const content = message || (parts.length===0 ? "双指转动视角" : instructions[mode]);
    if (tip.textContent !== content) tip.textContent = content;
    if (message && duration>0) tipTimer = setTimeout(()=>showTip(),duration);
  }
  function rayAt(x,y) {
    const r = canvas.getBoundingClientRect();
    const nx = clamp((x-r.left)/r.width,0,1);
    const ny = clamp((y-r.top)/r.height,0,1);
    caster.setFromCamera(new THREE.Vector2(nx*2-1,1-ny*2),camera);
    return caster.ray;
  }
  function pick(x,y,soft=false) {
    artwork.updateMatrixWorld(true);
    const offsets = soft ? [[0,0],[-5,0],[5,0],[0,-5],[0,5]] : [[0,0]];
    for (const [dx,dy] of offsets) {
      rayAt(x+dx,y+dy);
      const hit = caster.intersectObjects(parts,false)[0];
      if (hit) return hit;
    }
    return null;
  }
  function contactPlane(point) {
    return new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()),point);
  }
  function projected(e,plane) {
    return rayAt(e.clientX,e.clientY).intersectPlane(plane,new THREE.Vector3());
  }

  function removePreviewStroke() {
    if (!previewStroke) return;
    scene.remove(previewStroke);
    releaseModel(previewStroke);
    previewStroke = null;
  }
  function strokeRadius(g) {
    return g.points.length===1 ? claySizes[g.size].ball : claySizes[g.size].cord;
  }
  function strokePreview(g) {
    if (g.frame || gesture!==g) return;
    g.frame = requestAnimationFrame(()=>{
      g.frame = 0;
      if (gesture!==g) return;
      removePreviewStroke();
      previewStroke=makeCord(g.points,ink,strokeRadius(g));
      scene.add(previewStroke);
      render();
    });
  }
  function contactAt(e) {
    const rect = canvas.getBoundingClientRect();
    stage.style.setProperty("--touch-x", (e.clientX-rect.left)+"px");
    stage.style.setProperty("--touch-y", (e.clientY-rect.top)+"px");
  }
  function start(e) {
    if (gesture || e.button!==0) return;
    const type = mode;
    const g = {type,id:e.pointerId,x:e.clientX,y:e.clientY,dx:0,dy:0};
    const hit=pick(e.clientX,e.clientY,e.pointerType!=="mouse");
    if (!hit && type!=="draw") {
      showTip(type==="sculpt" ? "手指放在花上，再向外拖" : "轻点花瓣、花蕊或泥条");
      return;
    }
    if (type==="paint") {
      Object.assign(g,{part:parts.indexOf(hit.object),slot:hit.face.materialIndex});
    } else if (type==="draw") {
      // Attach to the surface under the finger, or draw freely on the camera-facing plane.
      const forward = new THREE.Vector3(0,0,1).applyQuaternion(camera.quaternion);
      let contact = hit;
      if (!contact) {
        rayAt(e.clientX,e.clientY);
        contact = caster.intersectObject(base,false)[0];
      }
      const ground = contact ? contact.point.clone().addScaledVector(forward,.04) : target;
      const plane = contactPlane(ground);
      Object.assign(g,{plane,size,points:[coordinates(projected(e,plane))]});
    } else {
      const mesh=hit.object, point=vector(coordinates(hit.point));
      const span = new THREE.Box3().setFromObject(mesh).getSize(new THREE.Vector3()).length();
      const radius=clamp(span*.41,.25,.76);
      const plane=contactPlane(point);
      Object.assign(g,{
        part:parts.indexOf(mesh),point:coordinates(point),radius,plane,
        start:projected(e,plane),patch:preparePull(mesh,point,radius),delta:new THREE.Vector3(),
      });
    }
    gesture = g;
    if (type === "sculpt" || type === "paint") contactAt(e);
    stage.dataset.touching = type;
    if (type==="draw") strokePreview(g);
    e.preventDefault();
  }
  function move(e) {
    const g=gesture;
    if (!g || e.pointerId!==g.id) return;
    if (g.type === "sculpt" || g.type === "paint") contactAt(e);
    g.dx=e.clientX-g.x; g.dy=e.clientY-g.y;
    const distance = Math.hypot(g.dx,g.dy);
    if (!g.started && distance<(g.type==="draw" ? 6 : 3)) return;
    g.started=true;
    if (g.type==="sculpt") {
      g.delta.copy(projected(e,g.plane)).sub(g.start).clampLength(0,1.05);
      // Coalesce high-frequency touch events into one normal update per frame.
      if (!g.frame) g.frame=requestAnimationFrame(()=>{
        g.frame=0;
        if (gesture===g) { moveClay(g.patch,g.delta); render(); }
      });
    } else if (g.type==="draw") {
      const point=projected(e,g.plane);
      if (point.distanceTo(vector(g.points.at(-1)))<.021) return;
      // Thin very long paths uniformly so an uninterrupted gesture stays responsive.
      if (g.points.length===256) g.points=g.points.filter((_,i)=>i%2===0 || i===255);
      g.points.push(coordinates(point));
      strokePreview(g);
    }
    e.preventDefault();
  }
  function finish(e, cancelled=false) {
    const g=gesture;
    if (!g || (e && g.id!==e.pointerId)) return;
    if (e && !cancelled && g.type!=="paint") move(e);
    gesture=null;
    delete stage.dataset.touching;
    if (g.frame) cancelAnimationFrame(g.frame);
    removePreviewStroke();
    if (cancelled) {
      if (g.type==="sculpt") moveClay(g.patch,new THREE.Vector3());
      redraw(); return;
    }
    if (g.type==="sculpt") {
      if (!g.started || g.delta.length()<.008) {
        moveClay(g.patch,new THREE.Vector3());
        showTip("按住这块彩泥，慢慢拖动"); redraw(); return;
      }
      const delta=coordinates(g.delta);
      moveClay(g.patch,vector(delta));
      commit({type:"pull",part:g.part,point:g.point,radius:g.radius,delta},true);
    } else if (g.type==="draw") {
      commit({type:"draw",points:g.points,ink,radius:strokeRadius(g)});
    } else if (g.type==="paint" && !g.started) {
      const mat=[].concat(parts[g.part].material)[g.slot];
      if (!mat.color.equals(new THREE.Color(ink))) commit({type:"paint",part:g.part,slot:g.slot,ink});
      else showTip("这里已经是这个颜色了");
    }
    redraw();
  }

  // Render previews with the same camera and materials as the flower on the workbench.
  function shapeSamples() {
    const sampleScene=new THREE.Scene();
    lightGarden(sampleScene);
    const view=new THREE.OrthographicCamera(-1.5,1.5,1.18,-1.18,.1,20);
    view.position.set(.16,1.70,6);
    view.lookAt(0,.98,0);
    const size=renderer.getSize(new THREE.Vector2()), ratio=renderer.getPixelRatio();
    renderer.setPixelRatio(1);
    for (const button of $all("button[data-shape]")) {
      const sample=button.querySelector("canvas");
      if (!sample || button.dataset.shape==="free" || !Object.hasOwn(shapeNames,button.dataset.shape)) continue;
      const mesh=makeFlower(button.dataset.shape);
      sampleScene.add(mesh);
      view.right = view.top * sample.width/sample.height;
      view.left = -view.right;
      view.updateProjectionMatrix();
      renderer.setSize(sample.width,sample.height,false);
      renderer.render(sampleScene,view);
      sample.getContext("2d").drawImage(canvas,0,0,sample.width,sample.height);
      sample.dataset.ready = button.dataset.ready = "true";
      sampleScene.remove(mesh); releaseModel(mesh);
    }
    renderer.setPixelRatio(ratio);
    renderer.setSize(size.x,size.y,false);
    render();
  }

  // The scenery and sculpture are rendered once. Naming a card repaints only its caption.
  function printCaption() {
    clearTimeout(captionTimer);
    captionTimer = 0;
    if (!postcard) return;
    const title = flowerName.trim() || shapeNames[shape];
    const ctx = postcard.getContext("2d");
    ctx.fillStyle = "#fffbf2";
    ctx.fillRect(64,1356,1072,245);
    ctx.fillStyle = "#3a3047";
    let lines;
    for (const size of [104,84,68,56]) {
      ctx.font = "700 "+size+"px "+postcardFont;
      lines = [""];
      for (const char of Array.from(title)) {
        const index = lines.length-1;
        if (lines[index] && ctx.measureText(lines[index]+char).width>1032) lines.push(char);
        else lines[index]+=char;
      }
      if (lines.length===1 || (size<100 && lines.length<=2)) break;
    }
    lines.forEach((line,i)=>ctx.fillText(line,79,lines.length===1 ? 1510 : 1452 + 92*i));
    const url = postcard.toDataURL("image/png");
    byId("preview").src = byId("download").href = byId("printSheet").src = url;
    byId("preview").alt = "《"+title+"》的花园明信片";
    byId("download").download = "捏捏花园-"+title.replace(/[\\/:*?"<>|]/g,"－")+".png";
  }

  function saveCard() {
    if (cardDialog.open || !parts.length) return;
    interruptInput();
    artwork.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(artwork,true).expandByObject(base,true);
    const center = bounds.getCenter(new THREE.Vector3());
    const right = new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
    const up = new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion);
    const back = new THREE.Vector3(0,0,1).applyQuaternion(camera.quaternion);
    postcard = document.createElement("canvas");
    postcard.width=1200; postcard.height=1800;
    const ctx=postcard.getContext("2d");
    ctx.fillStyle="#fffbf2"; ctx.fillRect(0,0,1200,1800);
    ctx.fillStyle="#4c3b60"; ctx.font="700 50px "+postcardFont;
    ctx.fillText("捏捏花园",78,119);
    ctx.fillStyle="#685c70"; ctx.font="500 34px "+postcardFont;
    ctx.textAlign="right"; ctx.fillText("花园明信片",1120,115); ctx.textAlign="left";

    // Punch the stamp edge out of the picture, leaving clean paper around the artwork.
    const stamp={x:50,y:179,w:1100,h:1144};
    ctx.save();
    ctx.beginPath();ctx.rect(stamp.x,stamp.y,stamp.w,stamp.h);ctx.clip();
    ctx.beginPath();ctx.rect(stamp.x,stamp.y,stamp.w,stamp.h);
    const notch=(x,y)=>{ctx.moveTo(x+8,y);ctx.arc(x,y,8,0,2*Math.PI);};
    for (let i=0;i<25;i++) {
      const x=stamp.x+(i+.5)*stamp.w/25;
      notch(x,stamp.y);notch(x,stamp.y+stamp.h);
    }
    for (let i=0;i<26;i++) {
      const y=stamp.y+(i+.5)*stamp.h/26;
      notch(stamp.x,y);notch(stamp.x+stamp.w,y);
    }
    ctx.clip("evenodd");
    const air=ctx.createLinearGradient(0,stamp.y,0,stamp.y+stamp.h);
    air.addColorStop(0,"#bad7f4");air.addColorStop(.64,"#ede5ee");air.addColorStop(1,"#b5e1dc");
    ctx.fillStyle=air;ctx.fillRect(stamp.x,stamp.y,stamp.w,stamp.h);
    if (shore.naturalWidth) {
      const sourceWidth = shore.naturalHeight*stamp.w/stamp.h;
      ctx.drawImage(shore,shore.naturalWidth*.19,0,sourceWidth,shore.naturalHeight,stamp.x,stamp.y,stamp.w,stamp.h);
      ctx.fillStyle="#fff6ed3b";ctx.fillRect(stamp.x,stamp.y,stamp.w,stamp.h);
    }

    let maxX=0,maxY=0;
    const v=new THREE.Vector3();
    for (const mesh of [...parts,base]) {
      const pos=mesh.geometry.attributes.position;
      for (let i=0;i<pos.count;i++) {
        v.fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld).sub(center);
        maxX=Math.max(maxX,Math.abs(v.dot(right)));
        maxY=Math.max(maxY,Math.abs(v.dot(up)));
      }
    }
    const frame={x:83,y:220,w:1034,h:1075};
    const aspect=frame.w/frame.h, top=Math.max(.4,maxY,maxX/aspect)*1.1;
    const shot=new THREE.OrthographicCamera(-top*aspect,top*aspect,top,-top,.1,40);
    shot.position.copy(center).addScaledVector(back,10);
    shot.quaternion.copy(camera.quaternion);shot.updateMatrixWorld();
    const size=renderer.getSize(new THREE.Vector2()),ratio=renderer.getPixelRatio();
    const oldTint=base.material.color.clone();
    try {
      base.material.color.set("#f4b3c8");
      renderer.setPixelRatio(1);renderer.setSize(frame.w,frame.h,false);
      renderer.render(scene,shot);ctx.drawImage(canvas,frame.x,frame.y);
    } finally {
      base.material.color.copy(oldTint);
      renderer.setPixelRatio(ratio);renderer.setSize(size.x,size.y,false);
      render();
    }
    ctx.restore();
    ctx.strokeStyle="#ded1ce";ctx.lineWidth=3;
    ctx.beginPath();ctx.moveTo(80,1608);ctx.lineTo(1120,1608);ctx.stroke();
    ctx.fillStyle="#65576a";ctx.font="38px "+postcardFont;
    const date=new Intl.DateTimeFormat("zh-CN",{year:"numeric",month:"long",day:"numeric"});
    ctx.fillText(date.format(new Date()),80,1701);
    const pigments=new Set();
    for (const mesh of parts) {
      for (const mat of [].concat(mesh.material)) pigments.add("#"+mat.color.getHexString());
    }
    const inks=[...pigments].slice(0,8);
    inks.forEach((tint,i)=>{
      const x=1102-(inks.length-1-i)*38;
      ctx.fillStyle=tint;ctx.beginPath();ctx.arc(x,1687,15,0,2*Math.PI);ctx.fill();
      ctx.strokeStyle="#352d402e";ctx.lineWidth=2;ctx.stroke();
    });
    if (nameInput) {
      nameInput.placeholder=shapeNames[shape];
      nameInput.value=flowerName;
    }
    printCaption();
    byId("downloadStatus").textContent="";
    cardDialog.showModal();
  }

  function pairPose() {
    const [a,b] = fingers.values();
    const dx=b.x-a.x, dy=b.y-a.y;
    return {x:(a.x+b.x)/2, y:(a.y+b.y)/2, dx, dy, span:Math.hypot(dx,dy)};
  }

  function orbitTo(next) {
    yaw -= (next.x-orbit.x)*2*Math.PI/canvas.clientWidth;
    pitch = clamp(pitch+(next.y-orbit.y)*2/canvas.clientHeight,-.18,.68);
    // The signed angle between the two separation vectors stays continuous across ±π.
    if (orbit.span>14 && next.span>14) {
      yaw += Math.atan2(orbit.dx*next.dy-orbit.dy*next.dx,orbit.dx*next.dx+orbit.dy*next.dy);
    }
    orbit=next;
    aim(); redraw();
  }

  function endOrbit() {
    if (!orbit) return;
    orbit=null;
    fitComposition(); persist(); redraw();
    showTip();
  }

  function down(e) {
    if (e.button!==0) return;
    canvas.setPointerCapture(e.pointerId);
    if (e.pointerType!=="touch") {
      if (!fingers.size) start(e);
      return;
    }
    fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if (fingers.size===1 && !waitForLift) {
      start(e);
    } else if (fingers.size===2 && !waitForLift) {
      // Revert the first finger's live patch or half-drawn strand before rotating.
      finish(null,true);
      waitForLift=true;
      orbit=pairPose();
      showTip("双指转动中",0);
    } else {
      endOrbit();
    }
  }
  function pointerMove(e) {
    if (e.pointerType==="touch") {
      if (!fingers.has(e.pointerId)) return;
      fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if (orbit) { orbitTo(pairPose()); return; }
      if (waitForLift) return;
    }
    move(e);
  }
  function pointerEnd(e,cancelled) {
    if (e.pointerType!=="touch") { finish(e,cancelled); return; }
    if (!fingers.has(e.pointerId)) return;
    if (orbit) {
      if (!cancelled) {
        fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});
        orbitTo(pairPose());
      }
      endOrbit();
    } else if (!waitForLift) finish(e,cancelled);
    fingers.delete(e.pointerId);
    if (!fingers.size) waitForLift=false;
  }
  function interruptInput() {
    finish(null,true);
    endOrbit();
    waitForLift=fingers.size>0;
  }

  canvas.addEventListener("pointerdown",down);
  canvas.addEventListener("pointermove",pointerMove);
  canvas.addEventListener("pointerup",e=>pointerEnd(e,false));
  canvas.addEventListener("pointercancel",e=>pointerEnd(e,true));
  canvas.addEventListener("lostpointercapture",e=>pointerEnd(e,true));
  canvas.addEventListener("contextmenu",e=>e.preventDefault());
  canvas.addEventListener("keydown",e=>{
    if (fingers.size || gesture) return;
    const turn=.12;
    switch (e.key) {
      case "ArrowLeft": yaw-=turn; break;
      case "ArrowRight": yaw+=turn; break;
      case "ArrowUp": pitch=clamp(pitch+turn,-.18,.68); break;
      case "ArrowDown": pitch=clamp(pitch-turn,-.18,.68); break;
      default: return;
    }
    e.preventDefault();
    fitComposition(); persist(); redraw();
  });
  document.addEventListener("visibilitychange",()=>{
    if (document.hidden) {
      interruptInput();
      fingers.clear();
      waitForLift=false;
    }
  });
  $all("button[data-mode]").forEach(button=>button.addEventListener("click",()=>{
    interruptInput();
    mode=button.dataset.mode; persist(); sync();
  }));
  $all("button[data-shape]").forEach(button=>button.addEventListener("click",()=>{
    interruptInput();
    const next = button.dataset.shape;
    if (shape!==next || (next==="free" && parts.length)) {
      mode = next==="free" ? "draw" : "sculpt";
      flowerName = "";
      commit({type:"shape",kind:next});
      showTip(next==="free" ? "已换到空台，可撤销" : "已换为"+shapeNames[shape]+"，可撤销",3200);
    }
    const chooser = byId("startChooser");
    if (chooser?.matches(":popover-open")) chooser.hidePopover();
    byId("openStarts")?.focus({preventScroll:true});
  }));
  $all("[data-color]").forEach(button=>button.addEventListener("click",()=>{
    interruptInput(); ink=button.dataset.color; persist(); sync();
  }));
  $all("button[data-size]").forEach(button=>button.addEventListener("click",()=>{
    interruptInput(); size=button.dataset.size; persist(); sync();
  }));
  function step(offset) {
    const change = history[offset < 0 ? cursor-1 : cursor];
    if (!change) return;
    interruptInput(); cursor+=offset;
    rebuild();
    if (change.type==="shape") { mode=shape==="free" ? "draw" : "sculpt"; sync(); }
    persist();
    showTip((offset<0 ? "已撤销" : "已重做") + editName(change));
  }
  byId("undo").addEventListener("click",()=>step(-1));
  byId("redo").addEventListener("click",()=>step(1));
  const saveButton = byId("save");
  saveButton.addEventListener("click", async () => {
    if (!parts.length || saveButton.getAttribute("aria-busy")==="true" || cardDialog.open) return;
    saveButton.setAttribute("aria-busy","true");
    saveButton.querySelector("span").textContent="生成中…";
    // Paint the pending state before the high-resolution WebGL readback.
    await new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    try {
      try { await shore.decode(); } catch { /* The same stamp has a sky gradient offline. */ }
      saveCard();
    } catch {
      showTip("花卡生成失败，请再试一次");
    } finally {
      saveButton.removeAttribute("aria-busy");
      saveButton.querySelector("span").textContent="预览花卡";
    }
  });
  nameInput?.addEventListener("input",()=>{
    renameFlower(nameInput.value.slice(0,32));
    persist();
    clearTimeout(captionTimer);
    captionTimer=setTimeout(printCaption,170);
  });
  byId("download").addEventListener("click",()=>{
    if (captionTimer) printCaption();
    byId("downloadStatus").textContent=window.matchMedia("(pointer:coarse)").matches
      ? "已请求下载，也可长按花卡保存" : "已请求下载 PNG 原图";
  });
  byId("close").addEventListener("click",()=>cardDialog.close());
  byId("print").addEventListener("click",async ()=>{
    if (captionTimer) printCaption();
    try { await byId("printSheet").decode(); } catch { return; }
    if (cardDialog.open) window.print();
  });
  window.addEventListener("beforeprint",()=>{
    if (!cardDialog.open) return;
    if (captionTimer) printCaption();
    document.body.classList.add("printing-card"); cardDialog.close();
  });
  window.addEventListener("afterprint",()=>{
    if (!document.body.classList.contains("printing-card")) return;
    document.body.classList.remove("printing-card"); cardDialog.showModal();
  });
  setFlower("free");
  restore(); sync(); resize();
  requestAnimationFrame(()=>requestAnimationFrame(shapeSamples));
  new ResizeObserver(resize).observe(stage);
}
