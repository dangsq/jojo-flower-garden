import * as THREE from "./vendor/three.module.min.js";

const clamp = THREE.MathUtils.clamp;
const corners = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
];
const tetrahedra = [
  [0, 5, 1, 6],
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6],
];
const edges = [
  [0, 1],
  [0, 2],
  [0, 3],
  [1, 2],
  [1, 3],
  [2, 3],
];
const triangles = [
  [],
  [0, 2, 1],
  [0, 3, 4],
  [1, 2, 4, 1, 4, 3],
  [1, 5, 3],
  [0, 2, 5, 0, 5, 3],
  [0, 1, 5, 0, 5, 4],
  [2, 5, 4],
  [2, 4, 5],
  [0, 4, 5, 0, 5, 1],
  [0, 3, 5, 0, 5, 2],
  [1, 3, 5],
  [1, 3, 4, 1, 4, 2],
  [0, 4, 3],
  [0, 1, 2],
  [],
];
const scratch = new THREE.Color();

// One continuous field supplies a closed outer surface. Dragging transports
// volume through a smooth, bounded displacement instead of folding triangles.
export class ClayVolume {
  constructor() {
    this.n = 57;
    this.step = 0.055;
    this.origin = [-1.54, -0.055, -1.54];
    this.length = this.n ** 3;
    this.field = new Float32Array(this.length).fill(-0.25);
    this.colors = new Float32Array(this.length * 3);
    this.occupied = 0;
  }
  index(x, y, z) {
    return x + this.n * (y + this.n * z);
  }
  snapshot() {
    return { field: this.field.slice(), colors: this.colors.slice() };
  }
  restore(state) {
    this.field.set(state.field);
    this.colors.set(state.colors);
  }
  clear() {
    this.field.fill(-0.25);
    this.colors.fill(0);
  }
  bounds(point, radius) {
    return point.map((v, i) => [
      Math.max(1, Math.floor((v - radius - this.origin[i]) / this.step)),
      Math.min(
        this.n - 2,
        Math.ceil((v + radius - this.origin[i]) / this.step),
      ),
    ]);
  }
  each(point, radius, apply) {
    const b = this.bounds(point, radius),
      s = this.step,
      o = this.origin;
    for (let z = b[2][0]; z <= b[2][1]; z++)
      for (let y = b[1][0]; y <= b[1][1]; y++)
        for (let x = b[0][0]; x <= b[0][1]; x++) {
          apply(this.index(x, y, z), o[0] + x * s, o[1] + y * s, o[2] + z * s);
        }
  }
  add(point, radius, ink) {
    scratch.set(ink);
    const blend = 0.055;
    this.each(point, radius + blend + 0.04, (i, x, y, z) => {
      const d = radius - Math.hypot(x - point[0], y - point[1], z - point[2]);
      const old = this.field[i];
      const h = clamp(0.5 + (0.5 * (d - old)) / blend, 0, 1);
      this.field[i] = Math.min(
        0.25,
        old * (1 - h) + d * h + blend * h * (1 - h),
      );
      if (d > -0.08) {
        const mix = old < -0.08 ? 1 : h;
        this.colors[i * 3] += (scratch.r - this.colors[i * 3]) * mix;
        this.colors[i * 3 + 1] += (scratch.g - this.colors[i * 3 + 1]) * mix;
        this.colors[i * 3 + 2] += (scratch.b - this.colors[i * 3 + 2]) * mix;
      }
    });
    this.seal();
  }
  sample(array, x, y, z, stride = 1, channel = 0) {
    const px = clamp((x - this.origin[0]) / this.step, 0, this.n - 1.001),
      py = clamp((y - this.origin[1]) / this.step, 0, this.n - 1.001),
      pz = clamp((z - this.origin[2]) / this.step, 0, this.n - 1.001);
    const ix = Math.floor(px),
      iy = Math.floor(py),
      iz = Math.floor(pz),
      dx = px - ix,
      dy = py - iy,
      dz = pz - iz;
    let result = 0;
    for (let k = 0; k < 2; k++)
      for (let j = 0; j < 2; j++)
        for (let i = 0; i < 2; i++)
          result +=
            array[this.index(ix + i, iy + j, iz + k) * stride + channel] *
            (i ? dx : 1 - dx) *
            (j ? dy : 1 - dy) *
            (k ? dz : 1 - dz);
    return result;
  }
  deform(state, point, radius, delta) {
    this.restore(state);
    // |displacement| <= 0.32 radius bounds the spatial derivative below one.
    // The inverse warp remains one-to-one, including the rear of thin petals.
    const length = Math.hypot(...delta),
      scale = length ? Math.min(1, (radius * 0.32) / length) : 1;
    const d = delta.map((v) => v * scale);
    this.each(point, radius + Math.hypot(...d) + this.step, (i, x, y, z) => {
      const r = Math.hypot(x - point[0], y - point[1], z - point[2]) / radius;
      const weight = r < 1 ? (1 - r * r) ** 2 : 0;
      if (!weight) return;
      const sx = x - d[0] * weight,
        sy = y - d[1] * weight,
        sz = z - d[2] * weight;
      this.field[i] = this.sample(state.field, sx, sy, sz);
      for (let c = 0; c < 3; c++)
        this.colors[i * 3 + c] = this.sample(state.colors, sx, sy, sz, 3, c);
    });
    this.seal();
    return d;
  }
  smooth(point, radius, strength = 0.45) {
    const old = this.field.slice(),
      n = this.n;
    this.each(point, radius, (i, x, y, z) => {
      const t = Math.max(
        0,
        1 - Math.hypot(x - point[0], y - point[1], z - point[2]) / radius,
      );
      const average =
        (old[i - 1] +
          old[i + 1] +
          old[i - n] +
          old[i + n] +
          old[i - n * n] +
          old[i + n * n]) /
        6;
      this.field[i] += (average - old[i]) * strength * t * t;
    });
    this.seal();
  }
  paint(point, radius, ink) {
    scratch.set(ink);
    this.each(point, radius, (i, x, y, z) => {
      const t = clamp(
        (1 - Math.hypot(x - point[0], y - point[1], z - point[2]) / radius) * 5,
        0,
        1,
      );
      for (let c = 0; c < 3; c++)
        this.colors[i * 3 + c] +=
          ([scratch.r, scratch.g, scratch.b][c] - this.colors[i * 3 + c]) * t;
    });
  }
  seal() {
    const n = this.n;
    for (let a = 0; a < n; a++)
      for (let b = 0; b < n; b++) {
        this.field[this.index(0, a, b)] = this.field[this.index(n - 1, a, b)] =
          -0.055;
        this.field[this.index(a, 0, b)] = this.field[this.index(a, n - 1, b)] =
          -0.055;
        this.field[this.index(a, b, 0)] = this.field[this.index(a, b, n - 1)] =
          -0.055;
      }
  }
  geometry() {
    const n = this.n,
      s = this.step,
      o = this.origin,
      values = this.field;
    const positions = [],
      colors = [],
      normals = [],
      indices = [],
      shared = new Map();
    const ids = new Int32Array(8),
      vals = new Float32Array(8);
    const a = new THREE.Vector3(),
      b = new THREE.Vector3(),
      c = new THREE.Vector3(),
      normal = new THREE.Vector3();
    const vertex = (ia, ib) => {
      const lo = Math.min(ia, ib),
        hi = Math.max(ia, ib),
        key = lo * this.length + hi;
      const cached = shared.get(key);
      if (cached !== undefined) return cached;
      const t = values[ia] / (values[ia] - values[ib]);
      const az = Math.floor(ia / (n * n)),
        ay = Math.floor(ia / n) % n,
        ax = ia % n;
      const bz = Math.floor(ib / (n * n)),
        by = Math.floor(ib / n) % n,
        bx = ib % n;
      const x = o[0] + (ax + (bx - ax) * t) * s,
        y = o[1] + (ay + (by - ay) * t) * s,
        z = o[2] + (az + (bz - az) * t) * s;
      positions.push(x, y, z);
      for (let k = 0; k < 3; k++)
        colors.push(
          this.colors[ia * 3 + k] * (1 - t) + this.colors[ib * 3 + k] * t,
        );
      const e = s * 0.55;
      normal
        .set(
          this.sample(values, x - e, y, z) - this.sample(values, x + e, y, z),
          this.sample(values, x, y - e, z) - this.sample(values, x, y + e, z),
          this.sample(values, x, y, z - e) - this.sample(values, x, y, z + e),
        )
        .normalize();
      normals.push(normal.x, normal.y, normal.z);
      const index = positions.length / 3 - 1;
      shared.set(key, index);
      return index;
    };
    this.occupied = 0;
    for (let z = 0; z < n - 1; z++)
      for (let y = 0; y < n - 1; y++)
        for (let x = 0; x < n - 1; x++) {
          let mask = 0;
          for (let j = 0; j < 8; j++) {
            const p = corners[j];
            ids[j] = this.index(x + p[0], y + p[1], z + p[2]);
            vals[j] = values[ids[j]];
            if (vals[j] > 0) mask |= 1 << j;
          }
          if (mask) this.occupied++;
          if (mask === 0 || mask === 255) continue;
          for (const tet of tetrahedra) {
            let bits = 0;
            for (let j = 0; j < 4; j++) if (vals[tet[j]] > 0) bits |= 1 << j;
            const table = triangles[bits];
            for (let j = 0; j < table.length; j += 3) {
              const tri = [];
              for (let k = 0; k < 3; k++) {
                const edge = edges[table[j + k]];
                tri.push(vertex(ids[tet[edge[0]]], ids[tet[edge[1]]]));
              }
              a.fromArray(positions, tri[0] * 3);
              b.fromArray(positions, tri[1] * 3);
              c.fromArray(positions, tri[2] * 3);
              b.sub(a);
              c.sub(a);
              normal.crossVectors(b, c);
              a.fromArray(normals, tri[0] * 3);
              if (normal.dot(a) < 0) indices.push(tri[0], tri[2], tri[1]);
              else indices.push(...tri);
            }
          }
        }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(indices);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
  // Scan lines classify inside/outside. Triangle distances then supply a true
  // signed-distance band, so imported petals have no voxel-shaped stair steps.
  importMeshes(meshes) {
    this.clear();
    const ray = new THREE.Raycaster(),
      origin = new THREE.Vector3(),
      direction = new THREE.Vector3(1, 0, 0);
    const point = new THREE.Vector3(),
      closest = new THREE.Vector3(),
      triangle = new THREE.Triangle();
    const box = new THREE.Box3(),
      bounds = new THREE.Box3(),
      ink = new THREE.Color();
    const n = this.n,
      step = this.step,
      blend = 0.045;
    for (const mesh of meshes) {
      mesh.updateWorldMatrix(true, false);
      bounds.setFromObject(mesh);
      const materials = [].concat(mesh.material),
        sides = materials.map((m) => m.side);
      materials.forEach((m) => (m.side = THREE.DoubleSide));
      const inside = new Uint8Array(this.length),
        distance = new Float32Array(this.length).fill(0.25),
        pigment = new Float32Array(this.length * 3);
      const range = (min, max, axis) => [
        clamp(Math.floor((min - this.origin[axis]) / step), 1, n - 2),
        clamp(Math.ceil((max - this.origin[axis]) / step), 1, n - 2),
      ];
      const yr = range(bounds.min.y, bounds.max.y, 1),
        zr = range(bounds.min.z, bounds.max.z, 2);
      for (let z = zr[0]; z <= zr[1]; z++)
        for (let y = yr[0]; y <= yr[1]; y++) {
          origin.set(
            this.origin[0] - 0.5,
            this.origin[1] + y * step + 0.000013,
            this.origin[2] + z * step + 0.000017,
          );
          ray.set(origin, direction);
          const hits = ray
            .intersectObject(mesh, false)
            .filter(
              (hit, i, list) =>
                i === 0 || hit.distance - list[i - 1].distance > 0.0001,
            );
          for (let h = 0; h + 1 < hits.length; h += 2) {
            const xr = range(hits[h].point.x, hits[h + 1].point.x, 0);
            for (let x = xr[0]; x <= xr[1]; x++) {
              const px = this.origin[0] + x * step;
              if (px >= hits[h].point.x && px <= hits[h + 1].point.x)
                inside[this.index(x, y, z)] = 1;
            }
          }
        }
      materials.forEach((m, i) => (m.side = sides[i]));
      const geometry = mesh.geometry,
        positions = geometry.attributes.position,
        index = geometry.index;
      const count = index ? index.count : positions.count;
      for (let face = 0; face < count; face += 3) {
        triangle.a
          .fromBufferAttribute(positions, index ? index.getX(face) : face)
          .applyMatrix4(mesh.matrixWorld);
        triangle.b
          .fromBufferAttribute(
            positions,
            index ? index.getX(face + 1) : face + 1,
          )
          .applyMatrix4(mesh.matrixWorld);
        triangle.c
          .fromBufferAttribute(
            positions,
            index ? index.getX(face + 2) : face + 2,
          )
          .applyMatrix4(mesh.matrixWorld);
        box
          .makeEmpty()
          .expandByPoint(triangle.a)
          .expandByPoint(triangle.b)
          .expandByPoint(triangle.c)
          .expandByScalar(step * 2.2);
        const xr = range(box.min.x, box.max.x, 0),
          yr = range(box.min.y, box.max.y, 1),
          zr = range(box.min.z, box.max.z, 2);
        const group = geometry.groups.find(
          (g) => face >= g.start && face < g.start + g.count,
        );
        ink.copy(materials[group?.materialIndex || 0].color);
        for (let z = zr[0]; z <= zr[1]; z++)
          for (let y = yr[0]; y <= yr[1]; y++)
            for (let x = xr[0]; x <= xr[1]; x++) {
              const i = this.index(x, y, z);
              point.set(
                this.origin[0] + x * step,
                this.origin[1] + y * step,
                this.origin[2] + z * step,
              );
              triangle.closestPointToPoint(point, closest);
              const d = point.distanceTo(closest);
              if (d < distance[i]) {
                distance[i] = d;
                pigment[i * 3] = ink.r;
                pigment[i * 3 + 1] = ink.g;
                pigment[i * 3 + 2] = ink.b;
              }
            }
      }
      for (let i = 0; i < this.length; i++) {
        const d = distance[i] * (inside[i] ? 1 : -1),
          old = this.field[i];
        const h = clamp(0.5 + (0.5 * (d - old)) / blend, 0, 1);
        this.field[i] = old * (1 - h) + d * h + blend * h * (1 - h);
        if (distance[i] < 0.2)
          for (let c = 0; c < 3; c++)
            this.colors[i * 3 + c] +=
              (pigment[i * 3 + c] - this.colors[i * 3 + c]) * h;
      }
    }
    this.seal();
  }
  serialize() {
    const bytes = new Uint8Array(this.length * 4);
    for (let i = 0; i < this.length; i++) {
      bytes[i * 4] = Math.round(clamp(this.field[i] / 0.25, -1, 1) * 127 + 128);
      for (let c = 0; c < 3; c++)
        bytes[i * 4 + c + 1] = Math.round(
          clamp(this.colors[i * 3 + c], 0, 1) * 255,
        );
    }
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }
  deserialize(encoded) {
    const bytes = atob(encoded);
    if (bytes.length !== this.length * 4) throw new Error("Invalid clay field");
    for (let i = 0; i < this.length; i++) {
      this.field[i] = ((bytes.charCodeAt(i * 4) - 128) / 127) * 0.25;
      for (let c = 0; c < 3; c++)
        this.colors[i * 3 + c] = bytes.charCodeAt(i * 4 + c + 1) / 255;
    }
    this.seal();
  }
}
