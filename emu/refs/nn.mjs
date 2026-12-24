// What a layer of 16-bit values gives, from its definition alone (docs/image-engine.md, "Neural network layers"), for the
// tests and for `nn.mjs`'s own check. Independent of the engine: nothing here reads a program or a rule of it.
//
//   out[o][y][x] = the bias of o, then for each term in turn: saturate16(sum + round(weight * value / 2^shift))
//
// round is to the nearest, a half to the even one, and saturates to 16 bits signed. The terms: input planes in turn and
// in each plane the window's rows from the top, each from the left. Outside the picture a value is 0.
const sat = (x) => (x > 32767 ? 32767 : x < -32768 ? -32768 : x);

function rounded(product, shift) {
  if (shift === 0) return sat(product);
  const one = 2 ** shift, low = Math.floor(product / one), rest = product - low * one, half = one / 2;
  return sat(rest > half || (rest === half && low % 2 !== 0) ? low + 1 : low);
}

// layer: {kind: '1x1' | '3x3' | 'depthwise', inputs, outputs, shift, weights, bias}: weights in the order [output][input]
// [row][column] (depthwise: [plane][row][column]); input: Int16Array [plane][y][x]
// -> {data: Int16Array [output][y][x], saturated: the sums that met a limit of 16 bits}
export function layerRef({ kind, inputs, outputs, shift, weights, bias }, input, width, height) {
  const side = kind === '1x1' ? 1 : 3, reach = (side - 1) / 2, taps = side * side, size = width * height;
  const data = new Int16Array(outputs * size);
  let saturated = 0;
  for (let o = 0; o < outputs; o++) {
    const planes = kind === 'depthwise' ? [o] : Array.from({ length: inputs }, (_, c) => c);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let sum = bias[o], met = false;
      planes.forEach((c, n) => {
        for (let k = 0; k < taps; k++) {
          const yy = y + Math.floor(k / side) - reach, xx = x + (k % side) - reach;
          const v = yy < 0 || yy >= height || xx < 0 || xx >= width ? 0 : input[c * size + yy * width + xx];
          const w = weights[(kind === 'depthwise' ? o * taps : (o * inputs + n) * taps) + k];
          const next = sum + rounded(w * v, shift);
          sum = sat(next);
          if (sum !== next) met = true;
        }
      });
      data[o * size + y * width + x] = sum;
      if (met) saturated++;
    }
  }
  return { data, saturated };
}
