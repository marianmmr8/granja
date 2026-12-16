(() => {
  // Zero-allocation reusable buffers for 60fps WebGL rendering
  const sharedModel = new Float32Array(16);
  const sharedProj = new Float32Array(16);
  const sharedView = new Float32Array(16);
  const sharedVP = new Float32Array(16);

  function writeModelMatrix(x, y, z, sx, sy, sz, angle) {
    const out = sharedModel;
    if (!angle) {
      out[0] = sx; out[1] = 0;  out[2] = 0;  out[3] = 0;
      out[4] = 0;  out[5] = sy; out[6] = 0;  out[7] = 0;
      out[8] = 0;  out[9] = 0;  out[10] = sz; out[11] = 0;
      out[12] = x; out[13] = y; out[14] = z; out[15] = 1;
      return out;
    }
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    out[0] = c * sx;  out[1] = 0;  out[2] = -s * sx; out[3] = 0;
    out[4] = 0;       out[5] = sy; out[6] = 0;       out[7] = 0;
    out[8] = s * sz;  out[9] = 0;  out[10] = c * sz; out[11] = 0;
    out[12] = x;      out[13] = y; out[14] = z;      out[15] = 1;
    return out;
  }

  function computeViewProjection(fov, aspect, near, far, eye, center) {
    const f = 1 / Math.tan(fov / 2);
    const nf = 1 / (near - far);
    const p = sharedProj;
    p.fill(0);
    p[0] = f / aspect;
    p[5] = f;
    p[10] = (far + near) * nf;
    p[11] = -1;
    p[14] = 2 * far * near * nf;

    let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
    let zLen = Math.hypot(zx, zy, zz) || 1;
    zx /= zLen; zy /= zLen; zz /= zLen;

    let xx = zz, xy = 0, xz = -zx;
    let xLen = Math.hypot(xx, xy, xz) || 1;
    xx /= xLen; xz /= xLen;

    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    const v = sharedView;
    v[0] = xx; v[1] = yx; v[2] = zx; v[3] = 0;
    v[4] = xy; v[5] = yy; v[6] = zy; v[7] = 0;
    v[8] = xz; v[9] = yz; v[10] = zz; v[11] = 0;
    v[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
    v[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
    v[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
    v[15] = 1;

    const out = sharedVP;
    for (let col = 0; col < 4; col += 1) {
      for (let row = 0; row < 4; row += 1) {
        out[col * 4 + row] =
          p[row] * v[col * 4] +
          p[4 + row] * v[col * 4 + 1] +
          p[8 + row] * v[col * 4 + 2] +
          p[12 + row] * v[col * 4 + 3];
      }
    }
    return out;
  }

  window.GranjaMath3D = {
    writeModelMatrix,
    computeViewProjection
  };
})();
