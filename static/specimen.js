import * as THREE from "./vendor/three.module.min.js";

const tau = Math.PI * 2;
const sphere = new THREE.SphereGeometry(1, 36, 24);
const sets = [
  ["#86d5ec", "#ff8cc9", "#9b71ed", "#ffaf58"],
  ["#cc9bf0", "#6cd8e6", "#ff8fbb", "#ffd56e"],
  ["#ffadbb", "#ab85e9", "#61d4da", "#ffd270"],
  ["#93e0c3", "#ffac85", "#93a3f2", "#ffc65f"],
  ["#81b7f7", "#f594d7", "#a48cf3", "#ffbb68"],
  ["#f6b6df", "#82d6ec", "#ab8deb", "#ffc36a"],
];
const skies = [
  ["#c1e5ff", "#effaff", "#edb8e0"], ["#dcd1ff", "#fff0f9", "#fcc297"],
  ["#aee9e5", "#edfff4", "#f5d981"], ["#ffd9d8", "#fff6ef", "#c7b6f8"],
];
const labels = { calla: "卷瓣花", knot: "彩环花", puff: "泡泡花" };

// Object-space grain stays seamless on freshly remeshed clay, including meshes
// without UV coordinates. The two scales describe soft kneading and fine pores.
const claySurface = `
varying vec3 vClayPosition;
float clayHash(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
float clayNoise(vec3 p) {
  vec3 cell = floor(p);
  vec3 local = fract(p);
  vec3 blend = local * local * local * (local * (local * 6.0 - 15.0) + 10.0);
  return mix(
    mix(mix(clayHash(cell), clayHash(cell + vec3(1, 0, 0)), blend.x),
        mix(clayHash(cell + vec3(0, 1, 0)), clayHash(cell + vec3(1, 1, 0)), blend.x), blend.y),
    mix(mix(clayHash(cell + vec3(0, 0, 1)), clayHash(cell + vec3(1, 0, 1)), blend.x),
        mix(clayHash(cell + vec3(0, 1, 1)), clayHash(cell + vec3(1, 1, 1)), blend.x), blend.y), blend.z);
}
`;

export function clay(color, extras = {}) {
  const material = new THREE.MeshPhysicalMaterial({
    color, roughness: .71, metalness: 0, clearcoat: 0,
    ior: 1.44, specularIntensity: .48, envMapIntensity: .48,
    sheen: .035, sheenColor: new THREE.Color("#ffe8d5"), sheenRoughness: .9,
    ...extras,
  });
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vClayPosition;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvClayPosition = position * vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\n" + claySurface)
      .replace("#include <roughnessmap_fragment>", `
        #include <roughnessmap_fragment>
        float kneading = clayNoise(vClayPosition * 19.0);
        float poreSize = length(fwidth(vClayPosition)) * 150.0;
        float poreVisibility = 1.0 - smoothstep(.3, 1.4, poreSize);
        float pores = clayNoise(vClayPosition * 150.0);
        roughnessFactor = clamp(roughnessFactor + (kneading - .5) * .085, .58, .95);
        diffuseColor.rgb *= .975 + .035 * kneading;
      `)
      .replace("#include <normal_fragment_maps>", `
        #include <normal_fragment_maps>
        float clayHeight = kneading * .0012 + pores * .00065 * poreVisibility;
        vec3 clayDx = dFdx(-vViewPosition);
        vec3 clayDy = dFdy(-vViewPosition);
        vec3 clayAcross = cross(clayDy, normal);
        vec3 clayAlong = cross(normal, clayDx);
        float clayArea = dot(clayDx, clayAcross);
        vec3 clayGradient = sign(clayArea) * (dFdx(clayHeight) * clayAcross + dFdy(clayHeight) * clayAlong);
        normal = normalize(abs(clayArea) * normal - clayGradient);
      `);
  };
  material.customProgramCacheKey = () => "soft-clay-grain-v3";
  return material;
}

export function lump(parent, color, pos, radii, tilt = 0) {
  const mesh = new THREE.Mesh(sphere, clay(color));
  mesh.position.fromArray(pos);
  mesh.scale.fromArray(radii);
  mesh.rotation.z = tilt;
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function cord(parent, points, radius, color, closed = false) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)), closed);
  const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, closed ? 64 : 36, radius, 14, closed), clay(color));
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

// A thick, cupped sheet of clay: the two surfaces curl together and meet in a rounded lip.
function spathe(tint, bend) {
  const rows = 40, columns = 38;
  const points = [], uvs = [], indices = [], shading = [];
  // The back of the petal rolls past the lip. Two smooth profiles keep the throat open.
  const curve = points => new THREE.CatmullRomCurve3(
    points.map(([reach,height])=>new THREE.Vector3(reach,height,0)), false, "catmullrom", .44);
  const tip = .54 + bend*.62;
  const back = curve([[0,0],[.035,.31],[-.075,.65],[-.35,.99],[-.56,1.33],
    [-.51,1.65],[-.23,1.91],[.22,2.04],[tip,1.94]]);
  const lip = curve([[.09,.01],[.20,.30],[.28,.59],[.35,.77],[.40,.99],
    [.32,1.25],[.38,1.52],[.55,1.77],[tip+.017,1.925]]);
  const stride = columns + 1, layer = stride * (rows + 1);
  const surface = [];
  for (let j = 0; j <= rows; j++) {
    const t = j / rows, rear = back.getPoint(t), front = lip.getPoint(t);
    const angle = 2.62 - 1.11*t;
    const swell = Math.sin(Math.PI*t);
    const width = .028 + .096*(1-t)**2 + .50*Math.max(0,Math.sin(Math.PI*t**1.32))**.69;
    const heading = .68 + .46*t + .31*swell;
    const sin = Math.sin(heading), cos = Math.cos(heading);
    for (let i = 0; i <= columns; i++) {
      const u = 2*i/columns - 1;
      const edge = (1-Math.cos(angle*u))/(1-Math.cos(angle));
      const forward = THREE.MathUtils.lerp(rear.x,front.x,edge);
      const rise = THREE.MathUtils.lerp(rear.y,front.y,edge) - .17*u*swell**2;
      const across = width*Math.sin(angle*u) + .06*Math.sin(Math.PI*t)*t;
      surface.push(new THREE.Vector3(sin*forward + cos*across, rise, cos*forward - sin*across));
    }
  }
  const across = new THREE.Vector3(), along = new THREE.Vector3(), point = new THREE.Vector3();
  for (const side of [1, -1]) {
    for (let j = 0; j <= rows; j++) {
      const t = j / rows;
      const thickness = .015 + .031*Math.sin(Math.PI*t);
      const baseTint = (1-t)**2;
      for (let i = 0; i <= columns; i++) {
        const k = j*stride+i;
        across.subVectors(surface[i === columns ? k : k+1],surface[i === 0 ? k : k-1]);
        along.subVectors(surface[j === rows ? k : k+stride],surface[j === 0 ? k : k-stride]);
        const normal = across.cross(along).normalize();
        point.copy(surface[k]).addScaledVector(normal,side*thickness);
        points.push(point.x,point.y,point.z);
        uvs.push(i/columns,t);
        shading.push(1-.05*baseTint,1,1-.61*baseTint);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  for (let side = 0; side < 2; side++) {
    const start = indices.length;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        const a = j * stride + i + side * layer, b = a + 1, c = a + stride, d = c + 1;
        if (side === 0) indices.push(a,b,c, b,d,c);
        else indices.push(a,c,b, b,c,d);
      }
    }
    geo.addGroup(start, indices.length - start, side);
  }
  const rimStart = indices.length;
  const edge = (a,b) => indices.push(a,a+layer,b, b,a+layer,b+layer);
  for (let i = 0; i < columns; i++) {
    edge(i,i+1);
    edge(rows*stride+i+1,rows*stride+i);
  }
  for (let j = 0; j < rows; j++) {
    edge((j+1)*stride,j*stride);
    edge(j*stride+columns,(j+1)*stride+columns);
  }
  geo.addGroup(rimStart, indices.length - rimStart, 2);
  geo.setAttribute("position", new THREE.Float32BufferAttribute(points,3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs,2));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(shading,3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const lipColor = new THREE.Color(tint).lerp(new THREE.Color("#fff0c7"), .43);
  const mesh = new THREE.Mesh(geo, ["#ffe6a2",tint,lipColor].map(c=>clay(c,{vertexColors:true})));
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

function makeCalla(tint, bend) {
  const plant = new THREE.Group();
  const shell = spathe(tint, bend);
  shell.rotation.y = -.04;
  plant.add(shell);
  const core = lump(plant, "#ffae62", [.135,.66,.115], [.115,.47,.125], -.34);
  core.rotation.x = .18;
  lump(plant, "#a8dfab", [.22,.27,.14], [.105,.36,.097], -.58);
  lump(plant, "#98d5b2", [-.092,.11,.07], [.072,.16,.067], .39);
  return plant;
}

function makeKnot(colors, twist) {
  const plant = new THREE.Group();
  // Each loop dives behind its neighbour and emerges at the next crossover.
  const strands = [
    {color: colors[2], r: .223, points: [
      [-.69,.33,.13],[-.26,.24,.18],[.23,.25,.16],[.52,.44,.07],
      [.47,.68,-.12],[.06,.72,-.25],[-.40,.67,-.26],[-.73,.51,-.04],
    ]},
    {color: colors[1], r: .226, points: [
      [.16,.60,-.20],[.56,.48,-.16],[.78,.67,.06],[.70,.96,.20],
      [.40,1.13,.29],[.10,1.08,.30],[-.06,.88,.16],
    ]},
    {color: colors[0], r: .218, points: [
      [-.35,.82,.13],[-.59,1.04,.22],[-.57,1.37,.18],[-.39,1.59,.07],
      [-.10,1.58,-.03],[.17,1.39,-.19],[.17,1.10,-.21],[-.05,.85,-.07],
    ]},
  ];
  for (const strand of strands) cord(plant,strand.points,strand.r,strand.color,true);
  lump(plant,colors[1],[-.20,1.72,-.17],[.19,.26,.18],.18);
  lump(plant,colors[3],[-.22,1.83,-.06],[.35,.135,.24],.11);
  lump(plant,colors[3],[-.57,.28,.34],[.15,.19,.12],-.35);
  plant.rotation.y = twist * .56;
  return plant;
}

function makePuff(colors, petals) {
  const plant = new THREE.Group();
  cord(plant, [[.09,.02,0],[.02,.4,-.02],[-.07,.77,.015],[0,1.12,0]], .084, "#83d8ab");
  lump(plant, "#9de3b7", [-.17,.42,.01], [.14,.31,.103], .83);
  lump(plant, "#a7e1a9", [.19,.31,.07], [.14,.27,.11], -.94);
  petals.forEach(p => {
    const a = p.a * Math.PI / 180, distance = .31 + p.l/230;
    const lobe = lump(plant, colors[p.c === 1 ? 1 : 0],
      [Math.sin(a)*distance,1.20+Math.cos(a)*distance,-.04+p.c*.014],
      [.16+p.w/155,.27+p.l/260,.16], -a);
    lobe.rotation.x = -.10;
  });
  lump(plant, colors[3], [0,1.20,.14], [.245,.25,.18]);
  return plant;
}

export function sculptFlower(kind, colors, variation = {}) {
  let plant;
  if (kind === "calla") plant = makeCalla(colors[0], variation.bend ?? .34);
  else if (kind === "knot") plant = makeKnot(colors, variation.twist ?? -.08);
  else plant = makePuff(colors, variation.petals);
  plant.userData.kind = kind;
  return plant;
}

export function releaseModel(group) {
  const materials = new Set(), geometries = new Set();
  group.traverse(object => {
    if (object.geometry && object.geometry !== sphere) geometries.add(object.geometry);
    if (object.material) for (const material of [].concat(object.material)) materials.add(material);
  });
  geometries.forEach(geometry => geometry.dispose());
  materials.forEach(material => material.dispose());
}

// Large soft light sources give curved clay a broad highlight, including inside the rolled petal.
function studioReflections() {
  const width = 128, height = 64;
  const pixels = new Uint16Array(width*height*4);
  const key = new THREE.Vector3(-.64,.66,.46).normalize();
  const rim = new THREE.Vector3(.65,.62,-.45).normalize();
  const dir = new THREE.Vector3();
  for (let y=0; y<height; y++) {
    const latitude = (y+.5)/height*Math.PI;
    for (let x=0; x<width; x++) {
      const longitude = ((x+.5)/width-.5)*tau;
      dir.set(Math.cos(longitude)*Math.sin(latitude),-Math.cos(latitude),Math.sin(longitude)*Math.sin(latitude));
      const sun = Math.max(0,dir.dot(key))**18*3.4;
      const edge = Math.max(0,dir.dot(rim))**11*1.8;
      const sky = .085 + .105*Math.max(0,dir.y);
      const rgb = [sky+sun+edge*.84,sky+sun*.90+edge*.90,sky*1.22+sun*.78+edge];
      const i=(y*width+x)*4;
      for (let c=0; c<3; c++) pixels[i+c]=THREE.DataUtils.toHalfFloat(rgb[c]);
      pixels[i+3]=THREE.DataUtils.toHalfFloat(1);
    }
  }
  const texture=new THREE.DataTexture(pixels,width,height,THREE.RGBAFormat,THREE.HalfFloatType);
  texture.mapping=THREE.EquirectangularReflectionMapping;
  texture.magFilter=texture.minFilter=THREE.LinearFilter;
  texture.needsUpdate=true;
  return texture;
}
const reflections = studioReflections();

export function lightGarden(scene, shadows = false) {
  scene.environment = reflections;
  scene.add(new THREE.HemisphereLight(0xfff9ee, 0xb2aed5, 1.0));
  const sun = new THREE.DirectionalLight(0xffeed1, 2.55);
  sun.position.set(-4,6,4);
  sun.castShadow = shadows;
  sun.shadow.mapSize.set(1024,1024);
  Object.assign(sun.shadow.camera, {left:-5,right:5,top:5,bottom:-5,near:.1,far:25});
  sun.shadow.normalBias = .018;
  scene.add(sun);
  const rim = new THREE.DirectionalLight(0xfff6e9, 2.05);
  rim.position.set(3,4,-3);
  scene.add(rim);
  const fill = new THREE.DirectionalLight(0xe0f4ff, .48);
  fill.position.set(2,1,4);
  scene.add(fill);
}

// The sculpting table uses a broad window key and quiet fill. Shadows retain
// the contact between adjacent lumps without a bright plastic rim.
export function clayStudioLighting(scene, shadows = true) {
  scene.environment = reflections;
  scene.add(new THREE.HemisphereLight(0xfff5e7, 0xc0b2b3, .92));
  const window = new THREE.DirectionalLight(0xffedd7, 1.90);
  window.position.set(-3.5, 5, 5);
  scene.add(window);
  // Only this smaller part of the illumination is occluded. It keeps distant
  // cast shadows light while the nearly overhead direction anchors the clay.
  const contact = new THREE.DirectionalLight(0xffedd7, .75);
  contact.position.set(-2.5, 8, 3.5);
  contact.castShadow = shadows;
  contact.shadow.mapSize.set(512, 512);
  Object.assign(contact.shadow.camera, {left:-2.8, right:2.8, top:3.6, bottom:-1.7, near:.1, far:18});
  contact.shadow.normalBias = .006;
  contact.shadow.bias = -.00008;
  contact.shadow.radius = 5;
  scene.add(contact);
  const fill = new THREE.DirectionalLight(0xe5edf9, .62);
  fill.position.set(4, 1.8, 3);
  scene.add(fill);
  const bounce = new THREE.DirectionalLight(0xffd9bd, .40);
  bounce.position.set(1, 4, -4);
  scene.add(bounce);
}

function typeFor(work) { return ["calla","knot","puff"][(work.id-1)%3]; }
export function shapeLabel(work) { return labels[typeFor(work)]; }

function colorsFor(work) {
  const colors = [...sets[work.palette % sets.length]];
  if (work.id === 1) colors[0] = "#90d5eb";
  if (typeFor(work) === "knot") {
    const variants = ["#55cfe5","#77c9fc","#73dbc9"];
    colors[0] = variants[work.center.c % 3];
    colors[1] = "#f66bbb";
    colors[2] = "#9670e6";
  }
  return colors;
}

let thumbnailScene;
function getThumbnailScene() {
  if (thumbnailScene !== undefined) return thumbnailScene;
  try {
    const renderer = new THREE.WebGLRenderer({alpha:true, antialias:true, preserveDrawingBuffer:true});
    renderer.setClearColor(0x000000,0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = .98;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const scene = new THREE.Scene();
    lightGarden(scene, true);
    const camera = new THREE.OrthographicCamera(-2,2,2,-2,.1,30);
    camera.position.set(.75,2.45,6.5);
    camera.lookAt(0,.81,0);
    thumbnailScene = { renderer,scene,camera };
    renderer.domElement.addEventListener("webglcontextlost", () => { thumbnailScene = null; });
  } catch { thumbnailScene = null; }
  return thumbnailScene;
}

// The plaza also works in browsers with hardware acceleration switched off.
function paintFlat(ctx, kind, colors, work) {
  const {width:w,height:h} = ctx.canvas;
  ctx.save();
  ctx.translate(w/2,h*.76);
  ctx.scale(h/180,h/180);
  function oval(x,y,rx,ry,ink,angle=0) {
    const grad = ctx.createLinearGradient(x-rx,y-ry,x+rx*.7,y+ry);
    grad.addColorStop(0,"#fff5e8"); grad.addColorStop(.36,ink); grad.addColorStop(1,ink);
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.ellipse(x,y,rx,ry,angle,0,tau); ctx.fill();
  }
  oval(0,7,61,13,"#efb2d8");
  if (kind === "calla") {
    ctx.fillStyle=colors[0]; ctx.beginPath(); ctx.moveTo(-9,1);
    ctx.bezierCurveTo(-13,-25,-62,-67,-25,-104); ctx.bezierCurveTo(-2,-126,32,-112,38,-91);
    ctx.bezierCurveTo(3,-83,18,-33,-2,1); ctx.fill();
    oval(7,-76,23,36,"#ffe4a0",.45); oval(5,-55,7,18,colors[3],.24);
    oval(10,-15,7,18,"#a5dbaa",.4);
  } else if (kind === "knot") {
    for (let i=0;i<3;i++) {
      const a = i*tau/3;
      ctx.save();ctx.translate(0,-45);ctx.rotate(a);ctx.lineWidth=17;ctx.strokeStyle=colors[i];
      ctx.beginPath();ctx.ellipse(0,-19,17,26,.16,0,tau);ctx.stroke();ctx.restore();
    }
    oval(0,-89,18,8,colors[3]);
  } else {
    oval(0,-30,4,32,"#8bd3ae");
    work.petals.forEach(p => {
      const a=p.a*Math.PI/180;
      oval(22*Math.sin(a),-67-22*Math.cos(a),11,17,colors[0],a);
    });
    oval(0,-67,13,13,colors[3]);
  }
  ctx.restore();
}

export function paintWork(canvas, work) {
  const ctx = canvas.getContext("2d");
  const w = canvas.width, h = canvas.height, kind = typeFor(work);
  const colors = colorsFor(work);
  const [top,bottom,land] = skies[(work.id-1) % skies.length];
  const sky = ctx.createLinearGradient(0,0,w*.25,h);
  sky.addColorStop(0,top); sky.addColorStop(1,bottom);
  ctx.fillStyle = sky; ctx.fillRect(0,0,w,h);
  const shadow = ctx.createRadialGradient(0,0,.1,0,0,1);
  shadow.addColorStop(0,"#8871ad55"); shadow.addColorStop(1,"#8871ad00");
  ctx.save();ctx.translate(w*.5,h*.88);ctx.scale(w*.36,h*.08);
  ctx.fillStyle = shadow; ctx.fillRect(-1,-1,2,2); ctx.restore();
  const view = getThumbnailScene();
  if (!view) { paintFlat(ctx,kind,colors,work); return; }

  const group = new THREE.Group();
  const first = work.petals[0], last = work.petals[work.petals.length-1];
  const plant = sculptFlower(kind, colors, {
    bend:.20+first.w/75, twist:(first.a+last.c)*.017, petals:work.petals,
  });
  plant.scale.set(.92+first.w/160,.85+first.l/200,.96);
  plant.rotation.y += (work.leaves[0].a-45)*.014;
  group.add(plant);
  const island = lump(group,land,[0,-.10,0],[1.17,.23,.86]);
  island.rotation.y = .3;
  lump(group,"#a6dfbb",[-.70,.13,.15],[.10,.25,.10],.46);
  lump(group,"#d5edac",[-.55,.14,.20],[.082,.17,.09],-.4);
  const {renderer,scene,camera} = view;
  const topEdge = 1.48;
  camera.top=topEdge;camera.bottom=-topEdge;
  camera.left=-topEdge*w/h;camera.right=-camera.left;camera.updateProjectionMatrix();
  if (renderer.domElement.width !== w || renderer.domElement.height !== h) renderer.setSize(w,h,false);
  scene.add(group);
  try {
    renderer.render(scene,camera);
    ctx.drawImage(renderer.domElement,0,0);
  } finally {
    scene.remove(group);
    releaseModel(group);
  }
}
