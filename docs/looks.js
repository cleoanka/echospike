/* echospike: looks for the human of the Walk mode. A look is one smooth skin over the bones of the body, clothes and hair included.
   It is made here from a few profiles when it is first chosen: a field of distances, meshed once, bent by at most two bones per point.
   view3d.js draws it; physics, brains and training do not know it. */
(function () {
'use strict';

const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const hypot = (x, y) => Math.sqrt(x * x + y * y);
// union and intersection with a rounded seam of width k
const join = (a, b, k) => { const h = k - Math.abs(a - b); return h > 0 ? Math.min(a, b) - h * h / (4 * k) : Math.min(a, b); };
const meet = (a, b, k) => -join(-a, -b, k);

/* ---------- the rest pose: standing, arms 35 degrees and legs 10 degrees away from the hanging position ---------- */
const HIP = [0, 0.92, 0.09], SHOULDER = [0, 1.40, 0.19], ARM = 35 * Math.PI / 180, LEG = 10 * Math.PI / 180;
const KNEE = 0.43, ANKLE = 0.84, ELBOW = 0.29, WRIST = 0.525, HEAD = [0.015, 1.60, 0];
const CA = Math.cos(ARM), SA = Math.sin(ARM), CL = Math.cos(LEG), SL = Math.sin(LEG);
// bones in the order of the uniforms: pelvis, torso, then left and right thigh, shin, foot, toe, upper arm, forearm
const BONES = [['pelvis', 0], ['torso', 0], ...[-1, 1].flatMap(s => ['thigh', 'shin', 'foot', 'toe', 'upperarm', 'forearm'].map(r => [r, s]))];
// where the middle of each part is in the rest pose, and how it is turned
const REST = BONES.map(([role, s]) => {
  if (role === 'pelvis') return { pos: [0, 0.96, 0], quat: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] };
  if (role === 'torso') return { pos: [0, 1.25, 0], quat: [0, 0, 0, 1] };
  const arm = role.endsWith('arm'), [o, a] = arm ? [SHOULDER, ARM] : [HIP, LEG], along = { thigh: 0.215, shin: 0.63, upperarm: 0.14, forearm: 0.455 }[role];
  // a limb hangs along its own y axis, so it is turned by half a circle about x, and a little less to lift it sideways
  const down = along !== undefined, w = -s * a, half = (down ? Math.PI + w : w) / 2, c = Math.cos(a), n = Math.sin(a);
  const [f, d] = down ? [0, along] : role === 'foot' ? [0.03, ANKLE + 0.045] : [0.16, ANKLE + 0.065];
  return { pos: [f, o[1] - d * c, s * (o[2] + d * n)], quat: [Math.sin(half), 0, 0, Math.cos(half)] };
});

/* ---------- profiles: along the limb, then radius to the front, back, outside and inside ---------- */
const LUT = 96;
const profile = keys => {
  const t0 = keys[0][0], t1 = keys[keys.length - 1][0], out = new Float32Array((LUT + 1) * 4);
  for (let i = 0; i <= LUT; i++) {
    const t = mix(t0, t1, i / LUT); let k = 0;
    while (k < keys.length - 2 && t > keys[k + 1][0]) k++;
    const A = keys[Math.max(k - 1, 0)], B = keys[k], C = keys[k + 1], D = keys[Math.min(k + 2, keys.length - 1)], h = C[0] - B[0], u = (t - B[0]) / h;
    for (let j = 0; j < 4; j++) {
      const a = p => p[Math.min(j + 1, p.length - 1)], m0 = C === A ? 0 : (a(C) - a(A)) / (C[0] - A[0]) * h, m1 = D === B ? 0 : (a(D) - a(B)) / (D[0] - B[0]) * h;
      out[i * 4 + j] = (2 * u * u * u - 3 * u * u + 1) * a(B) + (u * u * u - 2 * u * u + u) * m0 + (3 * u * u - 2 * u * u * u) * a(C) + (u * u * u - u * u) * m1;
    }
  }
  return { t0, t1, r: out };
};
const change = (p, f) => { const r = new Float32Array(p.r.length); for (let i = 0; i <= LUT; i++) for (let j = 0; j < 4; j++) r[i * 4 + j] = f(p.r[i * 4 + j], mix(p.t0, p.t1, i / LUT), j); return { ...p, r }; };
// distance to such a tube; u is forward, v outwards
const tube = (p, t, u, v, square) => {
  const e = t < p.t0 ? p.t0 - t : t > p.t1 ? t - p.t1 : 0, x = clamp((t - p.t0) / (p.t1 - p.t0), 0, 1) * LUT, i = Math.min(x | 0, LUT - 1), f = x - i, r = p.r, k = i * 4;
  const a = u > 0 ? 0 : 1, b = v > 0 ? 2 : 3, A = r[k + a] + (r[k + 4 + a] - r[k + a]) * f, B = r[k + b] + (r[k + 4 + b] - r[k + b]) * f;
  const l = hypot(u, v), x2 = u / A, y2 = v / B;
  let q = x2 * x2 + y2 * y2;
  if (square) { const s = x2 * x2 * y2 * y2; q = (q + Math.sqrt(Math.max(q * q - square * s, 0))) / 2; }   // a rounded box in the limit
  const d = q > 1e-6 ? l - l / Math.sqrt(q) : -Math.min(A, B);
  return e > 0 ? (d > 0 ? hypot(d, e) : Math.max(e, d)) : d;
};
const cone = (x, y, z, a, b, ra, rb) => {          // round cone, near enough
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2], t = clamp(((x - a[0]) * bx + (y - a[1]) * by + (z - a[2]) * bz) / (bx * bx + by * by + bz * bz), 0, 1);
  const dx = x - a[0] - bx * t, dy = y - a[1] - by * t, dz = z - a[2] - bz * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - ra - (rb - ra) * t;
};
const egg = (x, y, z, cx, cy, cz, a, b, c) => {
  x -= cx; y -= cy; z -= cz;
  const q = Math.sqrt(x * x / (a * a) + y * y / (b * b) + z * z / (c * c)), g = Math.sqrt(x * x / (a * a * a * a) + y * y / (b * b * b * b) + z * z / (c * c * c * c));
  return g > 1e-6 ? q * (q - 1) / g : -Math.min(a, b, c);
};

const BODIES = {
  man: {
    trunk: [[0.80, .045, .055, .06], [0.86, .085, .100, .148], [0.92, .094, .114, .164], [0.98, .094, .102, .158], [1.06, .092, .084, .140], [1.14, .100, .088, .143], [1.22, .112, .100, .157], [1.30, .117, .108, .168], [1.36, .102, .106, .166], [1.41, .072, .090, .132], [1.45, .049, .068, .086], [1.49, .042, .050, .052]],
    leg: [[-0.08, .055, .055, .05, .05], [0, .086, .088, .080, .078], [0.08, .088, .088, .084, .080], [0.18, .083, .080, .076, .072], [0.30, .070, .066, .064, .060], [0.40, .058, .054, .054, .052], [0.44, .056, .050, .053, .051], [0.50, .051, .062, .056, .053], [0.56, .049, .075, .060, .057], [0.64, .046, .066, .052, .049], [0.72, .038, .044, .040, .037], [0.80, .034, .038, .034, .032], [0.86, .034, .038, .034, .032]],
    arm: [[-0.06, .020, .020, .018, .018], [-0.02, .050, .051, .043, .040], [0.04, .058, .057, .055, .047], [0.12, .055, .052, .050, .045], [0.20, .048, .045, .042, .040], [0.29, .039, .040, .038, .038], [0.35, .047, .044, .042, .040], [0.42, .041, .039, .036, .035], [0.49, .031, .029, .025, .024], [0.54, .027, .026, .019, .019]],
    neck: .052, chest: 0, hand: 1, face: 1, foot: 1,
  },
  woman: {
    trunk: [[0.80, .045, .055, .06], [0.86, .083, .106, .150], [0.92, .088, .120, .168], [0.98, .086, .106, .158], [1.06, .076, .078, .120], [1.11, .076, .074, .114], [1.17, .083, .079, .121], [1.24, .090, .087, .132], [1.30, .090, .092, .141], [1.36, .079, .090, .142], [1.41, .056, .076, .112], [1.45, .036, .052, .062], [1.49, .029, .037, .034]],
    leg: [[-0.08, .055, .055, .05, .05], [0, .086, .092, .084, .080], [0.08, .087, .090, .085, .081], [0.18, .080, .078, .074, .072], [0.30, .065, .061, .060, .057], [0.40, .053, .049, .049, .047], [0.44, .051, .046, .048, .046], [0.50, .045, .051, .047, .045], [0.56, .042, .060, .049, .047], [0.64, .039, .053, .043, .041], [0.72, .033, .038, .034, .032], [0.80, .029, .033, .029, .028], [0.86, .029, .033, .029, .028]],
    arm: [[-0.06, .018, .018, .012, .016], [-0.02, .037, .039, .026, .034], [0.04, .042, .043, .034, .038], [0.12, .038, .040, .034, .035], [0.20, .034, .035, .031, .032], [0.29, .030, .031, .029, .029], [0.35, .034, .033, .030, .030], [0.42, .030, .029, .026, .026], [0.49, .024, .023, .019, .019], [0.54, .022, .021, .016, .016]],
    neck: .0365, chest: .056, hand: .88, face: 0, foot: .93,
  },
};

/* Garments. top: hem height, sleeve length, neck height, ease (room to the skin), drape (how far it hangs from the chest);
   bottom: leg length, ease, least radius below the knee; shoe: height of its collar, bulk. */
const OUTFITS = {
  sport: {
    man: { top: { hem: .895, sleeve: .185, neck: 1.452, scoop: .10, ease: .011, drape: .75, cuff: .008 }, bottom: { long: .345, ease: .014, low: 0, flare: .014 }, shoe: { up: .052, bulk: .006 } },
    woman: { top: { hem: .968, sleeve: .135, neck: 1.440, scoop: .22, ease: .008, drape: .42, cuff: .006 }, bottom: { long: .775, ease: .0025, low: 0, flare: 0 }, shoe: { up: .052, bulk: .006 } },
  },
  street: {
    man: { top: { hem: .895, sleeve: .500, neck: 1.470, scoop: .10, ease: .021, drape: .85, cuff: -.004, hood: 1, band: 1 }, bottom: { long: .835, ease: .011, low: .060, flare: 0 }, shoe: { up: .058, bulk: .007 } },
    woman: { top: { hem: .925, sleeve: .500, neck: 1.462, scoop: .10, ease: .019, drape: .75, cuff: -.004, hood: 1, band: 1 }, bottom: { long: .825, ease: .007, low: .050, flare: 0 }, shoe: { up: .058, bulk: .007 } },
  },
  winter: {
    man: { top: { hem: .865, sleeve: .505, neck: 1.505, scoop: 0, ease: .031, drape: .9, cuff: -.004, collar: 1, quilt: 1 }, bottom: { long: .800, ease: .013, low: .058, flare: 0 }, shoe: { up: .165, bulk: .012, boot: 1 } },
    woman: { top: { hem: .875, sleeve: .505, neck: 1.500, scoop: 0, ease: .028, drape: .55, cuff: -.004, collar: 1, quilt: 1 }, bottom: { long: .800, ease: .008, low: .050, flare: 0 }, shoe: { up: .185, bulk: .010, boot: 1 } },
  },
};
const HAIRS = ['short', 'crop', 'bob', 'ponytail', 'bun'];

/* ---------- the field ---------- */
function model(body, outfit, hair) {
  const B = BODIES[body], O = OUTFITS[outfit][body], trunk = profile(B.trunk), leg = profile(B.leg), arm = profile(B.arm), T = O.top, L = O.bottom, F = O.shoe, woman = body === 'woman';
  // cloth: the body with some room; below the chest it hangs instead of following every curve
  const at = (p, t, j) => p.r[Math.round(clamp((t - p.t0) / (p.t1 - p.t0), 0, 1) * LUT) * 4 + j];
  const topTrunk = change(trunk, (r, y, j) => {
    const chest = at(trunk, 1.27, j) + (woman && j === 0 ? .012 : 0), hang = y < 1.27 ? Math.max(r, mix(r, chest * (woman ? .97 : .95), T.drape * smooth(1.27, 1.12, y))) : r;
    return hang + T.ease * (y > 1.38 ? mix(1, .45, smooth(1.38, 1.46, y)) : 1) + (T.band ? .008 * smooth(T.hem + .055, T.hem + .085, y) * smooth(T.hem + .24, T.hem + .09, y) : 0) - (T.band ? .006 * smooth(T.hem + .06, T.hem + .04, y) : 0);
  });
  const topArm = change(arm, (r, t) => r + T.ease * .85 * smooth(-.06, .02, t) + (T.sleeve < .3 ? T.cuff * smooth(.02, T.sleeve, t) : .010 * smooth(T.sleeve - .17, T.sleeve - .06, t) - .012 * smooth(T.sleeve - .045, T.sleeve - .025, t)));
  const botTrunk = change(trunk, r => r + Math.max(L.ease * .7, .004)), botLeg = change(leg, (r, t) => Math.max(r + L.ease + L.flare * smooth(.05, L.long, t), L.low * smooth(.3, .5, t)));

  // the parts of the naked figure; everything is mirrored, so z is never negative here
  const trunkAt = (x, y, z, p, grow) => {
    let d = tube(p, y, x, z, 1.1);
    if (y < 1.05) d = join(d, egg(x, y, z, -.048, .895, .072, .074 + grow, .082 + grow, .070 + grow), .035);
    if (B.chest && y > 1.1) d = join(d, egg(x, y, z, .058, 1.268, .062, .050 + grow, .056 + grow, .056 + grow), grow ? .06 : .035);
    if (B.chest && grow && y > 1.1) d = join(d, egg(x, y, z, .050, 1.262, 0, .050 + grow, .062 + grow, .085 + grow), .05);
    else if (y > 1.15) d = join(d, egg(x, y, z, .062, 1.305, .070, .052 + grow, .052 + grow, .070 + grow), .035);
    if (y > 1.34) d = join(d, cone(x, y, z, [-.024, woman ? 1.448 : 1.458, .026], [-.006, woman ? 1.415 : 1.420, .166], (woman ? .022 : .034) + grow * .8, (woman ? .024 : .035) + grow * .8), woman ? .04 : .05);
    return d;
  };
  const N0 = [-.026, 1.42, 0], N1 = [.000, 1.545, 0], face = B.face;
  const skull = (x, y, z) => {                     // in the frame of the head
    let d = egg(x, y, z, -.010, .026, 0, .094, .088, .0745);
    d = join(d, cone(x, y, z, [.018, -.030, .0], [.057, -.092 + (woman ? .006 : 0), 0], .054, face ? .027 : .020), .040);
    d = join(d, cone(x, y, z, [-.004, -.020, .040], [.046, -.082, .012], .026, face ? .024 : .018), .030);
    d = join(d, egg(x, y, z, .056, -.018, .036, .025, .020, .022), .03);                        // cheek
    d = join(d, cone(x, y, z, [.078, .016, 0], [.0985, -.024, 0], .0055, face ? .0100 : .0082), .016);     // nose
    d = join(d, egg(x, y, z, .077, .022, .026, .012, .007, .024), .022);                          // brow
    d = join(d, egg(x, y, z, .074, -.056, 0, .012, .012, .022), .020);                            // mouth
    d = meet(d, -egg(x, y, z, .099, .004, .033, .014, .012, .019), .020);                         // eye socket
    d = join(d, egg(x, y, z, -.010, -.004, .076, .015, .028, .009), .006);                        // ear
    return d;
  };
  let hairline = 0;                                // positive where hair hangs free of the skull; the line on the skin is drawn by the shader
  const hairAt = (x, y, z, zz, bare) => {          // zz keeps its sign: the parting is on one side; bare is the distance to the skin
    let d, cap = egg(x, y, z, -.016, .034, 0, .103, .096, .083);
    // the hairline: above the forehead, down in front of the ear, to the nape
    const brow = y - mix(-.055, .078 - 9 * z * z, smooth(-.035, .062, x)) + .035 * smooth(.055, .075, z) * smooth(.0, .05, x);
    hairline = -.2; const grows = seam = join(brow, (Math.hypot((x + .006) * 1.05, y + .006, Math.max(.062 - z, 0) * 2) - .032) * .9, .018); const more = (d, p, k) => { hairline = Math.max(hairline, Math.min(bare - p, .03)); return join(d, p, k); };
    if (hair === 'crop') return meet(egg(x, y, z, -.013, .029, 0, .099, .092, .0785), -grows - spread, .008);
    if (hair === 'short') {
      cap = join(cap, egg(x, y, z, .040, .100, .010 * Math.sign(zz) + .012, .052, .022, .052), .03);
      cap -= .0022 * Math.sin(zz * 190 + x * 60) * smooth(.03, .09, y);
      return meet(cap, -grows - spread, .010);
    }
    d = meet(cap - .0015 * Math.sin(z * 210 + x * 30) * smooth(.12, .02, y), -grows - spread, .010);
    if (hair === 'bob') {
      const side = egg(x, y, z, -.034, -.030, .052, .070, .098, .046), cut = meet(side, -(y + .105), .012);
      d = more(d, meet(cut, x - .040 + .25 * (y + .1), .015), .02);
      d = more(d, meet(egg(x, y, z, -.060, -.035, 0, .056, .100, .075), -(y + .110), .012), .03);
    }
    if (hair === 'ponytail') {
      d = more(d, egg(x, y, z, -.112, .050, 0, .020, .020, .020), .014);
      d = more(d, cone(x, y, z, [-.125, .048, 0], [-.165, -.020, 0], .020, .030), .015);
      d = more(d, cone(x, y, z, [-.165, -.020, 0], [-.158, -.130, 0], .030, .010), .02);
    }
    if (hair === 'bun') d = more(d, egg(x, y, z, -.098, .088, 0, .040, .038, .040), .010);
    return d;
  };
  const H = B.hand, fingers = [-.0285, -.0095, .0095, .0275].map((x, i) => {
    const l = [.80, .94, 1, .92][i] * H, k = x * H, y = .080 * H;   // little finger first; they curl towards the thigh
    return [[k, y - .012 * H, -.001], [k * .98, y + .030 * l, -.006], [k * .94, y + .050 * l, -.022], [k * .92, y + .054 * l, -.037]];
  });
  const handAt = (x, y, z) => {                    // y from the wrist down, x forward, z outwards
    let d = egg(x, y, z, .001, .042 * H, 0, .041 * H, .054 * H, .0165 * H);
    d = join(d, egg(x, y, z, .0, -.004, 0, .030 * H, .034 * H, .021 * H), .02);
    for (let i = 0; i < 4; i++) {
      const q = fingers[i], r = .0098 * H; let f = cone(x, y, z, q[0], q[1], r, r * .95);
      f = Math.min(f, cone(x, y, z, q[1], q[2], r * .95, r * .9), cone(x, y, z, q[2], q[3], r * .9, r * .8)); d = join(d, f, .006);
    }
    return join(d, Math.min(cone(x, y, z, [.026 * H, .022 * H, -.004], [.050 * H, .056 * H, -.012], .0135 * H, .0105 * H), cone(x, y, z, [.050 * H, .056 * H, -.012], [.050 * H, .084 * H, -.022], .0105 * H, .0085 * H)), .014);
  };
  const footAt = (x, y, z, bulk) => {              // x forward and y up from the ankle, z outwards
    const S = B.foot, u = clamp((x + .078) / .288, 0, 1), sole = -.0785;
    const w = (mix(.034, .047, smooth(.1, .66, u)) * (1 - .42 * Math.pow(smooth(.72, 1, u), 1.6)) + bulk * .5) * S, h = mix(.086, .046, smooth(.26, .74, u)) - .010 * smooth(.82, 1, u) + bulk;
    const c = -.004 * smooth(.3, .9, u), over = x < -.066 ? -.066 - x : x > .192 ? x - .192 : 0, r = .020;
    const top = sole + h, my = Math.max(y - top + r * 1.6, 0), mz = Math.max(Math.abs(z - c) - w + r * 1.6, 0);
    let d = Math.sqrt(my * my + mz * mz * (y > sole + .02 ? 1 : 1) + over * over * 1.6) - r * 1.6;
    if (!my && !mz && !over) d = Math.max(y - top, Math.abs(z - c) - w, -.05);
    return meet(d, sole + (F.boot ? 0 : 0) - y + .010 * smooth(.80, 1.04, u) + .004 * smooth(.1, 0, u), .014);
  };

  let spread = 0, seam = 1;                        // moves the hems out of the way when only the slope of a garment is wanted
  /* one point: distance to the visible surface; with an output array also what it is made of and which bones move it */
  const f = (x, y, zz, out) => {
    const z = zz < 0 ? -zz : zz;
    // along and across the limbs; the forward axis is x everywhere
    const dy = SHOULDER[1] - y, dz = z - SHOULDER[2], ta = dy * CA + dz * SA, va = dz * CA - dy * SA;
    const ly = HIP[1] - y, lz = z - HIP[2], tl = ly * CL + lz * SL, vl = lz * CL - ly * SL;
    let d = 9, dTrunk = 9, dArm = 9, dLeg = 9, sTop = -.2, sBot = -.2, sShoe = -.2, sHair = -.2;
    const low = y < 1.13, high = y > 1.30, armed = z > .09 && y > .72;
    if (y > .74 && y < 1.56) d = dTrunk = trunkAt(x, y, z, trunk, 0);
    if (low) { dLeg = tl < ANKLE + .03 ? tube(leg, tl, x - .004, vl, 0) : 9; d = join(d, dLeg, .060); }
    if (armed) { dArm = ta < .56 ? tube(arm, ta, x, va, 0) : 9; d = join(d, dArm, woman ? .040 : .050); }
    if (armed && ta > .47) { const h = handAt(x, ta - WRIST, va); d = join(d, h, .016); if (h < dArm) dArm = h; }
    if (high) d = join(d, cone(x, y, z, N0, N1, B.neck + .004, B.neck), .030);
    let hy = y - HEAD[1], hx = x - HEAD[0];
    let dHead = 9; if (y > 1.44) { dHead = skull(hx, hy, z); d = join(d, dHead, .022); }
    // foot and shoe; the shoe replaces the foot
    let foot = 9;
    if (tl > ANKLE - .22) { foot = footAt(x, ANKLE - tl, vl, F.bulk); }
    const onArm = armed && dArm < dTrunk && dArm < .07;
    // garments: each has its own surface and a signed distance to its hems, positive inside
    {
      const neck = T.neck - y + .75 * (hypot(x + .008, z) - B.neck - .016) - T.scoop * .22 * smooth(-.02, .06, x) * smooth(.10, .02, z);
      sTop = onArm ? T.sleeve - ta : Math.min(y - T.hem - .016 * smooth(0, .16, z) + .008, neck);
      sTop = Math.min(sTop, dHead * 2 - .014) + spread;
      if (y > T.hem - .06 && y < T.neck + .08 || onArm) {
        let c = trunkAt(x, y, z, topTrunk, T.ease * .8);
        if (y < 1.05) c = join(c, tube(botLeg, tl, x - .004, vl, 0) - .005, .06);
        if (armed && ta < T.sleeve + .06) c = join(c, tube(topArm, ta, x, va, 0), .055);
        if (T.collar && y > 1.36) c = join(c, cone(x, y, z, [-.012, 1.42, 0], [.002, 1.52, 0], B.neck + .026, B.neck + .021), .03);
        if (T.hood && y > 1.32) c = join(c, meet(egg(x, y, z, -.082, 1.435, 0, .060, .052, .108), -(hypot(x + .005, z) - B.neck - .010), .02), .035);
        c = meet(c, -sTop, .010); d = join(d, c, .003);
      }
    }
    if (low) {
      sBot = onArm ? -.2 : dLeg < dTrunk || y < .86 ? L.long - tl : Math.min(1.05 - y, .3); sBot += spread;
      if (tl < L.long + .06) {
        let c = join(tube(botTrunk, y, x, z, 1.1), tube(botLeg, tl, x - .004, vl, 0), .05);
        c = join(c, egg(x, y, z, -.048, .895, .072, .074 + L.ease, .082 + L.ease, .070 + L.ease), .035);
        d = join(d, meet(c, -sBot, .008), .003);
      }
      if (foot < 9) {
        const boot = F.boot ? join(foot, tube(leg, tl, x - .004, vl, 0) - .014, .03) : join(foot, tube(leg, tl, x - .004, vl, 0) - .007, .02);
        sShoe = F.up - (ANKLE - tl) + (F.boot ? 0 : -.25 * (x - .0) * smooth(-.05, .04, x) * smooth(.10, .02, x)) + spread;
        const under = -.02 - (ANKLE - tl);         // below the ankle there is only the shoe
        d = under > 0 ? meet(boot, -sShoe, .006) : join(d, meet(boot, -sShoe, .006), .003);
      }
    }
    if (y > 1.40) { const h = hairAt(hx, hy, z, zz, d); sHair = Math.min(hairline, .012 - h); d = join(d, h, .002); }
    if (!out) return d;

    // bones: two at most, with a soft change across each joint
    const s = zz < 0 ? 2 : 8; let a = 1, b = 0, w = 1 - smooth(1.00, 1.13, y);
    const wLeg = low ? smooth(-.055, .075, tl) * smooth(0, .045, z) : 0, wArm = armed ? smooth(-.060, .080, ta) * smooth(-.075, .060, dTrunk - dArm) * smooth(.10, .07, dArm) : 0;
    if (wArm > 0) {
      if (ta < .20) { a = 1; b = s + 4; w = wArm; } else { a = s + 4; b = s + 5; w = smooth(ELBOW - .050, ELBOW + .050, ta); }
    } else if (wLeg > 0) {
      if (tl < .25) { a = 0; b = s; w = wLeg * (1 - .72 * smooth(-.025, .012, sTop)); }
      else if (tl < .65) { a = s; b = s + 1; w = smooth(KNEE - .060, KNEE + .060, tl); }
      else if (x < .07 || tl < ANKLE - .01) { a = s + 1; b = s + 2; w = smooth(ANKLE - .055, ANKLE + .012, tl); }
      else { a = s + 2; b = s + 3; w = smooth(.100, .150, x); }
    }
    out[0] = a; out[1] = b; out[2] = w; out[3] = sTop; out[4] = sBot; out[5] = sShoe; out[6] = sHair;
    return d;
  };
  f.spread = x => { spread = x; }; f.seam = () => seam;
  return f;
}

/* ---------- meshing: one point per cell on the surface, then pulled exactly onto it ---------- */
// boxes: [low corner, high corner, cell size]; a later box takes its space from the ones before it
function mesh(f, boxes) {
  const V = [], I = [], info = new Float32Array(7);
  boxes.forEach(([lo, hi, h], own) => {
    const n = [0, 1, 2].map(i => Math.ceil((hi[i] - lo[i]) / h) + 1), [nx, ny, nz] = n, val = new Float32Array(nx * ny * nz), at = new Int32Array(nx * ny * nz).fill(-1), id = (i, j, k) => (k * ny + j) * nx + i;
    const holes = boxes.slice(own + 1), hidden = (x, y, z) => holes.some(([a, b, c]) => { const e = c * 2 + h * 1.2; return x > a[0] + e && x < b[0] - e && y > a[1] + e && y < b[1] - e && z > a[2] + e && z < b[2] - e; });
    // far from the surface one sample stands for a block of four cells
    const M = 4, far = h * M * .87 * 1.35;
    for (let k = 0; k < nz; k += M) for (let j = 0; j < ny; j += M) for (let i = 0; i < nx; i += M) {
      const d = f(lo[0] + (i + 1.5) * h, lo[1] + (j + 1.5) * h, lo[2] + (k + 1.5) * h), skip = Math.abs(d) > far;
      for (let c = k; c < Math.min(k + M, nz); c++) for (let b = j; b < Math.min(j + M, ny); b++) for (let a = i; a < Math.min(i + M, nx); a++)
        val[id(a, b, c)] = skip ? d : f(lo[0] + a * h, lo[1] + b * h, lo[2] + c * h);
    }
    const point = (i, j, k) => {
      const o = id(i, j, k); if (at[o] >= 0) return at[o];
      let x = 0, y = 0, z = 0, m = 0;
      for (let e = 0; e < 12; e++) {
        const ax = e >> 2, p = e & 1, q = e >> 1 & 1, a = [0, 0, 0]; a[(ax + 1) % 3] = p; a[(ax + 2) % 3] = q;
        const u = val[id(i + a[0], j + a[1], k + a[2])], b = [...a]; b[ax] = 1; const v = val[id(i + b[0], j + b[1], k + b[2])];
        if (u < 0 !== v < 0) { a[ax] = u / (u - v); x += a[0]; y += a[1]; z += a[2]; m++; }
      }
      x = lo[0] + (i + x / m) * h; y = lo[1] + (j + y / m) * h; z = lo[2] + (k + z / m) * h;
      const X = x, Y = y, Z = z, e = .0012, E = Math.min(h * .22, .004); let gx, gy, gz;
      const slope = e => {
        const a = f(x + e, y - e, z - e), b = f(x - e, y - e, z + e), c = f(x - e, y + e, z - e), d = f(x + e, y + e, z + e);
        gx = (a - b - c + d) / (4 * e); gy = (-a - b + c + d) / (4 * e); gz = (-a + b - c + d) / (4 * e); return (a + b + c + d) / 4;
      };
      for (let r = 0; r < 3; r++) {
        slope(e); const d = f(x, y, z), s = clamp(d / Math.max(gx * gx + gy * gy + gz * gz, .2), -h * .5, h * .5);
        x = clamp(x - gx * s, X - h * .6, X + h * .6); y = clamp(y - gy * s, Y - h * .6, Y + h * .6); z = clamp(z - gz * s, Z - h * .6, Z + h * .6);
      }
      f(x, y, z, info); const hem = y > 1.52 && Math.abs(f.seam()) < .013 || Math.abs(info[3]) < .011 || Math.abs(info[4]) < .009 || Math.abs(info[5]) < .007;
      if (hem) f.spread(y > 1.52 ? .06 : .022); slope(E); f.spread(0); const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
      V.push(x, y, z, gx / l, gy / l, gz / l, info[0], info[1], info[2], info[3], info[4], info[5], info[6]);
      return at[o] = V.length / 13 - 1;
    };
    for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const u = val[id(i, j, k)] < 0;
      for (let ax = 0; ax < 3; ax++) {
        if (u === val[id(i + +(ax === 0), j + +(ax === 1), k + +(ax === 2))] < 0) continue;
        if (holes.length && hidden(lo[0] + i * h, lo[1] + j * h, lo[2] + k * h)) continue;
        const c = [0, 1, 2, 3].map(e => { const o = [i, j, k]; o[(ax + 1) % 3] -= e === 1 || e === 2 ? 1 : 0; o[(ax + 2) % 3] -= e > 1 ? 1 : 0; return point(o[0], o[1], o[2]); });
        const [a, b, d, e] = u ? c : [c[0], c[3], c[2], c[1]], L = (p, q) => (V[p * 13] - V[q * 13]) ** 2 + (V[p * 13 + 1] - V[q * 13 + 1]) ** 2 + (V[p * 13 + 2] - V[q * 13 + 2]) ** 2;
        if (L(a, d) < L(b, e)) I.push(a, b, d, a, d, e); else I.push(a, b, e, b, d, e);
      }
    }
  });
  return { v: new Float32Array(V), idx: new Uint16Array(I) };
}

const made = new Map();
// The meshes of a look, made on first use: fine for the shown figure, coarse for shadow, reflection and herd.
function build(look) {
  const key = [look.body, look.outfit, look.hair].join('/');
  if (!made.has(key)) {
    const f = model(look.body, look.outfit, look.hair), t = performance.now();
    const hand = (s, h) => { const o = .59, z = s * (SHOULDER[2] + o * SA), y = SHOULDER[1] - o * CA; return [[-.085, y - .11, z - .10], [.095, y + .10, z + .10], h]; };
    const foot = (s, h) => { const z = s * (HIP[2] + .86 * SL); return [[-.12, -.03, z - .09], [.25, .135, z + .09], h]; };
    const head = h => [[-.24, 1.345, -.165], [.17, 1.79, .165], h], whole = h => [[-.23, -.04, -.62], [.26, 1.60, .62], h];
    const fine = mesh(f, [whole(.026), head(.0125), hand(-1, .0092), hand(1, .0092), foot(-1, .0125), foot(1, .0125)]);
    const coarse = mesh(f, [whole(.036), head(.024), hand(-1, .020), hand(1, .020)]);
    made.set(key, { key, field: f, fine, coarse, ms: performance.now() - t });
  }
  return made.get(key);
}

const COLORS = {
  skin: { porcelain: 0xf0cdb8, light: 0xe2b394, tan: 0xc68e66, brown: 0x90593a, dark: 0x56341f },
  hair: { black: 0x17130f, brown: 0x44291a, auburn: 0x7c3a1c, blond: 0xc79d5c, grey: 0x9a9ca4, violet: 0x7a5cf0 },
  top: { violet: 0x6d55d8, white: 0xd9dde8, black: 0x20232c, sky: 0x2f8fc4, green: 0x3c8a68, red: 0xb8433f, sand: 0xb9a487 },
  bottom: { black: 0x1d2029, navy: 0x26345c, denim: 0x3d5f92, grey: 0x5b6070, sand: 0x9c8868, violet: 0x4b3a96 },
  shoes: { white: 0xdfe3ec, black: 0x1b1d24, violet: 0x6d55d8, orange: 0xe0703a, brown: 0x5f3f28 },
};
const DEFAULTS = {
  man: { outfit: 'sport', hair: 'short', colors: { skin: 'light', hair: 'brown', top: 'violet', bottom: 'black', shoes: 'white' } },
  woman: { outfit: 'sport', hair: 'ponytail', colors: { skin: 'light', hair: 'brown', top: 'sky', bottom: 'black', shoes: 'white' } },
};

/* ---------- shaders: they use the frame and light of view3d.js ---------- */
const SKIN = `
layout(std140) uniform Bones { vec4 uBone[${2 * BONES.length}]; }; // dual quaternions from the rest pose to now
layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; layout(location=2) in vec3 aB; layout(location=3) in vec4 aS;
void skin(out vec3 p, out vec3 n) {
  int a = int(aB.x) * 2, b = int(aB.y) * 2; float w = aB.z;
  vec4 r = uBone[a] * (1. - w) + uBone[b] * w, d = uBone[a + 1] * (1. - w) + uBone[b + 1] * w; float l = 1. / length(r); r *= l; d *= l;
  p = aP + 2. * cross(r.xyz, cross(r.xyz, aP) + r.w * aP) + 2. * (r.w * d.xyz - d.w * r.xyz + cross(r.xyz, d.xyz));
  n = aN + 2. * cross(r.xyz, cross(r.xyz, aN) + r.w * aN);
}`;
const VS = SKIN + `
uniform int uPass; out vec3 vP, vNor, vL; out vec4 vS; out float vH, vW;
void main() {
  vec3 p, n; skin(p, n); vP = p; vNor = n; vL = aP; vS = aS; vW = aB.x == 1. && aB.y != 0. ? 4. * aB.z * (1. - aB.z) : 0.; vH = dot(p, uN.xyz) - uN.w;
  if (uPass == 1) p -= 2. * vH * uN.xyz;
  gl_Position = (uPass == 2 ? uSP : uVP) * vec4(p, 1.);
}`;
const FS = `
in vec3 vP, vNor, vL; in vec4 vS; in float vH, vW;
uniform int uPass; uniform vec3 uPal[5]; uniform vec4 uCut; // skin, hair, top, bottom, shoes; outfit, woman, glow of the joints, hair style
float on(float d) { float w = max(fwidth(d), 1e-5) * .7; return smoothstep(-w, w, d); }
// a height painted on the surface, as a change of its normal
vec3 bump(vec3 n, float h) {
  vec3 px = dFdx(vP), py = dFdy(vP), a = cross(py, n), b = cross(n, px); float d = dot(px, a);
  return normalize(abs(d) * n - sign(d) * (dFdx(h) * a + dFdy(h) * b));
}
// how much the limbs shade each other; what lies inside a limb belongs to it and is not shaded by it
float shade(vec3 p, vec3 n) {
  float k = 1.;
  for (int i = 0; i < int(uCount.x); i++) {
    vec3 a = uPA[i].xyz, b = uPB[i].xyz - a, d = p - a; d -= b * clamp(dot(d, b) / max(dot(b, b), 1e-6), 0., 1.);
    float l = max(length(d), 1e-4), r = uPA[i].w; k *= 1. - .75 * clamp(dot(-d, n) / l, 0., 1.) * min(r * r / (l * l), 1.) * smoothstep(.75, 1.25, l / r);
  }
  return k;
}
float near(float x, float c, float w) { x = (x - c) / w; return exp(-x * x); }
// the hairline: over the forehead, round the ear, to the nape
float scalp(vec3 h) {
  float z = abs(h.z), brow = h.y - mix(-.055, .078 - 9. * z * z, smoothstep(-.035, .062, h.x)) + .035 * smoothstep(.055, .075, z) * smoothstep(0., .05, h.x);
  float ear = (length(vec3((h.x + .006) * 1.05, h.y + .006, max(.062 - z, 0.) * 2.)) - .032) * .9, k = max(.018 - abs(brow - ear), 0.);
  return min(brow, ear) - k * k / .072;
}
float Px; // size of a pixel on the skin; the same as on() and line(), but safe inside a branch
float fill(float d) { return smoothstep(-.7 * Px, .7 * Px, d); }
float ink(float d, float wide) { return 1. - smoothstep(wide, wide + Px, abs(d)); }
float line(float d, float wide) { float w = max(fwidth(d), 1e-5); return 1. - smoothstep(wide, wide + w, abs(d)); }
void main() {
  if (uPass == 2) return;
  if (uRight.w > 0. && grain(gl_FragCoord.xy) < uRight.w) discard;
  float S = uEye.w; vec3 n = normalize(vNor), eye = uEye.xyz;
  if (uPass == 1) { if (vH < 0.) discard; eye -= 2. * (dot(eye, uN.xyz) - uN.w) * uN.xyz; }
  bool sport = uCut.x < .5, street = uCut.x > .5 && uCut.x < 1.5, winter = uCut.x > 1.5, woman = uCut.y > .5;
  // what this point is made of; the hems are lines, whatever the triangles are
  float top = on(vS.x + .005), bottom = on(vS.y + .004) * (1. - top), shoe = on(vS.z + .003) * (1. - top) * (1. - bottom), hair = max(on(vS.w), on(scalp(vL - vec3(${HEAD.map(x => x.toFixed(3))}))) * step(abs(vL.z), .115) * step(${(HEAD[1] - .075).toFixed(3)}, vL.y)), skin = (1. - top) * (1. - bottom) * (1. - shoe) * (1. - hair);
  top *= 1. - hair; bottom *= 1. - hair; shoe *= 1. - hair;
  vec3 tone = uPal[0] * skin + uPal[1] * hair + uPal[2] * top + uPal[3] * bottom + uPal[4] * shoe;
  float shine = .30 * skin + .55 * hair + .10 * top + .10 * bottom + .35 * shoe, dent = 1.;
  vec3 q = vL; float z = abs(q.z); Px = max(length(fwidth(vL)) * .7, 1e-5);
  vec2 leg = vec2((${HIP[1]} - q.y) * ${CL.toFixed(5)} + (z - ${HIP[2]}) * ${SL.toFixed(5)}, (z - ${HIP[2]}) * ${CL.toFixed(5)} - (${HIP[1]} - q.y) * ${SL.toFixed(5)});
  // folds: rings where the limbs bend, soft pleats where cloth hangs
  vec2 arm = vec2((${SHOULDER[1]} - q.y) * ${CA.toFixed(5)} + (z - ${SHOULDER[2]}) * ${SA.toFixed(5)}, (z - ${SHOULDER[2]}) * ${CA.toFixed(5)} - (${SHOULDER[1]} - q.y) * ${SA.toFixed(5)});
  float loose = sport ? (woman ? .35 : .65) : .75, sleeve = smoothstep(.20, .26, z) * smoothstep(-.002, .02, vS.x), fold = 0.;
  {
    float up = smoothstep(-.002, .02, vS.x), low = smoothstep(0., .02, vS.y) * (1. - smoothstep(-.02, -.004, vS.x)); // they fade out before a hem
    float w = sin(q.x * 31. + q.z * 9.) + .6 * sin(q.z * 47. - q.y * 13.);
    fold += up * (1. - sleeve) * loose * (.0030 * near(q.y, 1.08, .09) * sin(q.y * 95. + w * 1.7) + .0022 * smoothstep(1.25, .95, q.y) * sin(q.z * 52. + q.x * 34. + w + q.y * 12.) + .0016 * near(q.y, 1.36, .06) * sin((q.y + z * .9) * 80. + w));
    fold += sleeve * loose * (.0026 * near(arm.x, .29, .08) * sin(arm.x * 130. + w * 1.6) + .0016 * near(arm.x, .06, .07) * sin(arm.x * 90. - q.x * 40. + w));
    fold += low * (sport && woman ? .25 : 1.) * (.0024 * near(leg.x, .43, .09) * sin(leg.x * 105. + w * 1.8) + .0018 * near(leg.x, .03, .10) * sin(leg.x * 60. + leg.y * 45. + w) + (sport ? 0. : .0026 * smoothstep(.66, .80, leg.x) * sin(leg.x * 120. + w * 1.5)));
    n = bump(n, fold * S);
  }
  if (sport && woman) { float band = on(q.y - .935) * bottom; tone = mix(tone, tone * 1.7 + .012, band); dent *= 1. - .4 * line(q.y - .935, .0009) * bottom; }
  if (street) {
    float front = step(.03, q.x), pocket = max(line(q.y - 1.075, .0009) * step(z, .085), max(line(q.y - .955, .0009) * step(z, .125), line(z - .085 - (1.075 - q.y) * .34, .0009) * step(.955, q.y) * step(q.y, 1.075)));
    dent *= 1. - .5 * pocket * front * (1. - sleeve) * top;
    float cord = on(.0026 - abs(z - .030 - .02 * smoothstep(1.42, 1.28, q.y))) * step(1.30, q.y) * front * (1. - sleeve) * top; tone = mix(tone, vec3(.55), cord);
    float seam = line(abs(q.x - .004) - .0022, .0005) * step(0., leg.y); tone = mix(tone, vec3(.42, .24, .09), .55 * seam * bottom);
  }
  if (winter) {
    float zip = line(z, .0042) * step(0., q.x) * (1. - sleeve) * top; tone = mix(tone, vec3(.05), zip * .8); shine += zip * .5;
    float row = fract((sleeve > .5 ? arm.x : q.y - .03 * z) / .075), quilt = exp(-min(row, 1. - row) * 16.);
    dent *= 1. - .45 * quilt * top; shine += .16 * top;
  }
  // hems: a stitched line, and the shade a garment throws on what is under it
  dent *= 1. - .30 * line(vS.x - .014, .0008) * top - .28 * line(vS.y - .014, .0008) * bottom * (sport && woman ? 0. : 1.);
  dent *= 1. - .55 * (1. - top) * (1. - hair) * exp(-max(-vS.x - .005, 0.) * 130.) * step(-.19, vS.x);
  dent *= 1. - .45 * skin * exp(-max(-vS.y - .004, 0.) * 130.) * step(-.19, vS.y);
  if (sport) {
    float side = (1. - smoothstep(.0085, .0095, abs(q.x - .004))) * step(0., leg.y) * step(.02, leg.x);   // stripe along the leg
    tone = mix(tone, mix(uPal[2], vec3(1.), .15), side * bottom * .85);
    float sock = on(vS.z + .022) * skin; tone = mix(tone, vec3(.62, .65, .70), sock); skin *= 1. - sock; shine *= 1. - .7 * sock;
  }
  float sole = on(-(${ANKLE.toFixed(3)} - leg.x) - (winter ? .057 : .060)) * shoe;
  tone = mix(tone, winter ? vec3(.02) : mix(uPal[4], vec3(.80), .8), sole);
  if (!winter) { // laces and a toe cap
    float up = ${ANKLE.toFixed(3)} - leg.x, lace = on(.017 - abs(leg.y)) * on(q.x - .028) * on(.098 - q.x) * step(-.045, up);
    tone = mix(tone, mix(uPal[4], vec3(.75), .75) , shoe * lace * smoothstep(-.1, .3, sin(q.x * 420. + abs(leg.y) * 90.)));
    dent *= 1. - shoe * (.35 * line(q.x - .128 + leg.y * leg.y * 9., .0010) + .30 * line(abs(leg.y) - .0185, .0008) * on(q.x - .026) * on(.100 - q.x) * step(-.045, up));
  }
  float blush = 0.;
  vec3 h = q - vec3(${HEAD.map(x => x.toFixed(3))});
  float eyes = 0.;
  if (skin > .01 && h.y > -.13 && h.x > .02) { // a calm, simple face
    float az = abs(h.z);
    vec2 e = vec2(az - .0315, h.y - .0035);
    float lid = e.y - (.0084 - e.x * e.x * 25.) , under = -e.y - (.0056 - e.x * e.x * 16.), open = fill(-max(lid, under));
    float iris = fill(.0071 - length(e - vec2(0., .0014))), pupil = fill(.0034 - length(e - vec2(0., .0014))), glint = fill(.0013 - length(vec2(h.z - sign(h.z) * .0315 - .002, e.y - .0030)));
    vec3 ball = mix(vec3(.62, .63, .66), mix(uPal[1], vec3(.10, .07, .05), .6), iris); ball = mix(ball, vec3(.006), pupil); ball = mix(ball, vec3(1.), glint);
    tone = mix(tone, ball * (1. - .45 * smoothstep(-.004, .001, lid)), open); eyes = open;
    float lash = ink(lid - .0004, woman ? .0011 : .0006) * step(abs(e.x), .0184); tone = mix(tone, vec3(.012, .009, .008), lash * .9);
    vec2 b = vec2(az - .034, h.y - .0250 + (az - .034) * (az - .034) * 9. - (az - .034) * (woman ? .10 : .02));
    float brow = fill((woman ? .0021 : .0033) * (1. - .55 * smoothstep(0., .019, b.x)) - abs(b.y)) * step(abs(b.x), .0175);
    tone = mix(tone, uPal[1] * .8, brow * .85);
    float mouth = h.y + .0560 - az * az * 10.;
    vec3 lips = uPal[0] * (woman ? vec3(.80, .42, .42) : vec3(.80, .58, .54));
    float lip = fill((woman ? .0068 : .0052) * (1. - az * az / (.0235 * .0235)) - abs(mouth)) * step(az, .0235);
    tone = mix(tone, lips, lip * (woman ? .75 : .5)); tone *= 1. - .6 * ink(mouth, .0007) * step(az, .0215);
    blush = exp(-dot(vec2(az - .046, h.y + .026), vec2(az - .046, h.y + .026)) * 2600.) * (woman ? .22 : .10);
    tone *= 1. - .35 * ink(length(vec2(az - .0065, (h.y + .0315) * 1.5)) , .0022) * step(.09, h.x);
  }
  tone = mix(tone, tone * vec3(1.12, .78, .74), blush * skin);
  if (hair > .01) { float strand = sin(atan(h.z, -h.x + .02) * 46. + h.y * 60.) * .5 + sin(h.z * 520. + h.x * 90.) * .5; tone *= 1. + .16 * strand * hair; }

  vec3 v = normalize(eye - vP), hv = normalize(v + uSun.xyz);
  float nl = dot(n, uSun.xyz), nv = clamp(dot(n, v), 0., 1.), up = dot(n, uN.xyz) * .5 + .5, lum = uKey.w;
  float ao = (uPass == 1 ? .7 : shade(vP + n * .006, n)) * dent, sh = smoothstep(0., .18, nl);
  if (uPass == 0 && nl > -.1) sh *= shadow(vP + n * .016 * S, .0040, 10);
  vec3 body = uBody.rgb, light = mix(uKey.rgb, vec3(dot(uKey.rgb, vec3(.33))), .45);
  float soft = skin * (1. - eyes);
  vec3 wrap = mix(vec3(max(nl, 0.) * sh), vec3(smoothstep(-.35, 1., nl), smoothstep(-.12, 1., nl), smoothstep(-.08, 1., nl)) * mix(vec3(.45, .22, .18), vec3(1.), sh), soft * .55);
  vec3 c = tone * light * wrap * .21 * mix(1., dent, .6);
  c += tone * mix(body * .16 + .02, vec3(.24, .29, .42), up * up) * ao * .36;
  float hl = max(dot(n, hv), 0.);
  c += light * sh * (pow(hl, 14.) * .035 + pow(hl, 60.) * .035) * shine * mix(vec3(1.), tone * 2., .5 * hair);
  c += light * eyes * pow(hl, 90.) * .2;
  float rim = pow(1. - nv, 3.2), back = .45 + .55 * clamp(-dot(n, normalize(vec3(uSun.x, -.35, uSun.z))) + .35, 0., 1.);
  rim *= 1. - .7 * near(vS.x, -.001, .007) - .7 * near(vS.y, -.001, .006) * (1. - top);
  rim *= 1. - .85 * vW * top;                      // cloth gathers at a raised arm
  rim *= mix(1., mix(.42, 1., smoothstep(.0, .22, dot(tone, vec3(.33)))), bottom);
  rim *= 1. - .65 * skin * smoothstep(.05, .075, h.x) * step(-.13, h.y);
  c += body * rim * back * (.35 + .65 * ao) * (.75 + .25 * (top + bottom)) * lum;
  c += body * (.002 + .004 * ao) * lum;
  c *= mix(1., lum, .0);
  if (uCut.z > 0.) for (int i = 0; i < int(uCount.y); i++) { vec3 d = uJ[i].xyz - vP; c += YELLOW * uJ[i].w * exp(-dot(d, d) / (S * S) * 190.) * .055 * lum * uCut.z; }
  for (int i = 0; i < int(uCount.z); i++) { vec3 d = uC[i].xyz - vP; c += SKYBLUE * uC[i].w * exp(-dot(d, d) / (S * S) * 60.) * .10 * (1. - up) * lum; }
  c = encode(c);
  if (uPass == 1) c = mix(encode(sky(normalize(vP - uEye.xyz))), c, .85 * exp(-vH / (S * .5)));
  o = vec4(mix(c, encode(sky(normalize(vP - uEye.xyz))), uCount.w), 1.);
}`;

window.BodyLooks = { bodies: ['man', 'woman'], outfits: Object.keys(OUTFITS), hairs: HAIRS, colors: COLORS, defaults: DEFAULTS, build, bones: BONES, rest: REST, VS, FS };
})();
