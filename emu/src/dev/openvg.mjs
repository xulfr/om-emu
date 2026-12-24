// A software OpenVG 1.1 context: the part of the API the camera's C3D drawing uses (paths, one-colour paints, the path
// matrix, clear), rasterized into an RGBA surface. It knows the published OpenVG 1.1 specification only, nothing of a
// firmware and nothing of the DMP "K3000" GPU that draws it in the camera (src/lab/c3dvg.mjs binds it to the firmware's
// entries). What the specification leaves to the implementation is A-OVG:
//   A-OVG-1  antialiasing: 8 sample lines a pixel row with exact horizontal coverage. The GPU's own is ?, so an edge
//            pixel's alpha is not evidence; which pixels a shape covers fully is
//   A-OVG-2  curves are flattened to at most 1/32 pixel (the spec asks for a visually smooth curve)
//   A-OVG-3  a stroke is the union of its segments' boxes, joins and caps, filled non-zero in one go
//   A-OVG-4  a picture's pixel is sampled at the surface pixel's centre, the nearest one for the quality "nonantialiased" and
//            between the four nearest for the others; its outline is not antialiased
// A parameter, a segment type or a mode outside what is implemented throws Unported with its number (never drawn as
// something else). An error the specification defines (a bad handle, an illegal argument) sets the error code and
// has no other effect, as on the GPU; `errors` counts them, so that a caller can report a drawing that lost a call.
import { Unported } from '../core/mem.mjs';

export const VG = {
  MATRIX_MODE: 0x1100, FILL_RULE: 0x1101, IMAGE_QUALITY: 0x1102, RENDERING_QUALITY: 0x1103, BLEND_MODE: 0x1104, IMAGE_MODE: 0x1105,
  STROKE_LINE_WIDTH: 0x1110, STROKE_CAP_STYLE: 0x1111, STROKE_JOIN_STYLE: 0x1112, STROKE_MITER_LIMIT: 0x1113,
  STROKE_DASH_PATTERN: 0x1114, STROKE_DASH_PHASE: 0x1115, STROKE_DASH_PHASE_RESET: 0x1116, CLEAR_COLOR: 0x1121,
  MASKING: 0x1130, SCISSORING: 0x1131,
  PATH_USER_TO_SURFACE: 0x1400, IMAGE_USER_TO_SURFACE: 0x1401, EVEN_ODD: 0x1900, NON_ZERO: 0x1901,
  CAP_BUTT: 0x1700, CAP_ROUND: 0x1701, CAP_SQUARE: 0x1702, JOIN_MITER: 0x1800, JOIN_ROUND: 0x1801, JOIN_BEVEL: 0x1802,
  BLEND_SRC: 0x2000, BLEND_SRC_OVER: 0x2001, STROKE_PATH: 1, FILL_PATH: 2, PAINT_TYPE: 0x1A00, PAINT_COLOR: 0x1A01, PAINT_TYPE_COLOR: 0x1B00,
  DRAW_IMAGE_NORMAL: 0x1F00, IMAGE_QUALITY_NONANTIALIASED: 1,
  BAD_HANDLE: 0x1000, ILLEGAL_ARGUMENT: 0x1001, PATH_CAPABILITY: 0x1003,
};
const SUB = 8;                                                              // A-OVG-1
const FLAT = 0.03125;                                                        // A-OVG-2
const COORDS = [0, 2, 2, 1, 1, 4, 6, 2, 4, 5, 5, 5, 5];                      // coordinates of segment type t (command >> 1)
const TYPE_BYTES = [1, 2, 4, 4];                                            // S_8, S_16, S_32, F
export const pathCoords = (segs) => { let n = 0; for (const s of segs) n += COORDS[(s & 0x1E) >> 1] ?? 0; return n; };
export const datatypeBytes = (t) => TYPE_BYTES[t];

const identity = () => [1, 0, 0, 0, 1, 0, 0, 0, 1];                          // column major, as vgLoadMatrix takes it
function mult(a, b) {                                                       // a * b
  const r = new Array(9);
  for (let c = 0; c < 3; c++) for (let i = 0; i < 3; i++) r[3 * c + i] = a[i] * b[3 * c] + a[3 + i] * b[3 * c + 1] + a[6 + i] * b[3 * c + 2];
  return r;
}
const clamp01 = (x) => (x > 0 ? (x < 1 ? x : 1) : 0);                        // NaN -> 0

// The centre form of an endpoint arc (OpenVG 1.1 section 8.4): null where the radii or the chord give a line
function arcCentre(x0, y0, rh, rv, rotDeg, x1, y1, large, ccw) {
  rh = Math.abs(rh); rv = Math.abs(rv);
  if (!rh || !rv || (x0 === x1 && y0 === y1)) return null;
  const rot = rotDeg * Math.PI / 180, c = Math.cos(rot), s = Math.sin(rot);
  let ux0 = (x0 * c + y0 * s) / rh, uy0 = (-x0 * s + y0 * c) / rv, ux1 = (x1 * c + y1 * s) / rh, uy1 = (-x1 * s + y1 * c) / rv;
  const dx = ux0 - ux1, dy = uy0 - uy1, d2 = dx * dx + dy * dy;
  let k = 1;
  if (d2 > 4) k = Math.sqrt(d2) / 2;                                         // the radii are scaled up to reach
  rh *= k; rv *= k; ux0 /= k; uy0 /= k; ux1 /= k; uy1 /= k;
  const q = d2 / (k * k), h = Math.sqrt(Math.max(0, 1 / q - 0.25));
  const mx = (ux0 + ux1) / 2, my = (uy0 + uy1) / 2, sx = h * (uy0 - uy1), sy = -h * (ux0 - ux1);
  // of the two unit circles through both points, the counter-clockwise sweep's own (small and large take the other)
  let best = null;
  for (const sg of [1, -1]) {
    const cx = mx + sg * sx, cy = my + sg * sy, a0 = Math.atan2(uy0 - cy, ux0 - cx);
    let sweep = Math.atan2(uy1 - cy, ux1 - cx) - a0;
    if (ccw) while (sweep <= 0) sweep += 2 * Math.PI; else while (sweep >= 0) sweep -= 2 * Math.PI;
    const big = Math.abs(sweep) > Math.PI + 1e-9;
    if (best === null || big === large) best = { cx, cy, a0, sweep, big };
    if (big === large) break;
  }
  const at = (a) => { const ux = (best.cx + Math.cos(a)) * rh, uy = (best.cy + Math.sin(a)) * rv; return [ux * c - uy * s, ux * s + uy * c]; };
  return { at, a0: best.a0, sweep: best.sweep, r: Math.max(rh, rv) };
}

class Path {
  constructor(datatype, scale, bias, caps) { this.datatype = datatype; this.scale = scale; this.bias = bias; this.caps = caps; this.segs = []; this.data = []; }
}

export class OpenVG {
  constructor(width, height) {
    if (!(width > 0 && height > 0 && width <= 4096 && height <= 4096)) throw new RangeError(`openvg: surface ${width} x ${height}`);
    this.width = width; this.height = height;
    this.px = new Float32Array(width * height * 4);                          // premultiplied r, g, b, a; row 0 at the bottom
    this.objects = new Map(); this.nextHandle = 1;
    this.error = 0; this.errors = 0; this.draws = 0; this.clears = 0;
    this.matrix = { [VG.PATH_USER_TO_SURFACE]: identity(), [VG.IMAGE_USER_TO_SURFACE]: identity() };
    this.params = new Map([[VG.MATRIX_MODE, VG.PATH_USER_TO_SURFACE], [VG.FILL_RULE, VG.EVEN_ODD], [VG.BLEND_MODE, VG.BLEND_SRC_OVER],
      [VG.STROKE_LINE_WIDTH, 1], [VG.STROKE_CAP_STYLE, VG.CAP_BUTT], [VG.STROKE_JOIN_STYLE, VG.JOIN_MITER], [VG.STROKE_MITER_LIMIT, 4],
      [VG.MASKING, 0], [VG.SCISSORING, 0], [VG.CLEAR_COLOR, [0, 0, 0, 0]],
      [VG.IMAGE_QUALITY, 2], [VG.IMAGE_MODE, VG.DRAW_IMAGE_NORMAL]]);
    this.paint = { [VG.STROKE_PATH]: 0, [VG.FILL_PATH]: 0 };                 // 0: the default paint, opaque black
  }

  fail(code) { if (!this.error) this.error = code; this.errors++; return 0; }
  getError() { const e = this.error; this.error = 0; return e; }
  obj(h, kind) { const o = this.objects.get(h); return o instanceof kind ? o : this.fail(VG.BAD_HANDLE) || null; }
  add(o) { const h = this.nextHandle++; this.objects.set(h, o); return h; }

  // ---- parameters -------------------------------------------------------------------------------------------------
  set(type, value) {
    const only = (list) => { if (!list.includes(value)) throw new Unported(`openvg: parameter 0x${type.toString(16)} = 0x${(value >>> 0).toString(16)}`); };
    switch (type) {
      case VG.MATRIX_MODE: only([VG.PATH_USER_TO_SURFACE, VG.IMAGE_USER_TO_SURFACE]); break;
      case VG.FILL_RULE: only([VG.EVEN_ODD, VG.NON_ZERO]); break;
      case VG.BLEND_MODE: only([VG.BLEND_SRC, VG.BLEND_SRC_OVER]); break;
      case VG.STROKE_CAP_STYLE: only([VG.CAP_BUTT, VG.CAP_ROUND, VG.CAP_SQUARE]); break;
      case VG.STROKE_JOIN_STYLE: only([VG.JOIN_MITER, VG.JOIN_ROUND, VG.JOIN_BEVEL]); break;
      case VG.MASKING: case VG.SCISSORING: only([0]); break;
      case VG.IMAGE_QUALITY: only([1, 2, 4]); break;
      case VG.IMAGE_MODE: only([VG.DRAW_IMAGE_NORMAL]); break;
      case VG.RENDERING_QUALITY: only([0x1201, 0x1202]); break;              // faster, better: both antialiased
      case VG.STROKE_LINE_WIDTH: case VG.STROKE_MITER_LIMIT: break;
      default: throw new Unported(`openvg: parameter 0x${type.toString(16)}`);
    }
    this.params.set(type, value);
  }
  setv(type, values) {
    if (type === VG.CLEAR_COLOR) { if (values.length !== 4) return void this.fail(VG.ILLEGAL_ARGUMENT); this.params.set(type, [...values]); return; }
    if (type === VG.STROKE_DASH_PATTERN && !values.length) return;
    if (values.length !== 1) throw new Unported(`openvg: parameter 0x${type.toString(16)} with ${values.length} values`);
    this.set(type, values[0]);
  }
  get(type) { return this.params.get(type); }

  // ---- the current matrix -----------------------------------------------------------------------------------------
  get m() { return this.matrix[this.get(VG.MATRIX_MODE)]; }
  loadMatrix(m) {
    m = [...m];
    if (this.get(VG.MATRIX_MODE) === VG.PATH_USER_TO_SURFACE) { m[2] = 0; m[5] = 0; m[8] = 1; }   // affine: the last row is ignored
    this.matrix[this.get(VG.MATRIX_MODE)] = m;
  }
  loadIdentity() { this.loadMatrix(identity()); }
  getMatrix() { return [...this.m]; }
  multMatrix(m) { this.loadMatrix(mult(this.m, m)); }
  translate(x, y) { this.multMatrix([1, 0, 0, 0, 1, 0, x, y, 1]); }
  scale(x, y) { this.multMatrix([x, 0, 0, 0, y, 0, 0, 0, 1]); }
  shear(x, y) { this.multMatrix([1, y, 0, x, 1, 0, 0, 0, 1]); }
  rotate(deg) { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); this.multMatrix([c, s, 0, -s, c, 0, 0, 0, 1]); }

  // ---- paints -----------------------------------------------------------------------------------------------------
  createPaint() { return this.add(new Paint()); }
  destroyPaint(h) { if (this.obj(h, Paint)) this.objects.delete(h); }        // a paint in use stays in force (setPaint keeps the object)
  setPaint(h, modes) {
    if (!modes || modes & ~3) return void this.fail(VG.ILLEGAL_ARGUMENT);
    const p = h ? this.obj(h, Paint) : 0;
    if (p === null) return;
    for (const m of [VG.STROKE_PATH, VG.FILL_PATH]) if (modes & m) this.paint[m] = p;
  }
  setColor(h, rgba) { const p = this.obj(h, Paint); if (p) p.rgba = [24, 16, 8, 0].map((s) => ((rgba >>> s) & 0xFF) / 255); }
  setPaintParameter(h, type, values) {
    const p = this.obj(h, Paint);
    if (!p) return;
    if (type === VG.PAINT_TYPE && values[0] === VG.PAINT_TYPE_COLOR) return;
    if (type === VG.PAINT_COLOR && values.length === 4) { p.rgba = [...values]; return; }
    throw new Unported(`openvg: paint parameter 0x${type.toString(16)} = ${values}`);
  }

  // ---- paths ------------------------------------------------------------------------------------------------------
  createPath(format, datatype, scale, bias, caps) {
    if (format !== 0) return this.fail(0x1005);                              // VG_UNSUPPORTED_PATH_FORMAT_ERROR
    if (!(datatype in TYPE_BYTES) || !scale) return this.fail(VG.ILLEGAL_ARGUMENT);
    return this.add(new Path(datatype, scale, bias, caps));
  }
  clearPath(h, caps) { const p = this.obj(h, Path); if (p) { p.segs = []; p.data = []; p.caps = caps; } }
  destroyPath(h) { if (this.obj(h, Path)) this.objects.delete(h); }
  // coords: the numbers as they lie in memory, before the path's scale and bias
  appendPathData(h, segs, coords) {
    const p = this.obj(h, Path);
    if (!p) return;
    if (!segs.length || [...segs].some((s) => s >>> 5 || (s >> 1) > 12) || coords.length !== pathCoords(segs)) return void this.fail(VG.ILLEGAL_ARGUMENT);
    p.segs.push(...segs); for (const c of coords) p.data.push(c);
  }
  // segments first..first+n-1 get new coordinates (vgModifyPathCoords); count() of them, for the caller that reads them
  segmentRange(p, first, n) { return [pathCoords(p.segs.slice(0, first)), pathCoords(p.segs.slice(first, first + n))]; }
  modifyCount(h, first, n) {
    const p = this.obj(h, Path);
    if (!p) return -1;
    if (first < 0 || n <= 0 || first + n > p.segs.length) { this.fail(VG.ILLEGAL_ARGUMENT); return -1; }
    return this.segmentRange(p, first, n)[1];
  }
  modifyPathCoords(h, first, n, coords) {
    if (this.modifyCount(h, first, n) !== coords.length) return;
    const p = this.objects.get(h), [at] = this.segmentRange(p, first, n);
    for (let i = 0; i < coords.length; i++) p.data[at + i] = coords[i];
  }
  // src's segments through the path matrix, appended to dst as absolute lines and cubics (the spec's normal form;
  // an arc becomes cubics of at most a quarter turn). An integer destination would round: refused
  transformPath(dst, src) {
    const d = this.obj(dst, Path), s = this.obj(src, Path);
    if (!d || !s) return;
    if (d.datatype !== 3) throw new Unported('openvg: vgTransformPath to a path of an integer datatype');
    const M = this.matrix[VG.PATH_USER_TO_SURFACE], put = (cmd, pts) => {
      d.segs.push(cmd);
      for (let i = 0; i < pts.length; i += 2) d.data.push((M[0] * pts[i] + M[3] * pts[i + 1] + M[6] - d.bias) / d.scale, (M[1] * pts[i] + M[4] * pts[i + 1] + M[7] - d.bias) / d.scale);
    };
    this.walk(s, {
      move: (x, y) => put(2, [x, y]), line: (x0, y0, x, y) => put(4, [x, y]), cubic: (x0, y0, ...c) => put(12, c), close: () => d.segs.push(0),
      arc: (x0, y0, arc, x, y) => {
        const n = Math.ceil(Math.abs(arc.sweep) / (Math.PI / 2) - 1e-9), da = arc.sweep / n, k = 4 / 3 * Math.tan(da / 4), o = arc.at.centre;
        for (let i = 0; i < n; i++) {
          const a = arc.a0 + i * da, b = a + da, p0 = arc.at(a), p1 = i === n - 1 ? [x, y] : arc.at(b), q0 = arc.at(a + Math.PI / 2), q1 = arc.at(b + Math.PI / 2);
          put(12, [p0[0] + k * (q0[0] - o[0]), p0[1] + k * (q0[1] - o[1]), p1[0] - k * (q1[0] - o[0]), p1[1] - k * (q1[1] - o[1]), ...p1]);
        }
      },
    });
  }

  // the path's segments in user coordinates, absolute, each as one call: move, line, cubic (a quadratic raised), arc, close
  walk(p, on) {
    let i = 0, x = 0, y = 0, sx = 0, sy = 0, px = 0, py = 0;                  // current point, subpath start, last control point
    const D = p.data, get = () => D[i++] * p.scale + p.bias;
    for (const s of p.segs) {
      const t = (s & 0x1E) >> 1, rel = s & 1, bx = rel ? x : 0, by = rel ? y : 0;
      if (t === 0) { on.close(); x = px = sx; y = py = sy; continue; }
      if (t === 1) { x = px = sx = get() + bx; y = py = sy = get() + by; on.move(x, y); continue; }
      const x0 = x, y0 = y;
      if (t <= 4) {
        if (t !== 4) x = get() + bx;
        if (t !== 3) y = get() + by;
        px = x; py = y; on.line(x0, y0, x, y);
      } else if (t === 5 || t === 7) {                                       // quadratic, smooth quadratic
        const qx = t === 5 ? get() + bx : 2 * x - px, qy = t === 5 ? get() + by : 2 * y - py;
        x = get() + bx; y = get() + by; px = qx; py = qy;
        on.cubic(x0, y0, x0 + 2 / 3 * (qx - x0), y0 + 2 / 3 * (qy - y0), x + 2 / 3 * (qx - x), y + 2 / 3 * (qy - y), x, y);
      } else if (t === 6 || t === 8) {                                       // cubic, smooth cubic
        const ax = t === 6 ? get() + bx : 2 * x - px, ay = t === 6 ? get() + by : 2 * y - py;
        px = get() + bx; py = get() + by; x = get() + bx; y = get() + by;
        on.cubic(x0, y0, ax, ay, px, py, x, y);
      } else {                                                               // 9 SCCW, 10 SCW, 11 LCCW, 12 LCW
        const rh = get(), rv = get(), rot = get();
        x = get() + bx; y = get() + by; px = x; py = y;
        const arc = arcCentre(x0, y0, rh, rv, rot, x, y, t >= 11, t === 9 || t === 11);
        if (!arc) { on.line(x0, y0, x, y); continue; }
        const a = arc.at(0), b = arc.at(Math.PI);
        arc.at.centre = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        on.arc(x0, y0, arc, x, y);
      }
    }
  }
  // -> [{pts: [x, y, ...], soft: Set of point indices inside a curve, closed}] in user coordinates; k: surface pixels a user unit
  flatten(p, k) {
    const out = [];
    let cur = null;
    const begin = (x, y) => { cur = { pts: [x, y], soft: new Set(), closed: false }; out.push(cur); };
    const to = (x, y, soft) => { if (soft) cur.soft.add(cur.pts.length / 2); cur.pts.push(x, y); };
    const need = (x, y) => { if (!cur) begin(x, y); };
    this.walk(p, {
      move: begin,
      line: (x0, y0, x, y) => { need(x0, y0); to(x, y); },
      close: () => { if (cur) { cur.closed = true; cur = null; } },
      cubic: (x0, y0, x1, y1, x2, y2, x, y) => {
        need(x0, y0);
        const d = Math.max(Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + x, y1 - 2 * y2 + y)) * k;
        const n = Math.min(256, Math.max(1, Math.ceil(Math.sqrt(0.75 * d / FLAT))));
        for (let i = 1; i < n; i++) {
          const t = i / n, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t;
          to(a * x0 + b * x1 + c * x2 + e * x, a * y0 + b * y1 + c * y2 + e * y, true);
        }
        to(x, y);
      },
      arc: (x0, y0, arc, x, y) => {
        need(x0, y0);
        const step = 2 * Math.acos(Math.max(0, 1 - FLAT / Math.max(arc.r * k, FLAT)));
        const n = Math.min(512, Math.max(1, Math.ceil(Math.abs(arc.sweep) / step)));
        for (let i = 1; i < n; i++) to(...arc.at(arc.a0 + arc.sweep * i / n), true);
        to(x, y);
      },
    });
    return out;
  }
  // the point and unit tangent `distance` along segments first..first+n-1 (vgPointAlongPath): [x, y, tx, ty] or null
  pointAlongPath(h, first, n, distance) {
    const p = this.obj(h, Path);
    if (!p) return null;
    if (first < 0 || n <= 0 || first + n > p.segs.length) { this.fail(VG.ILLEGAL_ARGUMENT); return null; }
    if (first !== 0) throw new Unported('openvg: vgPointAlongPath from a later segment');
    const q = new Path(p.datatype, p.scale, p.bias, p.caps);
    q.segs = p.segs.slice(0, n); q.data = p.data;
    let left = Math.max(0, distance), last = [0, 0, 1, 0];
    for (const s of this.flatten(q, 64)) {                                   // finer than a draw's: a position is read back
      const c = s.closed ? [...s.pts, s.pts[0], s.pts[1]] : s.pts;
      if (c.length === 2) last = [c[0], c[1], 1, 0];
      for (let i = 2; i < c.length; i += 2) {
        const dx = c[i] - c[i - 2], dy = c[i + 1] - c[i - 1], len = Math.hypot(dx, dy);
        if (!len) continue;
        if (left <= len) return [c[i - 2] + dx * left / len, c[i - 1] + dy * left / len, dx / len, dy / len];
        left -= len; last = [c[i], c[i + 1], dx / len, dy / len];
      }
    }
    return last;
  }

  drawPath(h, modes) {
    const p = this.obj(h, Path);
    if (!p) return;
    if (!modes || modes & ~3) return void this.fail(VG.ILLEGAL_ARGUMENT);
    this.draws++;
    const M = this.matrix[VG.PATH_USER_TO_SURFACE], k = Math.sqrt(Math.max(M[0] * M[0] + M[1] * M[1], M[3] * M[3] + M[4] * M[4]));
    const subs = this.flatten(p, k), rgba = (m) => (this.paint[m] ? this.paint[m].rgba : [0, 0, 0, 1]);
    const map = (pts) => { const o = new Float64Array(pts.length); for (let i = 0; i < pts.length; i += 2) { o[i] = M[0] * pts[i] + M[3] * pts[i + 1] + M[6]; o[i + 1] = M[1] * pts[i] + M[4] * pts[i + 1] + M[7]; } return o; };
    if (modes & VG.FILL_PATH) this.fillPolygons(subs.map((s) => map(s.pts)), this.get(VG.FILL_RULE) === VG.NON_ZERO, rgba(VG.FILL_PATH));
    const w = this.get(VG.STROKE_LINE_WIDTH);
    if (modes & VG.STROKE_PATH && w > 0) this.fillPolygons(this.strokeOutline(subs, w, w * k).map(map), true, rgba(VG.STROKE_PATH));
  }
  strokeOutline(subs, width, pixels) {
    const out = [], r = width / 2, cap = this.get(VG.STROKE_CAP_STYLE), join = this.get(VG.STROKE_JOIN_STYLE), limit = Math.max(1, this.get(VG.STROKE_MITER_LIMIT));
    const poly = (pts) => {                                                  // every piece turns the same way, so that they add up (A-OVG-3)
      let a = 0;
      for (let i = 0, n = pts.length; i < n; i += 2) a += pts[i] * pts[(i + 3) % n] - pts[(i + 2) % n] * pts[i + 1];
      if (a < 0) { const q = []; for (let i = pts.length - 2; i >= 0; i -= 2) q.push(pts[i], pts[i + 1]); pts = q; }
      if (a) out.push(pts);
    };
    const nRound = Math.max(8, Math.ceil(Math.PI / Math.acos(Math.max(0, 1 - FLAT / Math.max(pixels / 2, FLAT)))));
    const round = (x, y) => { const c = []; for (let i = 0; i < nRound; i++) c.push(x + r * Math.cos(2 * Math.PI * i / nRound), y + r * Math.sin(2 * Math.PI * i / nRound)); poly(c); };
    for (const s of subs) {
      const P = [];                                                          // [x, y, soft], without repeated points
      for (let i = 0; i < s.pts.length; i += 2) {
        const l = P.at(-1);
        if (!l || l[0] !== s.pts[i] || l[1] !== s.pts[i + 1]) P.push([s.pts[i], s.pts[i + 1], s.soft.has(i / 2)]); else l[2] &&= s.soft.has(i / 2);
      }
      if (s.closed && P.length > 1 && P[0][0] === P.at(-1)[0] && P[0][1] === P.at(-1)[1]) P.pop();
      if (P.length === 1) {                                                  // a point: its caps alone, along +x (spec 8.7.4)
        const [x, y] = P[0];
        if (cap === VG.CAP_ROUND) round(x, y);
        else if (cap === VG.CAP_SQUARE) poly([x - r, y - r, x + r, y - r, x + r, y + r, x - r, y + r]);
        continue;
      }
      const n = P.length, segN = s.closed ? n : n - 1, dir = [];
      for (let i = 0; i < segN; i++) {
        const a = P[i], b = P[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l;
        dir.push([ux, uy]);
        let ax = a[0], ay = a[1], bx = b[0], by = b[1];
        if (cap === VG.CAP_SQUARE && !s.closed) { if (i === 0) { ax -= ux * r; ay -= uy * r; } if (i === segN - 1) { bx += ux * r; by += uy * r; } }
        poly([ax - uy * r, ay + ux * r, ax + uy * r, ay - ux * r, bx + uy * r, by - ux * r, bx - uy * r, by + ux * r]);
      }
      for (let i = s.closed ? 0 : 1; i < (s.closed ? n : n - 1); i++) {
        const [x, y, soft] = P[i], d0 = dir[(i + segN - 1) % segN], d1 = dir[i], cross = d0[0] * d1[1] - d0[1] * d1[0], dot = d0[0] * d1[0] + d0[1] * d1[1];
        if (join === VG.JOIN_ROUND && !soft) { round(x, y); continue; }
        const g = cross > 0 ? r : -r, ax = x + d0[1] * g, ay = y - d0[0] * g, bx = x + d1[1] * g, by = y - d1[0] * g;   // the outer corners
        const cosHalf2 = (1 + dot) / 2;                                      // the miter's length / width is 1 / cos of half the turn
        if (join === VG.JOIN_MITER && !soft && cosHalf2 > 0 && 1 / cosHalf2 <= limit * limit) {
          const mx = (ax + bx) / 2 - x, my = (ay + by) / 2 - y;
          poly([x, y, ax, ay, x + mx / cosHalf2, y + my / cosHalf2, bx, by]);
        } else if (cross) poly([x, y, ax, ay, bx, by]);
      }
      if (!s.closed && cap === VG.CAP_ROUND) { round(P[0][0], P[0][1]); round(P[n - 1][0], P[n - 1][1]); }
    }
    return out;
  }

  // ---- pictures ---------------------------------------------------------------------------------------------------
  // rgba: width x height non-premultiplied 8-bit r, g, b, a, the bottom row first
  createImage(width, height, rgba) {
    if (!(width > 0 && height > 0) || rgba.length !== width * height * 4) throw new RangeError(`openvg: a picture of ${width} x ${height} from ${rgba.length} bytes`);
    return this.add(new Image(width, height, rgba));
  }
  destroyImage(h) { if (this.obj(h, Image)) this.objects.delete(h); }
  // the part of the picture at (sx, sy) with its lower left corner at the user space's origin
  drawSubImage(h, sx, sy, w, ht) {
    const im = this.obj(h, Image);
    if (!im) return;
    if (w <= 0 || ht <= 0 || sx < 0 || sy < 0 || sx + w > im.width || sy + ht > im.height) return void this.fail(VG.ILLEGAL_ARGUMENT);
    this.draws++;
    const M = this.matrix[VG.IMAGE_USER_TO_SURFACE], W = this.width, H = this.height, px = this.px;
    if (M[2] || M[5] || M[8] !== 1) throw new Unported('openvg: a picture under a projective matrix');
    const det = M[0] * M[4] - M[3] * M[1];
    if (!det) return;
    const xs = [0, w, 0, w].map((x, k) => M[0] * x + M[3] * (k >> 1) * ht + M[6]), ys = [0, w, 0, w].map((x, k) => M[1] * x + M[4] * (k >> 1) * ht + M[7]);
    if (![...xs, ...ys].every(Number.isFinite)) throw new Unported('openvg: a picture whose corner is not a finite number');
    const i0 = Math.max(0, Math.floor(Math.min(...xs))), i1 = Math.min(W, Math.ceil(Math.max(...xs)));
    const j0 = Math.max(0, Math.floor(Math.min(...ys))), j1 = Math.min(H, Math.ceil(Math.max(...ys)));
    const nearest = this.get(VG.IMAGE_QUALITY) === VG.IMAGE_QUALITY_NONANTIALIASED, src = this.get(VG.BLEND_MODE) === VG.BLEND_SRC, s = [0, 0, 0, 0];
    const add = (x, y, k) => {                                               // a pixel's share, premultiplied; outside the part, its edge pixel
      const o = ((sy + Math.min(ht - 1, Math.max(0, y))) * im.width + sx + Math.min(w - 1, Math.max(0, x))) * 4, a = im.rgba[o + 3] / 255 * k;
      s[0] += im.rgba[o] / 255 * a; s[1] += im.rgba[o + 1] / 255 * a; s[2] += im.rgba[o + 2] / 255 * a; s[3] += a;
    };
    for (let j = j0; j < j1; j++) {
      for (let i = i0; i < i1; i++) {
        const X = i + 0.5 - M[6], Y = j + 0.5 - M[7], u = (M[4] * X - M[3] * Y) / det, v = (M[0] * Y - M[1] * X) / det;
        if (!(u >= 0 && u < w && v >= 0 && v < ht)) continue;
        s.fill(0);
        if (nearest) add(Math.floor(u), Math.floor(v), 1);
        else {
          const x = Math.floor(u - 0.5), y = Math.floor(v - 0.5), fx = u - 0.5 - x, fy = v - 0.5 - y;
          for (const [dx, dy, k] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) if (k) add(x + dx, y + dy, k);
        }
        const o = (j * W + i) * 4, keep = src ? 0 : 1 - s[3];
        for (let k = 0; k < 4; k++) px[o + k] = s[k] + px[o + k] * keep;
      }
    }
  }

  // ---- pixels -----------------------------------------------------------------------------------------------------
  clear(x, y, w, h) {
    if (w <= 0 || h <= 0) return void this.fail(VG.ILLEGAL_ARGUMENT);
    this.clears++;
    const [r, g, b, a] = this.get(VG.CLEAR_COLOR).map(clamp01), x1 = Math.min(this.width, x + w), y1 = Math.min(this.height, y + h);
    for (let j = Math.max(0, y); j < y1; j++) for (let i = Math.max(0, x), o = (j * this.width + i) * 4; i < x1; i++) { this.px[o++] = r * a; this.px[o++] = g * a; this.px[o++] = b * a; this.px[o++] = a; }
  }
  fillPolygons(polys, nonZero, color) {
    const W = this.width, H = this.height, edges = [];
    for (const p of polys) {
      for (let i = 0, n = p.length; i < n; i += 2) {
        let x0 = p[i], y0 = p[i + 1] * SUB, x1 = p[(i + 2) % n], y1 = p[(i + 3) % n] * SUB, w = 1;
        if (!Number.isFinite(x0 + y0 + x1 + y1)) throw new Unported('openvg: a path point that is not a finite number');
        if (y0 > y1) { [x0, y0, x1, y1] = [x1, y1, x0, y0]; w = -1; }
        const top = Math.max(0, Math.ceil(y0 - 0.5)), end = Math.min(H * SUB, Math.ceil(y1 - 0.5));   // sample lines at j + 1/2
        if (top < end) { const dx = (x1 - x0) / (y1 - y0); edges.push({ top, end, x: x0 + (top + 0.5 - y0) * dx, dx, w }); }
      }
    }
    if (!edges.length) return;
    edges.sort((a, b) => a.top - b.top);
    const [r, g, b, a] = color.map(clamp01), src = this.get(VG.BLEND_MODE) === VG.BLEND_SRC, px = this.px;
    // a row's coverage: full[] differences for whole pixels, part[] for the ends of a span
    const full = new Float64Array(W + 2), part = new Float64Array(W + 2);
    let next = 0, act = [], lo = W, hi = -1;
    const span = (xa, xb) => {
      xa = Math.max(0, xa); xb = Math.min(W, xb);
      if (xa >= xb) return;
      const i = Math.floor(xa), j = Math.floor(xb);
      if (i < lo) lo = i;
      if (j > hi) hi = j;
      if (i === j) { part[i] += xb - xa; return; }
      part[i] += i + 1 - xa; part[j] += xb - j; full[i + 1] += 1; full[j] -= 1;
    };
    for (let line = edges[0].top; line < H * SUB; line++) {
      while (next < edges.length && edges[next].top <= line) act.push(edges[next++]);
      act = act.filter((e) => e.end > line);
      if (act.length) {
        act.sort((p, q) => p.x - q.x);
        let wind = 0;
        for (let i = 0; i < act.length - 1; i++) { wind += act[i].w; if (nonZero ? wind : i % 2 === 0) span(act[i].x, act[i + 1].x); }
        for (const e of act) e.x += e.dx;
      }
      if (line % SUB === SUB - 1 || (!act.length && next >= edges.length)) {
        if (hi >= lo) {
          let run = 0, o = (Math.floor(line / SUB) * W + lo) * 4;
          for (let i = lo; i <= Math.min(hi, W - 1); i++, o += 4) {
            run += full[i];
            const c = Math.min(1, (run + part[i]) / SUB);
            if (c <= 0) continue;
            const s = a * c, keep = src ? 1 - c : 1 - s;
            px[o] = r * s + px[o] * keep; px[o + 1] = g * s + px[o + 1] * keep; px[o + 2] = b * s + px[o + 2] * keep; px[o + 3] = s + px[o + 3] * keep;
          }
          full.fill(0, lo, hi + 2); part.fill(0, lo, hi + 2); lo = W; hi = -1;
        }
        if (!act.length && next >= edges.length) break;
      }
    }
  }
  // the surface as non-premultiplied 8-bit r, g, b, a, the top row first (EGL's default VG alpha format)
  rgba8() {
    const W = this.width, H = this.height, out = new Uint8Array(W * H * 4), px = this.px;
    for (let j = 0; j < H; j++) {
      for (let i = 0, s = (H - 1 - j) * W * 4, d = j * W * 4; i < W; i++, s += 4, d += 4) {
        const a = px[s + 3];
        if (a <= 0) continue;
        for (let k = 0; k < 3; k++) out[d + k] = Math.round(clamp01(px[s + k] / a) * 255);
        out[d + 3] = Math.round(clamp01(a) * 255);
      }
    }
    return out;
  }
}
class Paint { constructor() { this.rgba = [0, 0, 0, 1]; } }
class Image { constructor(width, height, rgba) { this.width = width; this.height = height; this.rgba = rgba; } }
