// Geometría esculpida por código: la cordillera del valle y las personas detalladas.
// Solo calcula vértices; el dibujo se hace en script.js.
(() => {
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = (from, to, value) => {
    const t = clamp((value - from) / (to - from), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const bell = (value, width) => Math.exp(-(value / width) * (value / width));
  const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const sub = (a, b) => add(a, b, -1);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = a => {
    const length = Math.hypot(...a) || 1;
    return [a[0] / length, a[1] / length, a[2] / length];
  };

  /* ---------- Cordillera ---------- */

  const hash = (x, z) => {
    let n = Math.imul(x, 374761393) ^ Math.imul(z, 668265263);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const noise = (x, z) => {
    const ix = Math.floor(x), iz = Math.floor(z);
    let fx = x - ix, fz = z - iz;
    fx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    fz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
    return mix(mix(hash(ix, iz), hash(ix + 1, iz), fx), mix(hash(ix, iz + 1), hash(ix + 1, iz + 1), fx), fz);
  };
  // Ruido de crestas: aristas afiladas y laderas con vaguadas.
  const ridges = (x, z) => {
    let sum = 0, amplitude = 0.56, weight = 1;
    for (let octave = 0; octave < 5; octave += 1) {
      const crest = 1 - Math.abs(noise(x + octave * 17.3, z - octave * 9.1) * 2 - 1);
      const value = crest * crest * weight;
      sum += value * amplitude;
      weight = clamp(value * 1.7, 0, 1);
      amplitude *= 0.48;
      const turned = x * 1.62 + z * 1.18;
      z = z * 1.62 - x * 1.18;
      x = turned;
    }
    return sum;
  };
  // Cumbres principales: x, z, altura y radio.
  const PEAKS = [
    [-62, -40, 13, 17], [-40, -41, 11, 14], [-24, -45, 17, 16], [-2, -47, 14, 15], [17, -43, 12, 13], [35, -46, 18, 17],
    [58, -42, 12, 15], [80, -47, 15, 17], [-70, -12, 14, 16], [-72, 12, 11, 15], [-50, -72, 13, 24], [8, -76, 15, 26], [62, -78, 14, 25]
  ];
  const WATERFALL_X = -11;

  function mountainHeight(x, z) {
    const north = -(z + 25.5) - noise(x * 0.1, z * 0.1) * 5;
    const west = -(x + 52) - noise(x * 0.1 + 40, z * 0.1) * 5 - smooth(16, 38, z) * 45;
    const inside = Math.max(north, west);
    const ends = smooth(124, 92, Math.abs(x));
    if (inside <= 0) return Math.max(-2, inside * 0.35);
    const wx = x + (noise(x * 0.06 + 9, z * 0.06) - 0.5) * 12;
    const wz = z + (noise(x * 0.06, z * 0.06 + 31) - 0.5) * 12;
    const crest = ridges(wx * 0.05, wz * 0.05);
    let peak = 0;
    PEAKS.forEach(([px, pz, height, radius]) => {
      const t = Math.hypot(wx - px, wz - pz) / radius;
      if (t < 1.35) peak = Math.max(peak, height * Math.pow(1 - t / 1.35, 1.1));
    });
    const wall = smooth(0, 21, inside);
    let height = 2.4 * smooth(0, 8, inside) + wall * (0.8 + 4.2 * crest + peak * (0.72 + 0.68 * crest)) + smooth(24, 50, inside) * 4;
    height *= ends;
    // La ladera abraza la cascada: por el centro baja el agua y a los lados asoma la roca.
    const side = Math.abs(x - WATERFALL_X);
    if (side < 9 && z > -44) {
      const stair = clamp((-24.7 - z) * 1.55, -0.6, 6.4) + Math.max(0, -31 - z) * 0.9;
      const bank = stair + 1.3 * smooth(1.1, 2.6, side) * smooth(-24.6, -27, z) + (noise(x * 0.9, z * 0.9) - 0.5) * 0.9 * smooth(1.4, 3, side);
      const hold = smooth(9, 2.2, side);
      height = side < 1.5 ? Math.min(stair - 0.25, height + 20) : mix(height, Math.max(height * 0.6, bank), hold);
    }
    return height;
  }

  // Malla única de la cordillera. La longitud de cada normal guarda la luz ambiente (huecos más oscuros).
  function mountainRange(sun) {
    const step = 1.35, x0 = -126, z0 = -98;
    const columns = Math.floor(252 / step) + 1, rows = Math.floor(140 / step) + 1;
    const field = new Float32Array(columns * rows);
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < columns; c += 1) field[r * columns + c] = mountainHeight(x0 + c * step, z0 + r * step);
    }
    const at = (c, r) => field[clamp(r, 0, rows - 1) * columns + clamp(c, 0, columns - 1)];
    const sample = (x, z) => {
      const fx = (x - x0) / step, fz = (z - z0) / step;
      const c = Math.floor(fx), r = Math.floor(fz);
      return mix(mix(at(c, r), at(c + 1, r), fx - c), mix(at(c, r + 1), at(c + 1, r + 1), fx - c), fz - r);
    };
    const vertices = [], normals = [], indices = [];
    const ids = new Int32Array(columns * rows).fill(-1);
    const vertex = (c, r) => {
      const key = r * columns + c;
      if (ids[key] >= 0) return ids[key];
      const x = x0 + c * step, z = z0 + r * step, y = field[key];
      const normal = unit([at(c - 1, r) - at(c + 1, r), 2 * step, at(c, r - 1) - at(c, r + 1)]);
      let hollow = 0;
      [1, 3, 6].forEach(reach => {
        const around = (at(c - reach, r) + at(c + reach, r) + at(c, r - reach) + at(c, r + reach)) / 4;
        hollow += clamp((around - y) / (reach * step), -0.5, 1);
      });
      let light = clamp(1.02 - hollow * 0.3, 0.62, 1.14);
      for (let k = 1; k < 9; k += 1) {
        const far = k * k * 0.45;
        if (sample(x + sun[0] * far, z + sun[2] * far) > y + 0.3 + sun[1] * far) { light *= 0.82; break; }
      }
      ids[key] = vertices.length / 3;
      vertices.push(x, y, z);
      normals.push(normal[0] * light, normal[1] * light, normal[2] * light);
      return ids[key];
    };
    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < columns - 1; c += 1) {
        if (Math.max(at(c, r), at(c + 1, r), at(c, r + 1), at(c + 1, r + 1)) < -0.15) continue;
        const a = vertex(c, r), b = vertex(c + 1, r), d = vertex(c, r + 1), e = vertex(c + 1, r + 1);
        // La diagonal sigue la arista para no dentar las crestas
        if (Math.abs(at(c, r) - at(c + 1, r + 1)) < Math.abs(at(c + 1, r) - at(c, r + 1))) indices.push(a, d, e, a, e, b);
        else indices.push(a, d, b, b, d, e);
      }
    }
    return { vertices, normals, indices };
  }

  // Pinos en las faldas, agrupados en bosquetes: [x, y, z, tamaño].
  function mountainPines(limit) {
    const pines = [];
    for (let i = 0; pines.length < limit && i < limit * 40; i += 1) {
      const x = -92 + hash(i, 11) * 190, z = -58 + hash(i, 23) * 88;
      if (Math.abs(x - WATERFALL_X) < 3.4 && z > -34) continue;
      const y = mountainHeight(x, z);
      if (y < 0.15 || y > 9 + hash(i, 5) * 2) continue;
      const slope = Math.hypot(mountainHeight(x + 0.8, z) - y, mountainHeight(x, z + 0.8) - y) / 0.8;
      if (slope > 1.25 || noise(x * 0.13 + 70, z * 0.13) < 0.42 + hash(i, 41) * 0.2) continue;
      pines.push([x, y - 0.12, z, 0.6 + hash(i, 31) * 0.55]);
    }
    return pines;
  }

  /* ---------- Mallas suaves ---------- */

  // Une anillos de puntos en una superficie cerrada con normales suaves.
  function skin(rings) {
    const size = rings[0].length;
    const vertices = rings.flat(2);
    const normals = new Array(vertices.length).fill(0);
    const indices = [];
    const point = i => [vertices[i * 3], vertices[i * 3 + 1], vertices[i * 3 + 2]];
    for (let r = 0; r < rings.length - 1; r += 1) {
      for (let s = 0; s < size; s += 1) {
        const a = r * size + s, b = r * size + (s + 1) % size;
        indices.push(a, a + size, b, b, a + size, b + size);
      }
    }
    let volume = 0;
    for (let i = 0; i < indices.length; i += 3) volume += dot(point(indices[i]), cross(point(indices[i + 1]), point(indices[i + 2])));
    if (volume < 0) {
      for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = point(indices[i]);
      const n = cross(sub(point(indices[i + 1]), a), sub(point(indices[i + 2]), a));
      for (let k = 0; k < 3; k += 1) for (let axis = 0; axis < 3; axis += 1) normals[indices[i + k] * 3 + axis] += n[axis];
    }
    // En los polos todos los vértices comparten posición: también comparten normal.
    [0, rings.length - 1].forEach(r => {
      const sum = [0, 0, 0];
      for (let s = 0; s < size; s += 1) for (let axis = 0; axis < 3; axis += 1) sum[axis] += normals[(r * size + s) * 3 + axis];
      if (Math.hypot(...sub(rings[r][0], rings[r][Math.floor(size / 2)])) > 1e-6) return;
      for (let s = 0; s < size; s += 1) for (let axis = 0; axis < 3; axis += 1) normals[(r * size + s) * 3 + axis] = sum[axis];
    });
    for (let i = 0; i < normals.length; i += 3) {
      const n = unit([normals[i], normals[i + 1], normals[i + 2]]);
      normals[i] = n[0]; normals[i + 1] = n[1]; normals[i + 2] = n[2];
    }
    return { vertices, normals, indices };
  }

  // Esfera deformable: `shape` recibe la dirección y devuelve el punto.
  function blob(rows, size, shape) {
    const rings = [];
    for (let r = 0; r <= rows; r += 1) {
      const theta = r * Math.PI / rows;
      const ring = [];
      for (let s = 0; s < size; s += 1) {
        const phi = s * Math.PI * 2 / size;
        ring.push(shape([Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)]));
      }
      rings.push(ring);
    }
    return skin(rings);
  }
  const ball = (center, radii, detail = 8, axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) =>
    blob(detail, detail + 4, d => axes.reduce((p, axis, i) => add(p, axis, d[i] * radii[i]), center));

  // Tubo con extremos redondeados que sigue una lista de puntos.
  function tube(points, radii, size = 10, flat = 1) {
    const rings = [];
    const place = (center, along, radius) => {
      const across = unit(cross(along, Math.abs(along[2]) > 0.85 ? [0, 1, 0] : [0, 0, 1]));
      const other = cross(along, across);
      rings.push(Array.from({ length: size }, (_, s) => {
        const angle = s * Math.PI * 2 / size;
        return add(add(center, across, Math.cos(angle) * radius), other, Math.sin(angle) * radius * flat);
      }));
    };
    const last = points.length - 1;
    const direction = i => unit(sub(points[Math.min(last, i + 1)], points[Math.max(0, i - 1)]));
    [0, 0.5, 0.86].forEach(k => place(add(points[0], direction(0), -radii[0] * Math.sqrt(1 - k * k) * flat), direction(0), radii[0] * k));
    points.forEach((p, i) => place(p, direction(i), radii[i]));
    [0.86, 0.5, 0].forEach(k => place(add(points[last], direction(last), radii[last] * Math.sqrt(1 - k * k) * flat), direction(last), radii[last] * k));
    return skin(rings);
  }

  // Sólido vertical por secciones [y, ancho, fondo, desplazamiento z], con ondulación opcional.
  function lathe(sections, size = 20, ripple = null) {
    const ring = ([y, rx, rz, dz = 0], scale) => Array.from({ length: size }, (_, s) => {
      const angle = s * Math.PI * 2 / size;
      const k = scale * (ripple ? ripple(angle, y) : 1);
      return [Math.cos(angle) * rx * k, y, Math.sin(angle) * rz * k + dz];
    });
    return skin([ring(sections[0], 0), ...sections.map(section => ring(section, 1)), ring(sections[sections.length - 1], 0)]);
  }

  /* ---------- Personas ---------- */

  const HEAD = { w: 0.152, h: 0.205, d: 0.176, y: 1.725 };
  const shaded = (color, k) => color.map(value => clamp(value * k, 0, 1));

  const faceRelief = (x, y) => {
    const ax = Math.abs(x);
    const bridge = y > -0.045 ? smooth(0.055, -0.04, y) * 0.85 + 0.15 * bell(y + 0.045, 0.012) : smooth(-0.07, -0.045, y);
    return 0.042 * bridge * bell(x, mix(0.014, 0.025, bridge))
      + 0.012 * bell(ax - 0.022, 0.012) * bell(y + 0.05, 0.012)
      - 0.015 * bell(ax - 0.06, 0.032) * bell(y - 0.02, 0.022)
      + 0.008 * bell(y - 0.058, 0.016) * smooth(0.13, 0.06, ax)
      + 0.008 * bell(ax - 0.08, 0.04) * bell(y + 0.04, 0.035)
      + 0.008 * bell(x, 0.036) * bell(y + 0.1, 0.02)
      + 0.014 * bell(x, 0.042) * bell(y + 0.165, 0.03);
  };
  const jawWidth = (look, ny) => 1 - (look.female ? 0.38 : 0.28) * smooth(-0.05, -1, ny);
  const headPoint = (look, [dx, dy, dz]) => {
    const x = dx * HEAD.w * jawWidth(look, dy);
    const y = dy * HEAD.h;
    const z = dz * HEAD.d * (dz < 0 ? 1.06 : 1);
    return [x, y, z + smooth(0.15, 0.6, dz) * faceRelief(x, y)];
  };
  const faceZ = (look, x, y) => {
    const dy = y / HEAD.h;
    const dx = x / (HEAD.w * jawWidth(look, dy));
    const dz = Math.sqrt(Math.max(0, 1 - dx * dx - dy * dy));
    return dz * HEAD.d + smooth(0.15, 0.6, dz) * faceRelief(x, y);
  };

  // Pelo y barba: una copia de la cabeza que solo sobresale donde hay pelo.
  const hairShell = (look, detail, thickness, mask) => blob(detail, detail + 8, d => {
    const p = headPoint(look, d);
    const amount = mask(p, d);
    return add(p, d, mix(-0.03, thickness(p, d), amount));
  });

  function headParts(look, { blink = false, lite = false } = {}) {
    const tone = lite ? color => color : shaded;
    const parts = [];
    const put = (geometry, color) => parts.push({ geometry, color });
    const skinColor = look.skin;
    const shade = tone(skinColor, 0.78);
    const detail = lite ? 18 : 52;
    put(blob(detail, detail + 8, d => headPoint(look, d)), skinColor);
    [-1, 1].forEach(side => {
      put(ball([side * 0.15, 0, -0.012], [0.017, 0.042, 0.027], lite ? 5 : 9), skinColor);
      if (!lite) put(ball([side * 0.163, 0.004, -0.004], [0.007, 0.026, 0.015], 6), shade);
      const ex = side * 0.059, ey = 0.018, ez = faceZ(look, ex, ey);
      if (lite) {
        put(ball([ex, ey, ez], [0.017, 0.017, 0.01], 5), [0.13, 0.1, 0.09]);
        return;
      }
      const arc = (height, lift, reach = 0.03) => [-1, -0.6, 0, 0.6, 1].map(t => {
        const x = ex + t * reach, y = ey + height * (1 - t * t);
        return [x, y, faceZ(look, x, ey) + lift + 0.008 * (1 - t * t)];
      });
      const lash = [0.16, 0.11, 0.09];
      if (blink) {
        put(ball([ex, ey, ez - 0.002], [0.029, 0.019, 0.015], 9), skinColor);
        put(tube(arc(-0.009, 0.005), [0.001, 0.003, 0.0035, 0.003, 0.001], 6), lash);
      } else {
        put(ball([ex, ey, ez - 0.003], [0.027, 0.0165, 0.014], 10), [0.97, 0.96, 0.94]);
        put(ball([ex, ey, ez + 0.0085], [0.0125, 0.0125, 0.0045], 9), look.eyes || [0.36, 0.23, 0.13]);
        put(ball([ex, ey, ez + 0.0122], [0.0062, 0.0062, 0.0022], 7), [0.05, 0.04, 0.04]);
        put(ball([ex + 0.004, ey + 0.005, ez + 0.0142], [0.0026, 0.0026, 0.0012], 5), [1, 1, 1]);
        put(tube(arc(0.0165, 0.001, 0.031), [0.003, 0.0055, 0.0065, 0.0055, 0.003], 7), shade);
        put(tube(arc(0.0125, 0.0055), look.female ? [0.002, 0.0038, 0.0042, 0.0045, 0.0025] : [0.001, 0.0022, 0.0026, 0.0022, 0.001], 6), lash);
      }
      const brow = [0.028, 0.05, 0.075, 0.097].map((x, i) => {
        const y = 0.057 + [0, 0.007, 0.007, -0.003][i];
        return [side * x, y, faceZ(look, side * x, y) + 0.002];
      });
      const thick = look.female ? 0.75 : 1.15;
      put(tube(brow, [0.0055, 0.007, 0.0055, 0.002].map(r => r * thick), 6), tone(look.hair, look.greyBrows ? 0.9 : 0.8));
      put(ball([side * 0.088, -0.04, faceZ(look, side * 0.088, -0.04) - 0.0075], [0.026, 0.02, 0.01], 8), tone([skinColor[0] * 1.03, skinColor[1] * 0.88, skinColor[2] * 0.88], 1));
    });
    if (!lite) {
      const mouth = (y, lift, curve, reach) => [-1, -0.6, -0.25, 0, 0.25, 0.6, 1].map(t => {
        const px = t * reach, py = y + curve * t * t;
        return [px, py, faceZ(look, px, py) + lift];
      });
      const lips = look.lips || [skinColor[0] * 0.86, skinColor[1] * 0.62, skinColor[2] * 0.6];
      put(tube(mouth(-0.094, 0.001, 0.013, 0.041), [0.0015, 0.0045, 0.0062, 0.005, 0.0062, 0.0045, 0.0015], 7), lips);
      put(tube(mouth(-0.108, 0.0005, 0.02, 0.036), [0.0015, 0.0058, 0.0078, 0.0082, 0.0078, 0.0058, 0.0015], 7), tone(lips, 1.08));
      put(tube(mouth(-0.1, 0.0045, 0.0165, 0.041), [0.001, 0.0018, 0.002, 0.002, 0.002, 0.0018, 0.001], 5), tone(lips, 0.42));
    }

    // Pelo
    const line = look.hairline || 0.108;
    const hairDetail = lite ? 16 : 44;
    const wave = p => look.curly ? Math.sin(p[0] * 95) * Math.sin(p[1] * 88 + 1) * Math.sin(p[2] * 92) * 0.013 : Math.sin(p[0] * 120 + p[1] * 30) * 0.0022;
    const long = look.style === "long";
    put(hairShell(look, hairDetail,
      (p, d) => (look.curly ? 0.04 : 0.024) + 0.012 * Math.max(0, d[1]) + wave(p),
      p => {
        const edge = mix(long ? -0.2 : look.female ? -0.09 : -0.075, line + 0.012 * Math.sin(p[0] * 26 + 0.8), smooth(long ? 0 : -0.05, 0.105, p[2]));
        return smooth(edge - 0.01, edge + 0.012, p[1]);
      }), look.hair);
    if (long) {
      put(lathe([[0.06, 0.15, 0.09, -0.08], [-0.06, 0.172, 0.095, -0.085], [-0.18, 0.176, 0.085, -0.09], [-0.28, 0.165, 0.07, -0.09], [-0.345, 0.13, 0.045, -0.085]], lite ? 12 : 26,
        angle => 1 + Math.sin(angle * 9) * 0.025), look.hair);
    } else if (look.style === "bun") {
      put(ball([0, 0.13, -0.185], [0.075, 0.07, 0.065], lite ? 7 : 14), look.hair);
    } else if (look.style === "ponytail") {
      put(tube([[0, 0.09, -0.18], [0.01, 0.07, -0.25], [0.02, -0.04, -0.27], [0.03, -0.18, -0.24], [0.04, -0.27, -0.22]], [0.035, 0.052, 0.056, 0.042, 0.012], lite ? 7 : 14), look.hair);
      put(ball([0, 0.088, -0.2], [0.04, 0.04, 0.018], 7), look.accent || [0.9, 0.3, 0.4]);
    }
    if (look.beard) {
      put(hairShell(look, hairDetail, () => 0.017, (p, d) => {
        const top = -0.052 + 0.5 * Math.max(0, Math.abs(p[0]) - 0.055);
        const mouthGap = 1 - smooth(1.25, 0.85, Math.hypot(p[0] / 0.046, (p[1] + 0.1) / 0.024));
        return smooth(top + 0.012, top - 0.012, p[1]) * smooth(-0.05, -0.01, p[2]) * mouthGap * (d[1] > -0.99 ? 1 : 0.8);
      }), look.beard);
    }
    if (look.moustache) {
      [-1, 1].forEach(side => {
        const path = [0.004, 0.022, 0.044, 0.062].map((x, i) => {
          const y = [-0.074, -0.077, -0.084, -0.079][i];
          return [side * x, y, faceZ(look, side * x, y) + 0.006];
        });
        put(tube(path, [0.0085, 0.0115, 0.009, 0.002], lite ? 5 : 9), look.moustache);
      });
    }
    if (look.glasses && !lite) {
      [-1, 1].forEach(side => {
        const rim = Array.from({ length: 19 }, (_, i) => {
          const a = i * Math.PI / 9;
          return [side * 0.06 + Math.cos(a) * 0.041, 0.016 + Math.sin(a) * 0.034, 0.186 - Math.abs(Math.cos(a) * side + 1) * 0.004];
        });
        put(tube(rim, rim.map(() => 0.0032), 6), look.glasses);
        put(tube([[side * 0.1, 0.022, 0.176], [side * 0.156, 0.02, 0.09], [side * 0.163, 0.022, -0.01]], [0.003, 0.003, 0.003], 5), look.glasses);
      });
      put(tube([[-0.02, 0.022, 0.187], [0, 0.027, 0.19], [0.02, 0.022, 0.187]], [0.003, 0.003, 0.003], 5), look.glasses);
    }
    if (look.earrings) [-1, 1].forEach(side => put(ball([side * 0.163, -0.05, -0.008], [0.009, 0.011, 0.009], 6), look.earrings));

    // Gorros y sombreros
    const round = lite ? 12 : 28;
    if (look.hat === "toque") {
      put(lathe([[0.09, 0.182, 0.202, -0.012], [0.19, 0.18, 0.2, -0.014]], round), look.hatColor);
      put(lathe([[0.175, 0.17, 0.19, -0.014], [0.23, 0.21, 0.225, -0.016], [0.3, 0.235, 0.24, -0.02], [0.36, 0.205, 0.21, -0.02], [0.39, 0.12, 0.12, -0.02]], round,
        angle => 1 + Math.sin(angle * 9) * 0.04), tone(look.hatColor, 0.97));
    } else if (look.hat === "straw") {
      put(lathe([[0.092, 0.34, 0.34, -0.01], [0.105, 0.35, 0.35, -0.01], [0.118, 0.2, 0.21, -0.01]], round, angle => 1 + Math.sin(angle * 3) * 0.03), look.hatColor);
      put(lathe([[0.1, 0.188, 0.205, -0.01], [0.2, 0.172, 0.188, -0.01], [0.245, 0.14, 0.15, -0.01], [0.255, 0.08, 0.09, -0.01]], round), tone(look.hatColor, 1.04));
      put(lathe([[0.112, 0.193, 0.21, -0.01], [0.148, 0.187, 0.204, -0.01]], round), look.hatBand || [0.6, 0.24, 0.2]);
    } else if (look.hat === "cap") {
      put(lathe([[0.085, 0.183, 0.203, -0.012], [0.15, 0.18, 0.2, -0.014], [0.215, 0.14, 0.158, -0.018], [0.245, 0.07, 0.08, -0.02]], round), look.hatColor);
      put(ball([0, 0.097, 0.2], [0.13, 0.012, 0.1], lite ? 6 : 14), tone(look.hatColor, 0.82));
    } else if (look.hat === "peaked") {
      put(lathe([[0.088, 0.183, 0.203, -0.012], [0.135, 0.184, 0.204, -0.012]], round), tone(look.hatColor, 0.6));
      put(lathe([[0.13, 0.186, 0.206, -0.012], [0.195, 0.232, 0.245, -0.004], [0.222, 0.215, 0.23, -0.01], [0.235, 0.1, 0.11, -0.01]], round), look.hatColor);
      put(ball([0, 0.092, 0.195], [0.125, 0.01, 0.075], lite ? 6 : 14), [0.1, 0.1, 0.12]);
      put(ball([0, 0.15, 0.212], [0.026, 0.022, 0.012], 8), [0.95, 0.78, 0.3]);
    } else if (look.hat === "flower") {
      for (let i = 0; i < 6; i += 1) put(ball([0.135 + Math.cos(i * 1.047) * 0.024, 0.115 + Math.sin(i * 1.047) * 0.024, 0.075], [0.017, 0.017, 0.01], 6), look.hatColor);
      put(ball([0.137, 0.115, 0.087], [0.013, 0.013, 0.009], 6), [0.98, 0.82, 0.25]);
    }
    return parts.map(part => ({ ...part, y: HEAD.y }));
  }

  // Secciones del torso: [y, ancho, fondo, z]
  const torsoSections = look => {
    const w = look.width || 1, belly = look.belly || 0;
    return look.female
      ? [[0.88, 0.178 * w, 0.132], [0.98, 0.172 * w, 0.124], [1.1, 0.14 * w, 0.105], [1.2, 0.155 * w, 0.122, 0.01], [1.29, 0.172 * w, 0.128, 0.012], [1.37, 0.172 * w, 0.098], [1.425, 0.122, 0.078], [1.46, 0.07, 0.065]]
      : [[0.88, 0.172 * w, 0.125 + belly * 0.5], [0.98, 0.172 * w, 0.125 + belly, belly * 0.7], [1.1, 0.17 * w, 0.122 + belly, belly * 0.7], [1.22, 0.192 * w, 0.132 + belly * 0.4, belly * 0.3], [1.33, 0.205 * w, 0.122], [1.385, 0.18 * w, 0.1], [1.43, 0.115, 0.08], [1.465, 0.075, 0.07]];
  };
  const torsoAt = (look, y) => {
    const sections = torsoSections(look);
    let i = 0;
    while (i < sections.length - 2 && sections[i + 1][0] < y) i += 1;
    const a = sections[i], b = sections[i + 1];
    const t = clamp((y - a[0]) / (b[0] - a[0]), 0, 1);
    return [mix(a[1], b[1], t), mix(a[2], b[2], t), mix(a[3] || 0, b[3] || 0, t)];
  };
  // Prenda pegada al torso que solo asoma donde dice `mask` (0 a 1).
  const garment = (look, from, to, thickness, mask, rows = 16, size = 40) => {
    const rings = [];
    for (let r = 0; r <= rows + 2; r += 1) {
      const y = mix(from, to, clamp((r - 1) / rows, 0, 1));
      const [rx, rz, dz] = torsoAt(look, Math.max(0.88, y));
      const closed = r === 0 || r === rows + 2 ? 0 : 1;
      rings.push(Array.from({ length: size }, (_, s) => {
        const angle = s * Math.PI * 2 / size;
        const grow = mix(-0.03, thickness, mask(Math.cos(angle) * rx, y, Math.sin(angle)));
        return [Math.cos(angle) * (rx + grow) * closed, y, Math.sin(angle) * (rz + grow) * closed + dz];
      }));
    }
    return skin(rings);
  };

  function bodyParts(look, { lite = false } = {}) {
    const tone = lite ? color => color : shaded;
    const parts = [];
    const put = (geometry, color) => parts.push({ geometry, color });
    const size = lite ? 12 : 28;
    put(lathe(torsoSections(look), size), look.shirt);
    put(tube([[0, 1.42, -0.012], [0, 1.52, 0], [0, 1.6, 0.004]], look.female ? [0.056, 0.05, 0.054] : [0.072, 0.064, 0.068], lite ? 8 : 16), tone(look.skin, 0.94));
    [-1, 1].forEach(side => {
      put(tube([[side * 0.088, 0.9, 0], [side * 0.096, 0.5, 0.012], [side * 0.1, 0.1, -0.005]], [0.088, 0.066, 0.056], lite ? 8 : 14), look.pants);
      put(ball([side * 0.105, 0.045, 0.045], [0.052, 0.048, 0.115], lite ? 6 : 12), lite ? look.pants : [0.17, 0.12, 0.1]);
    });
    if (look.apron) {
      put(garment(look, 0.52, 1.3, 0.014, (x, y, front) => smooth(0.1, 0.24, front) * (y > 1.06 ? smooth(0.125, 0.105, Math.abs(x)) : 1), lite ? 8 : 30, lite ? 20 : 64), look.apron);
      [-1, 1].forEach(side => put(tube([[side * 0.1, 1.29, torsoAt(look, 1.29)[1] * 0.86 + 0.02], [side * 0.105, 1.4, 0.085], [side * 0.09, 1.445, 0.0], [side * 0.08, 1.4, -0.09]], [0.013, 0.013, 0.013, 0.012], 6), look.apron));
      if (!lite) {
        put(garment(look, 1.05, 1.085, 0.02, () => 1, 3, 40), tone(look.apron, 0.86));
        put(ball([0, 0.93, torsoAt(look, 0.93)[1] + torsoAt(look, 0.93)[2] + 0.012], [0.085, 0.055, 0.012], 10), tone(look.apron, 0.92));
      }
    }
    if (lite) return parts;
    const front = (x, y, lift = 0) => {
      const [rx, rz, dz] = torsoAt(look, y);
      return [x, y, Math.sqrt(Math.max(0, 1 - (x / rx) ** 2)) * rz + dz + lift];
    };
    if (look.jacket) {
      // Chaqueta abierta con solapas y camisa debajo
      put(garment(look, 0.84, 1.42, 0.016, (x, y, f) => 1 - smooth(0, 0.3, f) * smooth((y - 1.02) * 0.2 + 0.004, (y - 1.02) * 0.2 - 0.006, Math.abs(x)), 34, 72), look.jacket);
      [-1, 1].forEach(side => put(tube([front(side * 0.012, 1.09, 0.018), front(side * 0.05, 1.22, 0.022), front(side * 0.078, 1.36, 0.024), [side * 0.075, 1.44, 0.035]], [0.006, 0.02, 0.026, 0.014], 8, 0.4), tone(look.jacket, 0.82)));
      [1.0, 0.93].forEach(y => put(ball(front(0.018, y, 0.018), [0.009, 0.009, 0.005], 6), [0.93, 0.78, 0.35]));
    } else {
      [-1, 1].forEach(side => put(tube([[side * 0.008, 1.415, 0.088], [side * 0.052, 1.45, 0.066], [side * 0.075, 1.475, 0.0], [side * 0.04, 1.485, -0.062], [0, 1.487, -0.07]], [0.014, 0.02, 0.018, 0.016, 0.016], 8, 0.55), look.collar || tone(look.shirt, 1.08)));
      const columns = look.buttons === "double" ? [-0.05, 0.05] : look.buttons ? [0] : [];
      columns.forEach(x => [1.35, 1.28, 1.21, 1.14].forEach(y => {
        if (!look.apron || y > 1.3) put(ball(front(x, y, 0.002), [0.009, 0.009, 0.005], 6), look.buttonColor || tone(look.shirt, 0.6));
      }));
    }
    if (look.scarf) {
      put(tube(Array.from({ length: 13 }, (_, i) => {
        const a = i * Math.PI / 6;
        return [Math.sin(a) * 0.082, 1.452 - Math.cos(a) * 0.016, Math.cos(a) * 0.082 - 0.004];
      }), Array(13).fill(0.021), 9), look.scarf);
      put(tube([[0, 1.43, 0.095], [0.022, 1.385, 0.115], [0.034, 1.33, 0.125]], [0.016, 0.022, 0.008], 8, 0.5), look.scarf);
      put(tube([[0, 1.43, 0.095], [-0.024, 1.39, 0.115], [-0.03, 1.35, 0.125]], [0.016, 0.02, 0.008], 8, 0.5), tone(look.scarf, 0.9));
    }
    if (look.bowtie) {
      [-1, 1].forEach(side => put(ball([side * 0.026, 1.428, 0.098], [0.024, 0.016, 0.01], 8), look.bowtie));
      put(ball([0, 1.428, 0.104], [0.008, 0.01, 0.008], 6), tone(look.bowtie, 0.8));
    }
    if (look.tie) put(tube([front(0, 1.42, 0.012), front(0, 1.34, 0.01), front(0, 1.15, 0.01), front(0, 1.09, 0.008)], [0.013, 0.013, 0.022, 0.006], 8, 0.4), look.tie);
    if (look.tape) {
      [-1, 1].forEach(side => put(tube([[side * 0.03, 1.475, -0.07], [side * 0.082, 1.455, 0], front(side * 0.078, 1.36, 0.014), front(side * 0.07, 1.2, 0.012), front(side * 0.066, 1.08, 0.012)], [0.012, 0.013, 0.013, 0.013, 0.013], 8, 0.35), look.tape));
    }
    if (look.badge) put(ball(front(0.095, 1.29, 0.012), [0.03, 0.013, 0.006], 8), look.badge);
    return parts;
  }

  // Brazo articulado hacia `target`; la mano apunta en `aim`.
  function armParts(look, side, target, aim, { lite = false, open = 0 } = {}) {
    const tone = shaded;
    const parts = [];
    const put = (geometry, color) => parts.push({ geometry, color });
    const shoulder = [side * ((look.female ? 0.168 : 0.198) * (look.width || 1) + 0.004), 1.36, 0];
    const upper = 0.275, fore = 0.255;
    let reach = sub(target, shoulder);
    const distance = clamp(Math.hypot(...reach), 0.12, upper + fore - 0.005);
    reach = unit(reach);
    const wrist = add(shoulder, reach, distance);
    const along = (upper * upper - fore * fore + distance * distance) / (2 * distance);
    const pole = [side * 0.75, -0.8, -0.35];
    const bend = unit(add(pole, reach, -dot(pole, reach)));
    const elbow = add(add(shoulder, reach, along), bend, Math.sqrt(Math.max(0, upper * upper - along * along)));
    const size = lite ? 7 : 14;
    const k = look.female ? 0.86 : 1;
    const cloth = look.jacket || look.shirt;
    const middle = add(elbow, sub(wrist, elbow), 0.22);
    put(tube([add(shoulder, [side * -0.03, 0.006, 0]), add(shoulder, sub(elbow, shoulder), 0.3), elbow, middle], [0.062 * k, 0.062 * k, 0.05 * k, 0.05 * k], size), cloth);
    if (look.sleeves === "short") {
      put(tube([elbow, add(elbow, sub(wrist, elbow), 0.35), wrist], [0.043 * k, 0.043 * k, 0.028 * k], size), look.skin);
      if (!lite) put(tube([add(elbow, sub(wrist, elbow), 0.17), add(elbow, sub(wrist, elbow), 0.25)], [0.054 * k, 0.054 * k], size, 1), tone(cloth, 1.06));
    } else {
      put(tube([elbow, add(elbow, sub(wrist, elbow), 0.4), add(elbow, sub(wrist, elbow), 0.92)], [0.05 * k, 0.047 * k, 0.037 * k], size), cloth);
      if (!lite) put(tube([add(elbow, sub(wrist, elbow), 0.86), add(elbow, sub(wrist, elbow), 0.95)], [0.041 * k, 0.041 * k], size), look.jacket ? look.shirt : tone(cloth, 1.08));
    }
    // Mano: palma, cuatro dedos y pulgar
    const f = unit(aim);
    const right = unit(cross(Math.abs(f[1]) > 0.8 ? [0, 0, 1] : [0, 1, 0], f));
    const up = cross(f, right);
    const palm = add(wrist, f, 0.04);
    put(ball(palm, [0.033 * k, 0.017, 0.05], lite ? 5 : 10, [right, up, f]), look.skin);
    if (lite) return parts;
    [-1.5, -0.5, 0.5, 1.5].forEach((finger, i) => {
      const base = add(add(palm, f, 0.034), right, finger * 0.0155 * k);
      const length = [0.05, 0.06, 0.057, 0.045][side > 0 ? i : 3 - i];
      const spread = add(f, right, finger * (0.05 + open * 0.12));
      const tip = add(add(base, spread, length), up, -0.014 * (1 - open));
      put(tube([base, add(add(base, spread, length * 0.55), up, 0.002), tip], [0.0092 * k, 0.0088 * k, 0.0066 * k], 7), look.skin);
    });
    const thumbSide = -side;
    const root = add(add(palm, right, thumbSide * 0.026), f, -0.012);
    put(tube([root, add(add(root, right, thumbSide * 0.02), f, 0.022), add(add(root, right, thumbSide * (0.024 + open * 0.014)), f, 0.048)], [0.012 * k, 0.01 * k, 0.0072 * k], 7), look.skin);
    return parts;
  }

  // Posturas: [mano izquierda, mano derecha] como { target, aim, open }
  const POSES = {
    counter: () => [-1, 1].map(side => ({ side, target: [side * 0.235, 1.05, 0.3], aim: [side * -0.35, -0.12, 1] })),
    wave: t => [
      { side: -1, target: [-0.4 + Math.sin(t * Math.PI * 2) * 0.05, 1.66, 0.13], aim: [Math.sin(t * Math.PI * 2) * 0.35, 1, 0.05], open: 1 },
      { side: 1, target: [0.235, 1.05, 0.3], aim: [-0.35, -0.12, 1] }
    ],
    work: t => [-1, 1].map(side => {
      const a = t * Math.PI * 2 + (side > 0 ? 0 : Math.PI * 0.75);
      return { side, target: [side * (0.14 + Math.sin(a) * 0.03), 1.1 + Math.max(0, Math.sin(a)) * 0.055, 0.32 + Math.cos(a) * 0.055], aim: [side * -0.45, -0.3, 1] };
    }),
    // Saludo completo: sube la mano, la agita y la vuelve a bajar.
    greet: (t, rest) => {
      const up = smooth(0, 0.2, t) * smooth(1, 0.8, t);
      const calm = POSES[rest]();
      const hello = POSES.wave(t * 3)[0];
      const blend = (a, b) => a.map((value, i) => mix(value, b[i], up));
      return [{ side: -1, target: blend(calm[0].target, hello.target), aim: blend(calm[0].aim, hello.aim), open: up }, calm[1]];
    },
    stand: () => [-1, 1].map(side => ({ side, target: [side * 0.27, 0.87, 0.05], aim: [side * -0.05, -1, 0.15] }))
  };
  const poseParts = (look, pose, t = 0, options = {}) => POSES[pose](t, options.rest || "counter").flatMap(({ side, target, aim, open }) => armParts(look, side, target, aim, { ...options, open }));

  const LIGHT = [0.95, 0.76, 0.62], TAN = [0.86, 0.63, 0.47], BROWN = [0.6, 0.4, 0.28], DEEP = [0.44, 0.28, 0.2];
  const WHITE = [0.96, 0.95, 0.92];
  const KEEPERS = {
    bakery: { skin: LIGHT, hair: [0.42, 0.29, 0.2], moustache: [0.36, 0.24, 0.16], width: 1.1, belly: 0.05, shirt: WHITE, buttons: "double", pants: [0.3, 0.32, 0.38], apron: [0.93, 0.86, 0.72], scarf: [0.84, 0.3, 0.24], hat: "toque", hatColor: WHITE, sleeves: "short", eyes: [0.28, 0.45, 0.6] },
    restaurant: { female: true, skin: BROWN, hair: [0.1, 0.07, 0.06], style: "bun", shirt: WHITE, buttons: "double", buttonColor: [0.7, 0.18, 0.15], pants: [0.2, 0.2, 0.24], apron: [0.72, 0.18, 0.16], scarf: [0.72, 0.18, 0.16], hat: "toque", hatColor: WHITE, earrings: [0.95, 0.78, 0.35], lips: [0.62, 0.24, 0.24] },
    clothing: { female: true, skin: LIGHT, hair: [0.5, 0.22, 0.12], style: "long", glasses: [0.22, 0.16, 0.2], shirt: [0.5, 0.33, 0.66], collar: [0.96, 0.92, 0.86], buttons: "single", buttonColor: [0.96, 0.92, 0.86], pants: [0.24, 0.2, 0.32], tape: [0.96, 0.82, 0.3], earrings: [0.93, 0.93, 0.96], eyes: [0.3, 0.46, 0.32], lips: [0.76, 0.3, 0.34] },
    florist: { female: true, skin: TAN, hair: [0.82, 0.62, 0.32], style: "ponytail", accent: [0.92, 0.36, 0.58], shirt: [0.95, 0.62, 0.72], pants: [0.35, 0.45, 0.6], apron: [0.33, 0.55, 0.34], hat: "flower", hatColor: [0.94, 0.4, 0.58], sleeves: "short", eyes: [0.3, 0.5, 0.62] },
    burger: { skin: DEEP, hair: [0.09, 0.07, 0.06], curly: true, shirt: [0.83, 0.2, 0.16], collar: [0.98, 0.8, 0.25], pants: [0.2, 0.2, 0.24], apron: [0.2, 0.19, 0.2], hat: "cap", hatColor: [0.97, 0.77, 0.22], sleeves: "short", badge: [0.97, 0.95, 0.9] },
    hotel: { skin: LIGHT, hair: [0.62, 0.6, 0.58], moustache: [0.6, 0.58, 0.56], greyBrows: true, shirt: WHITE, jacket: [0.13, 0.34, 0.37], bowtie: [0.6, 0.14, 0.16], pants: [0.13, 0.2, 0.24], badge: [0.93, 0.76, 0.34], hairline: 0.12 },
    helipad: { female: true, skin: TAN, hair: [0.16, 0.1, 0.08], style: "bun", shirt: [0.95, 0.96, 0.98], jacket: [0.13, 0.19, 0.36], tie: [0.1, 0.12, 0.2], pants: [0.13, 0.19, 0.36], hat: "peaked", hatColor: [0.93, 0.94, 0.97], badge: [0.93, 0.76, 0.34] },
    mill: { skin: TAN, hair: [0.55, 0.45, 0.36], beard: [0.58, 0.48, 0.39], moustache: [0.58, 0.48, 0.39], width: 1.06, belly: 0.02, shirt: [0.72, 0.26, 0.22], buttons: "single", pants: [0.27, 0.38, 0.55], apron: [0.27, 0.38, 0.55], hat: "straw", hatColor: [0.9, 0.76, 0.45], sleeves: "short" }
  };
  Object.assign(KEEPERS, {
    school: { female: true, skin: LIGHT, hair: [0.4, 0.26, 0.16], style: "bun", glasses: [0.5, 0.16, 0.16], shirt: [0.93, 0.9, 0.82], jacket: [0.28, 0.45, 0.38], pants: [0.3, 0.3, 0.36], scarf: [0.86, 0.5, 0.28] },
    hospital: { skin: BROWN, hair: [0.1, 0.08, 0.07], beard: [0.12, 0.09, 0.08], moustache: [0.12, 0.09, 0.08], shirt: [0.45, 0.72, 0.78], jacket: [0.97, 0.98, 0.98], tie: [0.2, 0.36, 0.55], pants: [0.35, 0.55, 0.62], badge: [0.3, 0.6, 0.85] },
    fire: { female: true, skin: TAN, hair: [0.66, 0.3, 0.14], style: "ponytail", accent: [0.2, 0.2, 0.24], shirt: [0.17, 0.2, 0.28], jacket: [0.74, 0.2, 0.14], pants: [0.17, 0.2, 0.28], hat: "peaked", hatColor: [0.8, 0.18, 0.14], badge: [0.95, 0.8, 0.35] },
    townhall: { female: true, skin: DEEP, hair: [0.09, 0.07, 0.07], curly: true, shirt: WHITE, jacket: [0.36, 0.16, 0.3], pants: [0.3, 0.14, 0.26], earrings: [0.95, 0.8, 0.4], badge: [0.95, 0.8, 0.35], lips: [0.55, 0.2, 0.24] },
    cinema: { skin: LIGHT, hair: [0.8, 0.55, 0.28], shirt: [0.97, 0.95, 0.9], jacket: [0.66, 0.13, 0.18], bowtie: [0.12, 0.12, 0.14], pants: [0.13, 0.13, 0.16], badge: [0.95, 0.8, 0.35], eyes: [0.3, 0.5, 0.4] },
    library: { skin: TAN, hair: [0.78, 0.77, 0.75], greyBrows: true, beard: [0.8, 0.79, 0.77], moustache: [0.8, 0.79, 0.77], glasses: [0.2, 0.17, 0.15], shirt: [0.86, 0.78, 0.6], tie: [0.42, 0.2, 0.16], pants: [0.35, 0.28, 0.22], jacket: [0.45, 0.33, 0.22], hairline: 0.125 }
  });
  // Clientes que aparecen dentro de cada tienda
  const CUSTOMERS = [
    { female: true, skin: TAN, hair: [0.24, 0.15, 0.1], style: "long", shirt: [0.88, 0.48, 0.3], pants: [0.24, 0.34, 0.52] },
    { skin: LIGHT, hair: [0.72, 0.52, 0.28], shirt: [0.32, 0.54, 0.76], pants: [0.45, 0.37, 0.29] },
    { skin: DEEP, hair: [0.08, 0.06, 0.05], curly: true, shirt: [0.93, 0.74, 0.3], pants: [0.28, 0.3, 0.36] },
    { female: true, skin: LIGHT, hair: [0.52, 0.24, 0.13], style: "ponytail", accent: [0.4, 0.7, 0.8], shirt: [0.56, 0.4, 0.68], pants: [0.3, 0.28, 0.36] },
    { skin: LIGHT, hair: [0.84, 0.82, 0.79], beard: [0.84, 0.82, 0.79], shirt: [0.38, 0.58, 0.42], pants: [0.3, 0.3, 0.34], hat: "straw", hatColor: [0.9, 0.8, 0.55] },
    { female: true, skin: BROWN, hair: [0.12, 0.08, 0.07], style: "bun", shirt: [0.86, 0.42, 0.54], pants: [0.88, 0.85, 0.8] },
    { skin: TAN, hair: [0.3, 0.2, 0.13], shirt: [0.92, 0.91, 0.88], pants: [0.32, 0.36, 0.46], hat: "cap", hatColor: [0.7, 0.25, 0.22] }
  ];

  window.GranjaModels = { mountainRange, mountainHeight, mountainPines, headParts, bodyParts, poseParts, KEEPERS, CUSTOMERS };
})();
