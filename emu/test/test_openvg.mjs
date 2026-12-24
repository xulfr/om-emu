// The software OpenVG context (src/dev/openvg.mjs) without firmware, against shapes whose pixels or area follow from the
// OpenVG 1.1 specification or plain geometry:
//   clear and its colour, y up, a rectangle on whole pixels and its half-covered edge, source-over and source blending,
//   the two fill rules on nested squares, relative and H / V segments, a path's scale and bias, the matrix calls' order,
//   curves (a circle of arcs, of a cubic; a quadratic's area; small / large and both turns of an arc), strokes (width,
//   the three caps, the three joins with the miter limit, a closed path, a point), vgModifyPathCoords, vgTransformPath,
//   vgPointAlongPath, pictures (their place, a part, scale, turn, blend and quality), a destroyed paint that is still set, bad handles as errors without effect, and the refusals
//   node emu/test/test_openvg.mjs
import { OpenVG, VG, pathCoords } from '../src/dev/openvg.mjs';
import { Unported } from '../src/core/mem.mjs';

export function openvgUnits() {
  const bad = [];
  let checks = 0;
  const ok = (cond, what) => { checks++; if (!cond) bad.push(what); };
  const near = (a, b, tol, what) => ok(Math.abs(a - b) <= tol, `${what}: ${a}, want ${b} +- ${tol}`);
  const F = 3, fresh = (w = 64, h = 64) => { const v = new OpenVG(w, h); v.set(VG.FILL_RULE, VG.NON_ZERO); return v; };
  const at = (v, x, y) => { const o = (y * v.width + x) * 4; return [...v.px.subarray(o, o + 4)].map((c) => Math.round(c * 255)); };
  const area = (v) => { let s = 0; for (let i = 3; i < v.px.length; i += 4) s += v.px[i]; return s; };
  const draw = (v, segs, coords, modes = VG.FILL_PATH, rgba = 0xFFFFFFFF, scale = 1, bias = 0) => {
    const p = v.createPath(0, F, scale, bias, 0xFFF), c = v.createPaint();
    v.setColor(c, rgba); v.setPaint(c, modes); v.appendPathData(p, segs, coords); v.drawPath(p, modes);
    v.destroyPaint(c); return p;
  };
  const refused = (fn, what) => { let e = null; try { fn(); } catch (x) { e = x; } ok(e instanceof Unported, `${what}: ${e ?? 'not refused'}`); };
  const RECT = [2, 4, 4, 4, 0], same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  let v = fresh();
  v.setv(VG.CLEAR_COLOR, [1, 0, 0, 0.5]); v.clear(60, 2, 10, 1);
  ok(same(at(v, 60, 2), [128, 0, 0, 128]) && same(at(v, 59, 2), [0, 0, 0, 0]) && area(v) === 2, `clear: ${at(v, 60, 2)} area ${area(v)}`);
  let o = (61 * 64 + 60) * 4;                                                // row 2 from the bottom is row 61 from the top
  ok(same([...v.rgba8().subarray(o, o + 4)], [255, 0, 0, 128]), `rgba8: top row first, colour not premultiplied: ${[...v.rgba8().subarray(o, o + 4)]}`);

  v = fresh(); draw(v, RECT, [10, 20, 30, 20, 30, 25.5, 10, 25.5], VG.FILL_PATH, 0x3366CCFF);
  ok(same(at(v, 10, 20), [0x33, 0x66, 0xCC, 255]) && same(at(v, 29, 24), [0x33, 0x66, 0xCC, 255]) && !at(v, 30, 20)[3] && !at(v, 9, 20)[3] && !at(v, 10, 19)[3], 'rectangle: its whole pixels');
  ok(at(v, 15, 25)[3] === 128 && !at(v, 15, 26)[3], `rectangle: the half-covered row ${at(v, 15, 25)}`);
  near(area(v), 110, 1e-3, 'rectangle area');
  v = fresh(); draw(v, RECT, [10.25, 5, 12.75, 5, 12.75, 9, 10.25, 9]);
  ok(same([10, 11, 12, 13].map((x) => at(v, x, 6)[3]), [191, 255, 191, 0]), `horizontal coverage ${[10, 11, 12, 13].map((x) => at(v, x, 6)[3])}`);
  v = fresh(); draw(v, RECT, [-50, -50, 200, -50, 200, 200, -50, 200]); near(area(v), 4096, 1e-2, 'a shape larger than the surface');

  v = fresh(); draw(v, RECT, [0, 0, 8, 0, 8, 8, 0, 8], VG.FILL_PATH, 0xFF0000FF); draw(v, RECT, [0, 0, 4, 0, 4, 8, 0, 8], VG.FILL_PATH, 0x00FF0080);
  ok(same(at(v, 1, 1), [127, 128, 0, 255]) && same(at(v, 6, 1), [255, 0, 0, 255]), `source over: ${at(v, 1, 1)}`);
  v.set(VG.BLEND_MODE, VG.BLEND_SRC); draw(v, RECT, [0, 0, 4, 0, 4, 8, 0, 8], VG.FILL_PATH, 0x00FF0080);
  ok(same(at(v, 1, 1), [0, 128, 0, 128]), `source: ${at(v, 1, 1)}`);

  const NEST = [...RECT, ...RECT], NC = [0, 0, 20, 0, 20, 20, 0, 20, 5, 5, 15, 5, 15, 15, 5, 15];
  v = fresh(); draw(v, NEST, NC); near(area(v), 400, 1e-3, 'non-zero');
  v = fresh(); v.set(VG.FILL_RULE, VG.EVEN_ODD); draw(v, NEST, NC); near(area(v), 300, 1e-3, 'even-odd');
  v = fresh(); draw(v, [2, 7, 9, 7, 0], [4, 4, 10, 6, -10]); near(area(v), 60, 1e-3, 'relative horizontal and vertical');
  ok(pathCoords([2, 7, 9, 7, 0]) === 5 && pathCoords([12, 18, 10, 14, 16]) === 6 + 5 + 4 + 2 + 4, 'coordinates of each segment type');
  v = fresh(); draw(v, RECT, [0, 0, 40, 0, 40, 40, 0, 40], VG.FILL_PATH, 0xFFFFFFFF, 0.25, 3);
  ok(at(v, 3, 3)[3] === 255 && at(v, 12, 12)[3] === 255 && area(v) === 100, `scale and bias: area ${area(v)}`);
  v = fresh(); v.translate(10, 20); v.scale(2, 3); draw(v, RECT, [0, 0, 4, 0, 4, 4, 0, 4]);
  ok(area(v) === 96 && at(v, 10, 20)[3] === 255 && at(v, 17, 31)[3] === 255 && !at(v, 18, 31)[3], 'translate, then scale');
  v = fresh(); v.translate(30, 30); v.rotate(90); draw(v, RECT, [0, 0, 10, 0, 10, 4, 0, 4]);
  near(area(v), 40, 1e-2, 'rotate'); ok(at(v, 27, 35)[3] === 255 && !at(v, 31, 31)[3], 'rotate turns counter-clockwise');
  ok(v.getMatrix().slice(6).join() === '30,30,1', `the matrix is column major: ${v.getMatrix()}`);

  const C = 32, R = 20, K = R * 4 * (Math.SQRT2 - 1) / 3, disc = Math.PI * R * R;
  for (const [name, seg] of [['counter-clockwise', 18], ['clockwise', 20]]) {
    v = fresh(); draw(v, [2, seg, seg, 0], [C + R, C, R, R, 0, C - R, C, R, R, 0, C + R, C]); near(area(v), disc, disc * 0.006, `circle of two ${name} arcs`);
  }
  v = fresh(); draw(v, [2, 12, 12, 12, 12, 0], [C + R, C, C + R, C + K, C + K, C + R, C, C + R, C - K, C + R, C - R, C + K, C - R, C, C - R, C - K, C - K, C - R, C, C - R, C + K, C - R, C + R, C - K, C + R, C]);
  near(area(v), disc, disc * 0.006, 'circle of cubics');
  v = fresh(); draw(v, [2, 10, 0], [0, 0, 15, 30, 30, 0]); near(area(v), 2 / 3 * 30 * 15, 2, 'quadratic: 2/3 of base x height');
  // a quarter chord: the small arc's segment and the large one's make the disc; the turn picks the side
  const seg = R * R * (Math.PI / 4 - 0.5), arc = (s) => { v = fresh(); draw(v, [2, s, 0], [C + R, C, R, R, 0, C, C + R]); return area(v); };
  near(arc(18), seg, 2, 'small counter-clockwise arc'); ok(at(v, C + 13, C + 13)[3] === 255, 'it bulges away from the centre');
  near(arc(20), seg, 2, 'small clockwise arc'); ok(at(v, C + 7, C + 7)[3] === 255 && !at(v, C + 13, C + 13)[3], 'it bulges the other way');
  near(arc(24), disc - seg, 4, 'large clockwise arc'); ok(at(v, C - 5, C - 5)[3] === 255, 'about the same centre');
  v = fresh(); draw(v, [2, 18, 18, 0], [C + 1, C, 1, 1, 0, C - 1, C, 1, 1, 0, C + 1, C].map((x, i) => ([2, 3, 7, 8].includes(i) ? 0 : x))); ok(area(v) < 0.01, 'an arc of radius 0 is a line');

  const line = (cap, w = 4) => { v = fresh(); v.set(VG.STROKE_LINE_WIDTH, w); v.set(VG.STROKE_CAP_STYLE, cap); draw(v, [2, 4], [10, 20, 30, 20], VG.STROKE_PATH); return area(v); };
  near(line(VG.CAP_BUTT), 80, 1e-3, 'butt'); ok(at(v, 10, 18)[3] === 255 && !at(v, 10, 17)[3] && !at(v, 9, 20)[3], 'the stroke lies about its path');
  near(line(VG.CAP_SQUARE), 96, 1e-3, 'square caps'); near(line(VG.CAP_ROUND), 80 + Math.PI * 4, 0.6, 'round caps'); near(line(VG.CAP_BUTT, 0), 0, 0, 'width 0');
  const corner = (join, limit = 4) => { v = fresh(); v.set(VG.STROKE_LINE_WIDTH, 4); v.set(VG.STROKE_JOIN_STYLE, join); v.set(VG.STROKE_MITER_LIMIT, limit); draw(v, [2, 4, 4], [10, 10, 30, 10, 30, 30], VG.STROKE_PATH); return area(v); };
  near(corner(VG.JOIN_MITER), 160, 0.01, 'miter'); near(corner(VG.JOIN_MITER, 1), 158, 0.01, 'miter past its limit is a bevel');
  near(corner(VG.JOIN_BEVEL), 158, 0.01, 'bevel'); near(corner(VG.JOIN_ROUND), 156 + Math.PI, 0.3, 'round join');
  v = fresh(); v.set(VG.STROKE_LINE_WIDTH, 2); draw(v, RECT, [10, 10, 30, 10, 30, 30, 10, 30], VG.STROKE_PATH); near(area(v), 22 * 22 - 18 * 18, 0.01, 'a closed path has four joins and no caps');
  v = fresh(); v.set(VG.STROKE_LINE_WIDTH, 2); v.scale(-1, 1); v.translate(-40, 0); draw(v, RECT, [10, 10, 30, 10, 30, 30, 10, 30], VG.STROKE_PATH); near(area(v), 160, 0.01, 'a mirrored stroke');
  v = fresh(); v.set(VG.STROKE_LINE_WIDTH, 4); v.set(VG.STROKE_CAP_STYLE, VG.CAP_SQUARE); draw(v, [2, 0], [20, 20], VG.STROKE_PATH); near(area(v), 16, 1e-3, 'a point with square caps');
  v = fresh(); v.set(VG.STROKE_LINE_WIDTH, 2); draw(v, [2, 18, 18, 0], [C + R, C, R, R, 0, C - R, C, R, R, 0, C + R, C], VG.STROKE_PATH); near(area(v), 2 * Math.PI * R * 2, 2.5, 'a stroked circle');

  v = fresh(); let p = draw(v, RECT, [0, 0, 4, 0, 4, 4, 0, 4], VG.FILL_PATH);
  ok(v.modifyCount(p, 1, 2) === 4, 'vgModifyPathCoords: the coordinates of segments 1 and 2');
  v.modifyPathCoords(p, 1, 2, [8, 0, 8, 4]); v.clear(0, 0, 64, 64); v.drawPath(p, VG.FILL_PATH); near(area(v), 32, 1e-3, 'vgModifyPathCoords');
  v.translate(10, 10); v.rotate(30); const q = v.createPath(0, F, 1, 0, 0xFFF); v.transformPath(q, p); v.loadIdentity(); v.clear(0, 0, 64, 64); v.drawPath(q, VG.FILL_PATH);
  near(area(v), 32, 0.05, 'vgTransformPath'); ok(at(v, 12, 13)[3] === 255, 'vgTransformPath: its place');
  p = v.createPath(0, F, 1, 0, 0xFFF); v.appendPathData(p, [2, 22], [-1, 0, 1, 1, 0, -1, 0.01]); v.loadIdentity(); v.translate(C, C); v.scale(R, R);
  const t = v.createPath(0, F, 1, 0, 0xFFF); v.transformPath(t, p); v.loadIdentity(); v.clear(0, 0, 64, 64); v.drawPath(t, VG.FILL_PATH); near(area(v), disc, disc * 0.01, 'a nearly whole arc through vgTransformPath');
  const pa = v.pointAlongPath(t, 0, 2, Math.PI * R / 2);
  ok(pa && Math.abs(Math.hypot(pa[0] - C, pa[1] - C) - R) < 0.15 && Math.abs(pa[0] - C) < 0.2 && pa[1] < C && pa[2] > 0.99, `vgPointAlongPath: a quarter turn on, ${pa}`);
  ok(same(v.pointAlongPath(draw(v, [2, 4, 4], [0, 0, 10, 0, 10, 10]), 0, 3, 14), [10, 4, 0, 1]), 'vgPointAlongPath on lines');

  v = fresh(); const c = v.createPaint(); v.setColor(c, 0x00FF00FF); v.setPaint(c, VG.FILL_PATH); v.destroyPaint(c);
  p = v.createPath(0, F, 1, 0, 0xFFF); v.appendPathData(p, RECT, [0, 0, 4, 0, 4, 4, 0, 4]); v.drawPath(p, VG.FILL_PATH);
  ok(same(at(v, 1, 1), [0, 255, 0, 255]) && !v.errors, 'a destroyed paint that is set still paints');
  v.drawPath(c, VG.FILL_PATH); v.destroyPath(p); v.drawPath(p, VG.FILL_PATH); v.setColor(77, 0); v.drawPath(77, VG.FILL_PATH);
  ok(v.errors === 4 && area(v) === 16 && v.getError() === VG.BAD_HANDLE && v.getError() === 0, `bad handles: ${v.errors} errors, area ${area(v)}`);
  p = v.createPath(0, F, 1, 0, 0xFFF); v.appendPathData(p, [2, 4], [1, 2, 3]); ok(v.getError() === VG.ILLEGAL_ARGUMENT && !v.objects.get(p).segs.length, 'coordinates that do not match the segments');
  refused(() => v.set(VG.SCISSORING, 1), 'scissoring'); refused(() => v.set(VG.BLEND_MODE, 0x2005), 'another blend mode');
  refused(() => v.setPaintParameter(v.createPaint(), VG.PAINT_TYPE, [0x1B01]), 'a gradient'); refused(() => v.set(0x1199, 0), 'an unknown parameter');
  refused(() => v.setv(VG.STROKE_DASH_PATTERN, [4, 4]), 'a dash pattern'); refused(() => draw(v, [2, 4, 4], [0, 0, NaN, 1, 2, 2]), 'a coordinate that is not a number');

  // pictures (A-OVG-4): 4 x 2, a column a colour, the upper row half transparent
  const cols = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]], art = Uint8Array.from([255, 128].flatMap((a) => cols.flatMap((x) => [...x, a])));
  const pic = (f) => { v = fresh(); v.set(VG.IMAGE_QUALITY, VG.IMAGE_QUALITY_NONANTIALIASED); v.set(VG.MATRIX_MODE, VG.IMAGE_USER_TO_SURFACE); const h = v.createImage(4, 2, art); f(h); return v; };
  pic((h) => { v.translate(10, 20); v.drawSubImage(h, 0, 0, 4, 2); });
  ok(same(at(v, 10, 20), [255, 0, 0, 255]) && same(at(v, 13, 20), [255, 255, 255, 255]) && same(at(v, 12, 21), [0, 0, 128, 128]) && !at(v, 14, 20)[3] && !at(v, 10, 22)[3], `a picture, the bottom row first: ${at(v, 12, 21)}`);
  near(area(v), 4 + 4 * 128 / 255, 0.01, 'a picture\'s cover');
  pic((h) => { v.scale(2, 3); v.drawSubImage(h, 1, 0, 2, 1); });
  ok(same(at(v, 1, 2), [0, 255, 0, 255]) && same(at(v, 2, 0), [0, 0, 255, 255]) && !at(v, 4, 0)[3] && !at(v, 0, 3)[3], 'a part of a picture, scaled');
  pic((h) => { v.translate(20, 20); v.rotate(90); v.drawSubImage(h, 0, 0, 4, 1); });
  ok(same(at(v, 19, 20), [255, 0, 0, 255]) && same(at(v, 19, 23), [255, 255, 255, 255]), 'a picture turned by 90 degrees');
  pic((h) => { v.setv(VG.CLEAR_COLOR, [0, 0, 0, 1]); v.clear(0, 0, 64, 64); v.drawSubImage(h, 0, 1, 4, 1); });
  ok(same(at(v, 0, 0), [128, 0, 0, 255]), `a half transparent picture over black: ${at(v, 0, 0)}`);
  pic((h) => { v.set(VG.IMAGE_QUALITY, 2); v.scale(2, 1); v.drawSubImage(h, 0, 0, 2, 1); });
  ok(same(at(v, 0, 0), [255, 0, 0, 255]) && same(at(v, 1, 0), [191, 64, 0, 255]) && same(at(v, 2, 0), [64, 191, 0, 255]), `between four pixels at the other qualities: ${at(v, 1, 0)}`);
  pic((h) => { v.drawSubImage(h, 1, 0, 4, 1); v.destroyImage(h); v.drawSubImage(h, 0, 0, 1, 1); });
  ok(v.errors === 2 && area(v) === 0 && v.getError() === VG.ILLEGAL_ARGUMENT, `a part outside the picture, a destroyed picture: ${v.errors} errors`);
  refused(() => pic((h) => { v.loadMatrix([1, 0, 0.1, 0, 1, 0, 0, 0, 1]); v.drawSubImage(h, 0, 0, 1, 1); }), 'a picture under a projective matrix');
  return { checks, bad };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const u = openvgUnits();
  console.log(`openvg: ${u.checks - u.bad.length}/${u.checks}`);
  u.bad.forEach((x) => console.log('  ', x));
  process.exit(u.bad.length ? 1 : 0);
}
