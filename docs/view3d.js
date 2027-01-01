/* echospike: WebGL2 renderer for the Walk mode (many jointed bodies). See the BodyView class at the end for the interface. */
(function () {
'use strict';

const MAX_PARTS = 40, MAX_JOINTS = 40, MAX_CONTACTS = 16, MAX_SPRITES = 520, MAX_SHAPES = 220;
const FOV = 0.56, TAN = Math.tan(FOV / 2), SHADOW = 1536;
const TRAIL_N = 150, TRAIL_LIFE = 3.6, ARROW_LIFE = 1.1, RIPPLE_LIFE = 0.85, PRINT_LIFE = 7, MAX_PRINTS = 90, RAIL_N = 13;
const HOME = 0.52, CHASE = -1.2;                   // camera angle beside the path, and behind the body's right shoulder
const HERD = 7, TER_N = 128, CELL = 0.1;          // other bodies on the floor; heights of rough ground around the body
const LAND_N = 128, LAND = [0.1, 0.25, 0.625, 1.5625, 3.90625, 9.765625], HOLE = 23;  // maps: rings of ground around the body, each 2.5 times coarser; cells from the middle that the finer ring is sure to cover
const REF = 1.4;                                   // body height the constants below were tuned for
const GLYPH_W = 64, GLYPH_H = 88, GLYPHS = '0123456789mkg.';

/* ---------- maths ---------- */
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const ease = (dt, k) => 1 - Math.exp(-dt * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const rotate = (q, v) => {
  const t = cross(q, v), x = 2 * t[0], y = 2 * t[1], z = 2 * t[2], u = cross(q, [x, y, z]);
  return [v[0] + q[3] * x + u[0], v[1] + q[3] * y + u[1], v[2] + q[3] * z + u[2]];
};
const unrotate = (q, v) => rotate([-q[0], -q[1], -q[2], q[3]], v);
const nlerp = (a, b, t) => {
  const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -t : t, k = 1 - t;
  const q = [a[0] * k + b[0] * s, a[1] * k + b[1] * s, a[2] * k + b[2] * s, a[3] * k + b[3] * s];
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
};
const fromY = d => { const q = [d[2], 0, -d[0], 1 + d[1]], l = Math.hypot(...q); return l < 1e-6 ? [1, 0, 0, 0] : q.map(x => x / l); };
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const fromAxes = (x, y, z) => {                    // rotation whose columns are x, y, z
  const w = Math.sqrt(Math.max(0, 1 + x[0] + y[1] + z[2])) / 2;
  if (w > 0.05) return [(y[2] - z[1]) / (4 * w), (z[0] - x[2]) / (4 * w), (x[1] - y[0]) / (4 * w), w];
  const a = Math.sqrt(Math.max(0, 1 + x[0] - y[1] - z[2])) / 2, b = Math.sqrt(Math.max(0, 1 - x[0] + y[1] - z[2])) / 2, c = Math.sqrt(Math.max(0, 1 - x[0] - y[1] + z[2])) / 2;
  return a >= b && a >= c ? [a, (y[0] + x[1]) / (4 * a), (z[0] + x[2]) / (4 * a), w] : b >= c ? [(y[0] + x[1]) / (4 * b), b, (z[1] + y[2]) / (4 * b), w] : [(z[0] + x[2]) / (4 * c), (z[1] + y[2]) / (4 * c), c, w];
};
const mul = (a, b) => {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
};
const view = (e, r, u, f) => [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, e), -dot(u, e), dot(f, e), 1];
const basis = f => { const r = norm(cross(f, Math.abs(f[1]) > 0.999 ? [1, 0, 0] : [0, 1, 0])); return [r, cross(r, f)]; };

/* ---------- colour (linear) ---------- */
const lin = h => [16, 8, 0].map(s => Math.pow((h >> s & 255) / 255, 2.2));
const VIOLET = lin(0xa184ff), YELLOW = lin(0xffcf4a), SKY = lin(0x38c6ff), ORANGE = lin(0xff7a33), WHITE = lin(0xeaf0ff);
const KEY = [3.1, 3.3, 3.9], KEY_FALL = [3.4, 1.4, 0.55];
const fromHue = h => {
  const f = n => { const k = (n + h / 30) % 12; return Math.pow(0.76 - 0.24 * Math.max(-1, Math.min(k - 3, 9 - k, 1)), 2.2); };
  return [f(0), f(8), f(4)];
};

/* ---------- shaders ---------- */
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DShadow;
layout(std140) uniform Frame {
  mat4 uVP, uSP;
  vec4 uEye;      // xyz, body scale
  vec4 uSun;      // direction to the light, fall 0..1
  vec4 uKey;      // light colour, body brightness
  vec4 uBody;     // body light colour, floor light
  vec4 uFocus;    // centre of the lit area, reach of the body
  vec4 uN, uF;    // floor normal + level, floor forward axis + grid offset
  vec4 uCount;    // parts, joints, contacts, fade into the distance
  vec4 uRight, uUp;
  vec4 uMisc;     // shadow blur, shadow reach, fall-off of the light, lift of marks over rough ground
  vec4 uJ[${MAX_JOINTS}];   // xyz, glow
  vec4 uC[${MAX_CONTACTS}]; // xyz, strength
  vec4 uPA[${MAX_PARTS}], uPB[${MAX_PARTS}]; // capsule proxies: end + radius, end
};
`;
const LIGHT = `
uniform sampler2DShadow uShadow;
out vec4 o;
const vec3 YELLOW = vec3(${YELLOW}), SKYBLUE = vec3(${SKY}), ORANGE = vec3(${ORANGE});
float grain(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }
vec3 encode(vec3 c) {
  c = c * (1. + c * .12) / (1. + c * .62);
  return pow(c, vec3(1. / 2.2)) + (grain(gl_FragCoord.xy + 17.) - .5) / 255.;
}
vec3 sky(vec3 d) {
  float h = exp(-abs(d.y) * 5.);
  vec3 c = mix(vec3(.0009, .0015, .0033), vec3(.0026, .0040, .0082), h);
  return mix(c, c * vec3(2.1, 1.05, .75), uSun.w * .6);
}
float shadow(vec3 p, float radius, int n) {
  vec3 s = (uSP * vec4(p, 1.)).xyz * .5 + .5;
  if (any(greaterThan(abs(s - .5), vec3(.498)))) return 1.;
  float a = grain(gl_FragCoord.xy) * 6.2832, sum = 0.;
  for (int i = 0; i < n; i++) {
    float r = sqrt((float(i) + .5) / float(n)), t = a + float(i) * 2.39996;
    sum += texture(uShadow, vec3(s.xy + vec2(cos(t), sin(t)) * r * radius * uMisc.x, s.z));
  }
  return sum / float(n);
}
float occlusion(vec3 p, vec3 n) {
  float k = 1.;
  for (int i = 0; i < int(uCount.x); i++) {
    vec3 a = uPA[i].xyz, b = uPB[i].xyz - a, d = p - a;
    d -= b * clamp(dot(d, b) / max(dot(b, b), 1e-6), 0., 1.);
    float l = max(length(d), 1e-4), r = uPA[i].w;
    k *= 1. - .8 * clamp(dot(-d, n) / l, 0., 1.) * min(r * r / (l * l), 1.);
  }
  return k;
}
`;
const BODY_VS = HEAD + `
layout(location=0) in vec3 aN; layout(location=1) in vec3 aC;
layout(location=2) in vec4 iPos; layout(location=3) in vec4 iQuat; layout(location=4) in vec4 iCore; layout(location=5) in vec4 iMat;
uniform int uPass; // 0 colour, 1 mirrored, 2 shadow
out vec3 vP, vNor, vL; out float vH; flat out vec4 vM; flat out vec3 vE; flat out int vKind; flat out float vR;
vec3 rot(vec4 q, vec3 v) { vec3 t = 2. * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
void main() {
  vec3 core = iCore.xyz, a = aN; float r = iPos.w * (1. + iMat.z * aC.y);
  if (iMat.z != 0.) { // round cone: the tangent circle moves off the equator, so the normals stay exact
    core.xz *= 1. + iMat.z * aC.y;
    float t0 = asin(clamp(-iPos.w * iMat.z / max(core.y, 1e-4), -.95, .95)), t = asin(clamp(aN.y, -1., 1.));
    t = t0 + t * (1. - aC.y * t0 / 1.5707963);
    a = vec3(aN.x, 0., aN.z) / max(length(aN.xz), 1e-5) * cos(t) + vec3(0., sin(t), 0.);
  }
  vec3 l = a * r + aC * core, p = iPos.xyz + rot(iQuat, l), n = rot(iQuat, iCore.w == 9. && iMat.w > .5 && iMat.w < 1.5 ? normalize(vec3(a.x, aC.y * (iMat.w - 1.), a.z)) : a); // the links of a strap join smoothly
  vP = p; vNor = n; vL = l; vM = iMat; vE = iCore.xyz + iPos.w; vKind = int(iCore.w); vR = iPos.w; vH = dot(p, uN.xyz) - uN.w;
  if (uPass == 1) p -= 2. * vH * uN.xyz;
  gl_Position = (uPass == 2 ? uSP : uVP) * vec4(p, 1.);
}`;
const BODY_FS = HEAD + LIGHT + `
in vec3 vP, vNor, vL; in float vH; flat in vec4 vM; flat in vec3 vE; flat in int vKind; flat in float vR;
uniform int uPass; uniform sampler2D uGlyph;
// how near a point of a box is to an edge of the box
float edge(float width) {
  vec3 q = vE - abs(vL); float a = min(q.x, min(q.y, q.z)), d = q.x + q.y + q.z - a - max(q.x, max(q.y, q.z)), px = max(fwidth(d), 1e-5), w = max(width, px * .8);
  return 1. - smoothstep(w, w + px * 1.2, max(d - vR * .55, 0.));
}
// the load in kg on a pack, one glyph in four bits
float label(vec2 p, float room, float tall) {
  int text = int(vM.y), n = 0;
  for (int i = 0; i < 6; i++) if (((text >> (4 * i)) & 15) != 15) n++;
  float w = min(room * 2. / float(n), tall / 2.1), h = w * 2.1; // the glyphs stand closer than their cells
  vec2 g = vec2(p.x / w + float(n) * .5, .5 - p.y / h), dx = dFdx(g), dy = dFdy(g);
  int i = int(floor(g.x));
  if (i < 0 || i >= n || g.y < 0. || g.y > 1.) return 0.;
  vec2 s = vec2(1. / ${GLYPHS.length}., 1.);
  return textureGrad(uGlyph, vec2(float((text >> (4 * i)) & 15) + .5 + (fract(g.x) - .5) * .66, g.y) * s, dx * s * .66, dy * s * .66).r;
}
void main() {
  if (vKind > 9 && vM.w > .5 && (uPass > 0 || (int(gl_FragCoord.x) + int(gl_FragCoord.y)) % 2 == 0)) discard; // a preview
  if (uPass == 2) return;
  if (uRight.w > 0. && grain(gl_FragCoord.xy) < uRight.w) discard;   // a herd member in front of the main body turns into a veil
  float S = uEye.w;
  vec3 n = normalize(vNor), eye = uEye.xyz;
  if (uPass == 1) { if (vH < 0.) discard; eye -= 2. * (dot(eye, uN.xyz) - uN.w) * uN.xyz; }
  vec3 v = normalize(eye - vP), h = normalize(v + uSun.xyz);
  float nl = dot(n, uSun.xyz), nv = clamp(dot(n, v), 0., 1.), up = dot(n, uN.xyz) * .5 + .5;
  float ao = uPass == 1 ? .7 : occlusion(vP + n * .002, n);
  float sh = smoothstep(0., .22, nl), lum = uKey.w;
  if (uPass == 0 && sh > 0.) sh *= shadow(vP + n * .012 * S, .0035, 10);
  float key = max(nl, 0.) * sh;
  vec3 body = uBody.rgb, base = mix(vec3(.030, .034, .048), body * .09, .12) * vM.x;
  bool bead = vKind == 4;
  int coat = int(vM.w + .5);
  float mark = 0.;
  if (coat == 1) mark = smoothstep(.1, .5, sin(vL.y / S * 75.)) * smoothstep(.5, .8, up) * 1.9; // stripes over the back
  if (coat == 2) base *= mix(2.3, .62, smoothstep(.25, .68, up));                            // dark saddle, pale belly
  if (coat == 3) mark = exp(-pow(vL.y / (vE.x * .22), 2.)) * .8;                              // one ring per segment
  if (coat == 4) mark = (1. - smoothstep(.05, .09, abs(vL.z) / vE.z)) * step(0., vL.x) * smoothstep(.95, .35, abs(vL.y + .1 * vE.y) / vE.y) * 1.6; // seam on the chest
  float skin = 1. - .75 * min(mark, 1.);
  base *= skin;
  if (bead) base *= .4;
  // matte skin: key, cool sky, violet bounce, broad highlight
  vec3 c = base * uKey.rgb * key;
  c += base * mix(body * .16, vec3(.24, .31, .50), up * up) * ao;
  c += uKey.rgb * sh * skin * (pow(max(dot(n, h), 0.), 18.) * .026 + pow(max(dot(n, h), 0.), 90.) * .012);
  // rim: strongest away from the key light
  float rim = pow(1. - nv, 3.4), back = .45 + .55 * clamp(-dot(n, normalize(vec3(uSun.x, -.35, uSun.z))) + .35, 0., 1.);
  c += body * rim * back * (.35 + .65 * ao) * 1.35 * lum;
  c += body * (.002 + .007 * ao) * lum;
  c += body * mark * .11 * lum;
  if (vKind == 6) c = mix(vec3(.004), body, .04) + uKey.rgb * sh * pow(max(dot(n, h), 0.), 40.) * .10; // wet nose, claws
  if (vKind == 8) c = mix(SKYBLUE, vec3(1.), .12) * (.07 + .24 * abs(nl)) * (.6 + .4 * sh);              // cloth of the record flag
  if (vKind == 9) { // the pack and its straps: cloth with a light seam, and the weight on the faces one looks at
    if (vM.w > 1.5) c *= .42;
    else if (vM.w > .5) c = vM.x < .8 ? c * .8 : c * 1.15 + body * .10 * lum; // plain webbing over the clothes of a look
    else {
      vec3 q = vE - abs(vL);
      float lid = vL.y - vE.y * .48, py = max(fwidth(vL.y), 1e-5), thin = max(.0022 * S, py * .7), side = step(q.y, min(q.x, q.z) - 1e-4);
      float seam = (1. - side) * (1. - smoothstep(thin, thin + py, abs(lid)));
      c = c * mix(.62, .85, max(side, smoothstep(-py, py, lid))) + body * seam * .34 * lum;
      if (int(vM.y) != 0xffffff) {
        q = abs(vL) / vE; bool back = q.x > max(q.y, q.z), top = q.y > max(q.x, q.z);
        vec2 p = back ? vec2(-sign(vL.x) * vL.z, vL.y) : top ? vec2(vL.z, vL.x) : vec2(sign(vL.z) * vL.x, vL.y), room = back ? vE.zy : top ? vE.zx : vE.xy;
        if (!top) p.y += room.y * .22;
        if (!back || vL.x < 0.) c = mix(c, mix(body, vec3(1.), .8) * .85 * lum, label(p, room.x * .5, room.y * (top ? .8 : .66)));
      }
    }
  }
  if (vKind > 9) { // obstacles: dark, with a warm outline that shows them early
    c = mix(vec3(dot(c, vec3(.3, .5, .2))), c, .35) * vec3(.50, .46, .46);
    float line = 0., wide = .006 * S, hit = vM.y;
    if (vKind == 11) { float d = abs(abs(vL.y) - vE.y + vR * 1.05); line = 1. - smoothstep(wide, wide + max(fwidth(d), 1e-5) * 1.2, d); c *= .85 + .15 * sin(atan(vL.z, vL.x) * 9. + sin(vL.y * 40.)); }
    else if (vKind != 12) line = edge(wide);
    if (vKind == 13) { // crate: planks and a brace
      vec3 q = vE - abs(vL); vec2 p = q.x < min(q.y, q.z) ? vL.zy / vE.zy : q.y < q.z ? vL.xz / vE.xz : vL.xy / vE.xy;
      float px = max(fwidth(p.x) + fwidth(p.y), 1e-4), gap = abs(fract(p.y * 2. + .5) - .5) * .5, brace = abs(abs(p.x - p.y) - .16);
      c *= 1. - .55 * (1. - smoothstep(.02, .02 + px, gap));
      line = max(line, .30 * (1. - smoothstep(.015, .015 + px, brace)));
    }
    c += ORANGE * (line * .80 + pow(1. - nv, 2.6) * (vKind == 11 || vKind == 12 ? .70 : .06) + hit * .11) * min(vM.x, 1.) * lum;
    float far = smoothstep(6., 10.5, distance(vP, uFocus.xyz) / S);
    c = mix(c, sky(normalize(vP - uEye.xyz)), far);
  }
  if (vKind == 7) c = mix(body, vec3(1.), .5) * (.35 + .95 * smoothstep(.1, .8, nv)) * lum;             // eyes
  // light from the working joints and from the feet
  for (int i = 0; i < int(uCount.y); i++) {
    vec3 d = uJ[i].xyz - vP; float l2 = dot(d, d) / (S * S);
    c += YELLOW * uJ[i].w * exp(-l2 * 150.) * .11 * lum;
  }
  for (int i = 0; i < int(uCount.z); i++) {
    vec3 d = uC[i].xyz - vP; float l2 = dot(d, d) / (S * S);
    c += SKYBLUE * uC[i].w * exp(-l2 * 60.) * .16 * (1. - up) * lum;
  }
  if (bead) { // joint pin: a dark cap with a ring of light that follows the load
    float g = vM.y, z = abs(normalize(vL - vec3(0., 0., sign(vL.z)) * min(abs(vL.z), vE.z - vE.x)).z), w = fwidth(z);
    float ring = smoothstep(.70 - w, .70 + w, z) * (1. - smoothstep(.86 - w, .86 + w, z));
    vec3 idle = body * .10, hot = YELLOW * (.25 + 1.15 * g) + vec3(.5, .42, .28) * g * g * .5;
    c += mix(idle, hot, smoothstep(.02, .2, g)) * (ring + .22 * g * smoothstep(.2, 1., z)) * lum;
  }
  if (vKind == 2) { // visor: tells which way the creature faces
    vec3 q = normalize(vL);
    vec2 a = vec2(abs(atan(q.z, q.x)), asin(clamp(q.y, -1., 1.)) - .08);
    float e = length(vec2(max(a.x - .62, 0.), a.y)) - .075, w = max(fwidth(e), 1e-4);
    c = mix(c, mix(body, vec3(1.), .45) * (1.05 - .45 * a.x) * lum, 1. - smoothstep(-w, w, e));
    c += body * .10 * exp(-max(e, 0.) * 9.) * lum;
  }
  c = encode(c);
  if (uPass == 1) c = mix(encode(sky(normalize(vP - uEye.xyz))), c, .85 * exp(-vH / (S * .5)));
  o = vec4(mix(c, encode(sky(normalize(vP - uEye.xyz))), uCount.w), 1.);
}`;
const FLOOR_VS = HEAD + `
uniform highp sampler2D uHeight; uniform vec3 uGround; // rough or not, first cell
out vec2 vG; out vec3 vP, vNorm;
float bump(ivec2 c) { return texelFetch(uHeight, ((c % ${TER_N}) + ${TER_N}) % ${TER_N}, 0).r; }
void main() {
  vec3 side = cross(uF.xyz, uN.xyz), c = uFocus.xyz - uN.xyz * (dot(uFocus.xyz, uN.xyz) - uN.w);
  vNorm = uN.xyz;
  if (uGround.x < .5) {
    vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
    vP = c + (uF.xyz * q.x + side * q.y) * 40. * uEye.w;
    vG = vec2(dot(vP, uF.xyz) + uF.w, dot(vP, side));
  } else { // a mesh of heights near the body; its rim is stretched to the horizon
    int k = gl_VertexID % 6, n = gl_VertexID / 6;
    ivec2 a = ivec2(n % ${TER_N - 1}, n / ${TER_N - 1}) + ivec2(k == 1 || k == 3 || k == 4, k == 2 || k == 4 || k == 5), g = ivec2(uGround.yz) + a;
    vec2 w = vec2(g) * ${CELL};
    float keep = 1. - smoothstep(4.2, 5.8, distance(w, uFocus.xz));
    float h = bump(g) * keep;
    vNorm = normalize(uN.xyz + vec3(bump(g - ivec2(1, 0)) - bump(g + ivec2(1, 0)), 0., bump(g - ivec2(0, 1)) - bump(g + ivec2(0, 1))) / ${2 * CELL} * keep);
    w += vec2(a.x == 0 ? -60. : a.x == ${TER_N - 1} ? 60. : 0., a.y == 0 ? -60. : a.y == ${TER_N - 1} ? 60. : 0.);
    vP = vec3(w.x, (uN.w - w.x * uN.x) / uN.y, w.y);
    vG = vec2(dot(vP, uF.xyz) + uF.w, dot(vP, side));
    vP.y += h;
  }
  gl_Position = uVP * vec4(vP, 1.);
}`;
const FLOOR_FS = HEAD + LIGHT + `
uniform sampler2D uGlyph; uniform vec4 uRail; // ruler: place across the path, reading side, strength, digit width
uniform vec3 uGround;
in vec2 vG; in vec3 vP, vNorm;
float line(float x, float width) {
  float w = max(fwidth(x), 1e-5), d = max(width, w * .7);
  float l = 1. - smoothstep(d - w * .7, d + w * .7, abs(fract(x + .5) - .5) * 2.);
  return mix(l * width / d, width, clamp(w * 3. - 1., 0., 1.));
}
float grid(vec2 p, float width) { float a = line(p.x, width), b = line(p.y, width); return a + b - a * b; }
// a ruler beside the path: a tick every 10 cm, a longer one with a number every metre, painted long like road marks
float ruler(vec2 g, vec2 dx, vec2 dy) {
  float a = uRail.y, w = uRail.w, y = (g.y - uRail.x) * a, px = max(length(vec2(dx.x, dy.x)), 1e-5), py = max(length(vec2(dx.y, dy.y)), 1e-5);
  if (y < -.1 * w || y > 6. * w || g.x < -.5) return 0.;
  float edge = max(.035 * w, py * .7), k = 1. - smoothstep(edge, edge + py, abs(y));
  float x10 = abs(fract(g.x * 10. + .5) - .5) * .1, x1 = abs(fract(g.x + .5) - .5), t = max(.03 * w, px * .6);
  k *= step(-.02, g.x);
  k = max(k * .7, (1. - smoothstep(t, t + px, x10)) * step(0., y) * step(y, .45 * w) * .5 * (1. - smoothstep(.01, .03, px)) * step(-.02, g.x));
  k = max(k, (1. - smoothstep(t, t + px, x1)) * step(0., y) * step(y, 1.3 * w));
  float n = floor(g.x + .5), v = (y - 1.9 * w) / (3.4 * w), digits = n < 9.5 ? 1. : n < 99.5 ? 2. : 3.;
  float u = (g.x - n) * a / w + (digits + 1.) * .5, slot = floor(u);
  if (v > 0. && v < 1. && slot >= 0. && slot <= digits) {
    float id = slot > digits - .5 ? 10. : mod(floor(n / pow(10., digits - 1. - slot) + .001), 10.);
    vec2 s = vec2(a / w / ${GLYPHS.length}., a / (3.4 * w));
    k = max(k, textureGrad(uGlyph, vec2((id + clamp(fract(u), .02, .98)) / ${GLYPHS.length}., v), dx * s, dy * s).r * 1.15);
  }
  return k;
}
void main() {
  float S = uEye.w;
  vec3 toEye = uEye.xyz - vP, v = normalize(toEye), foot = uFocus.xyz - uN.xyz * (dot(uFocus.xyz, uN.xyz) - uN.w);
  vec3 n = normalize(vNorm);
  float d = length(vP - foot) / S;
  vec3 back = sky(-v);
  float fog = smoothstep(1.8, 10., d);
  float pool = exp(-d * d * uMisc.z), sh = 1., ao = 1.;
  if (d < uMisc.y) {
    if (d < uFocus.w) ao = mix(occlusion(vP, n), 1., smoothstep(uFocus.w * .75, uFocus.w, d));
    // the penumbra widens with the distance to whatever throws it
    float near = 1e3;
    for (int i = 0; i < int(uCount.z); i++) near = min(near, distance(vP, uC[i].xyz) / S);
    sh = shadow(vP + n * (uGround.x > .5 ? .012 : .004) * S, mix(.0035, .02, clamp(min(near, d) * 1.1, 0., 1.)), 18);
  }
  float k = max(dot(n, uSun.xyz), 0.), relief = k / max(dot(uN.xyz, uSun.xyz), .1);
  relief *= relief; k *= relief;
  vec3 c = vec3(.0011, .0018, .0036) + vec3(.0036, .0046, .0072) * uKey.rgb * uBody.w * k * pool * mix(.06, 1., sh);
  c += uBody.rgb * .007 * exp(-d * d * 1.6) * uKey.w;
  c *= mix(.32, 1., ao);
  float lit = (.35 + .65 * sh) * mix(.5, 1., ao) * relief;
  float far = exp(-d * .30);
  c += vec3(.012, .019, .032) * grid(vG * 2., .006) * far * .55 * lit;
  c += vec3(.024, .038, .064) * grid(vG, .008) * far * lit;
  c += vec3(.026, .042, .072) * line(vG.x / 5., .0025) * exp(-d * .16) * lit;
  float w = fwidth(vG.x), start = 1. - smoothstep(.007 - w * .6, .007 + w, abs(vG.x));
  c += uBody.rgb * start * .30 * exp(-abs(vG.y) * 1.6 / S) * lit;
  c += vec3(.20, .26, .40) * ruler(vG, dFdx(vG), dFdy(vG)) * uRail.z * exp(-d * .30) * (.35 + .65 * lit);
  for (int i = 0; i < int(uCount.z); i++) {
    vec3 q = uC[i].xyz - vP; c += SKYBLUE * uC[i].w * exp(-dot(q, q) / (S * S) * 55.) * .045 * uKey.w;
  }
  c = mix(c, back, fog);
  float mirror = (.10 + .5 * pow(1. - max(dot(v, uN.xyz), 0.), 4.)) * (1. - fog) * step(uGround.x, .5);
  o = vec4(encode(c), 1.) * (1. - mirror);
}`;
// A generated map: rings of heights around the body. Towards its rim each ring takes on the very triangles of the next, so no edge shows.
const LAND_VS = HEAD + `
uniform highp sampler2D uHeight; uniform ivec2 uAt[${LAND.length}];
out vec3 vP, vNorm; out float vBend;
const float C[${LAND.length}] = float[](${LAND.map(x => x.toFixed(6)).join()});
float tall(int l, ivec2 g) { return texelFetch(uHeight, (g & ${LAND_N - 1}) + ivec2(0, l * ${LAND_N}), 0).r; }
vec3 slope(int l, ivec2 g) { // over nine heights, or a steep edge across the grid would look like teeth
  float a = tall(l, g + ivec2(-1, -1)), b = tall(l, g + ivec2(1, -1)), c = tall(l, g + ivec2(-1, 1)), d = tall(l, g + ivec2(1, 1));
  return vec3(a + c - b - d + 2. * (tall(l, g - ivec2(1, 0)) - tall(l, g + ivec2(1, 0))), 8. * C[l], a + b - c - d + 2. * (tall(l, g - ivec2(0, 1)) - tall(l, g + ivec2(0, 1)))) / (8. * C[l]);
}
void main() {
  int l = gl_InstanceID; ivec2 a = ivec2(gl_VertexID % ${LAND_N - 2}, gl_VertexID / ${LAND_N - 2}) + 1, g = uAt[l] + a;
  vec2 w = vec2(g) * C[l], from = abs(vec2(a) - ${((LAND_N - 1) / 2).toFixed(1)}) / ${((LAND_N - 3) / 2).toFixed(1)};
  float h = tall(l, g), t = smoothstep(.62, .9, max(from.x, from.y)); vec3 n = slope(l, g);
  vBend = (tall(l, g - ivec2(1, 0)) + tall(l, g + ivec2(1, 0)) + tall(l, g - ivec2(0, 1)) + tall(l, g + ivec2(0, 1)) - 4. * h) / C[l];
  if (l < ${LAND.length - 1} && t > 0.) {
    vec2 q = w / C[l + 1]; ivec2 k = ivec2(floor(q)), i = k + ivec2(1, 0), j = k + ivec2(0, 1); q -= vec2(k);
    if (q.x + q.y > 1.) { k += 1; q = 1. - q.yx; }   // the other half of the square
    h = mix(h, tall(l + 1, k) * (1. - q.x - q.y) + tall(l + 1, i) * q.x + tall(l + 1, j) * q.y, t);
    n = mix(n, slope(l + 1, k) * (1. - q.x - q.y) + slope(l + 1, i) * q.x + slope(l + 1, j) * q.y, t);
  }
  vP = vec3(w.x, h, w.y); vNorm = n; vBend *= 1. - t;
  gl_Position = uVP * vec4(vP, 1.);
}`;
// uLand: 1 on a map, mean slope along x, one over the usual height of its hills, 1 for the mountain
const GLOW = `
uniform vec4 uLand;
vec3 dusk(float y) { return vec3(.0040, .0058, .0118) + vec3(.0200, .0255, .0430) * exp(-max(y, 0.) * 4.5) * exp(min(y, 0.) * 5.); } // the light behind the hills
`;
const LAND_FS = HEAD + LIGHT + GLOW + `
in vec3 vP, vNorm; in float vBend;
// a height line as wide on the screen on every slope; fades out where the lines come too close
float contour(float step, float wide) {
  float x = vP.y / step, px = max(fwidth(x), 1e-6);
  return (1. - smoothstep(wide * .5 - .5, wide * .5 + .8, abs(fract(x + .5) - .5) / px)) * (1. - smoothstep(.10, .30, px));
}
float line(float x) { float w = max(fwidth(x), 1e-5); return (1. - smoothstep(0., 1.3 * w, abs(fract(x + .5) - .5))) * (1. - smoothstep(.1, .3, w)); }
void main() {
  float S = uEye.w; vec3 toEye = uEye.xyz - vP, n = normalize(vNorm), foot = uFocus.xyz - uN.xyz * (dot(uFocus.xyz, uN.xyz) - uN.w);
  float far = length(toEye), d = length(vP - foot) / S, sh = 1., ao = 1.;
  if (d < uMisc.y) {
    if (d < uFocus.w) ao = mix(occlusion(vP, n), 1., smoothstep(uFocus.w * .75, uFocus.w, d));
    float near = 1e3;
    for (int i = 0; i < int(uCount.z); i++) near = min(near, distance(vP, uC[i].xyz) / S);
    sh = mix(shadow(vP + n * .012 * S, mix(.0035, .02, clamp(min(near, d) * 1.1, 0., 1.)), 18), 1., smoothstep(uMisc.y * .8, uMisc.y, d));
  }
  // what the ground is made of: blue in the low places, paler on the heights, warm bare rock where it is steep
  float steep = smoothstep(.06, .30, 1. - n.y), high = clamp((vP.y - uLand.y * vP.x) * uLand.z * .5 + .5, 0., 1.);
  vec3 ground = mix(mix(vec3(.50, .78, 1.10), vec3(1.14, 1.12, 1.16), high), vec3(1.10, .94, 1.04), steep);
  // a low sun from the side of the lamp, so that every slope is either lit or in the shade
  float sun = max(dot(n, vec3(-.600, .410, .687)), 0.), hollow = clamp(1. - vBend * .5, .45, 1.5), flatness = 1. - smoothstep(.0004, .004, 1. - n.y);
  vec3 c = ground * hollow * (vec3(.0026, .0040, .0084) * (.55 + .45 * n.y) + vec3(.0810, .0850, .1010) * sun * sqrt(sun) * mix(.25, 1., sh));
  c += uKey.rgb * uBody.w * ground * vec3(.0036, .0046, .0072) * max(dot(n, uSun.xyz), 0.) * exp(-d * d * uMisc.z) * sh;
  c += uBody.rgb * .007 * exp(-d * d * 1.6) * uKey.w;
  c *= mix(.32, 1., ao);
  // height lines: quiet ones every 25 cm, a brighter one each metre, next to none at the feet
  float away = smoothstep(.9, 3.2, d) * (1. - flatness) * mix(.55, 1., min(sun * 2., 1.));
  c += vec3(.016, .021, .031) * (contour(.25, .6) * .30 * exp(-far * .05) + contour(1., 1.1) * 1.6 * exp(-far * .014)) * away;
  c += vec3(.007, .010, .017) * (line(vP.x) + line(vP.z)) * exp(-d * .5) * (.35 + .65 * sh);
  for (int i = 0; i < int(uCount.z); i++) { vec3 q = uC[i].xyz - vP; c += SKYBLUE * uC[i].w * exp(-dot(q, q) / (S * S) * 55.) * .045 * uKey.w; }
  vec2 aim = -toEye.xz / max(length(toEye.xz), 1e-4);
  c = mix(c, dusk(uLand.w > .5 ? .03 : -toEye.y / far), 1. - exp(-pow(far / 95., 1.25)));
  o = vec4(encode(c), 1.);
}`;
const SKY_VS = HEAD + `
uniform vec2 uTan; out vec3 vD;
void main() {
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4. - 1.;
  vD = cross(uUp.xyz, uRight.xyz) + uRight.xyz * q.x * uTan.x + uUp.xyz * q.y * uTan.y;
  gl_Position = vec4(q, 0., 1.);
}`;
const SKY_FS = HEAD + LIGHT + GLOW + `in vec3 vD;
float dice(vec2 p) { vec3 q = fract(p.xyx * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) { vec2 i = floor(p), f = p - i; f = f * f * (3. - 2. * f); return mix(mix(dice(i), dice(i + vec2(1, 0)), f.x), mix(dice(i + vec2(0, 1)), dice(i + 1.), f.x), f.y); }
float crest(vec2 p) { float h = 0., a = .5; for (int i = 0; i < 5; i++) { h += a * (1. - abs(2. * noise(p) - 1.)); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.3; a *= .5; } return h; }
// Two far ranges stand on the mean slope of the map, the highest where it goes up. Never reached, only drawn.
vec3 ranges(vec3 d, vec3 c) {
  float flatly = max(length(d.xz), 1e-4), e = d.y / flatly, px = fwidth(e) * 1.2, way = uLand.y < 0. ? -1. : 1., up = .5 + .5 * d.x / flatly * way, base = uLand.y * d.x / flatly;
  if (e > base + .24 || e < base - .1) return c;
  float az = atan(d.z, d.x * way); // its seam lies downhill, where the land stays open
  for (int i = 0; i < 2; i++) {
    float k = float(i), size = mix(.155, .085, k) * smoothstep(.02, .45, up), top = base + size * (crest(vec2(az * mix(2.3, 3.7, k) + 20. * k, 4.5)) * 2. - .8), on = smoothstep(-px, px, top - e);
    if (on <= 0. || size <= 0.) continue;
    float below = (top - e) / size; vec2 p = vec2(az * mix(5., 7., k) + below * .35, below * .8 + 30. * k);
    float lit = smoothstep(-.09, .11, crest(p) - crest(p + vec2(-.06, -.035))), snow = smoothstep(.62, .2, below + .35 * crest(p * 1.7));
    vec3 rock = mix(vec3(.0050, .0068, .0125), vec3(.0210, .0235, .0340), lit) * (1. + .9 * snow * lit);
    c = mix(c, mix(rock, dusk(.02), clamp(mix(.38, .14, k) + below * .55, 0., 1.)), on);
  }
  return c;
}
void main() { vec3 d = normalize(vD); o = vec4(encode(uLand.x < .5 ? sky(d) : uLand.w > .5 ? ranges(d, dusk(d.y / max(length(d.xz), .01) - max(uLand.y * d.x, 0.))) : dusk(d.y)), 1.); }`;
const SPRITE_VS = HEAD + `
layout(location=0) in vec4 iPos; layout(location=1) in vec4 iCol; layout(location=2) in vec4 iKind; // kind, ring radius, heading, width / length
layout(location=3) in vec2 iLean; // slope of the ground along x and z
out vec2 vQ; flat out vec4 vC; flat out vec2 vK;
void main() {
  vQ = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.; vC = iCol; vK = iKind.xy;
  vec3 p = iPos.xyz, f = uF.xyz, up = uN.xyz, s = cross(f, up);
  if (iLean != vec2(0.)) { up = normalize(up - vec3(iLean.x, 0., iLean.y)); s = normalize(cross(f, up)); f = cross(up, s); }
  if (iKind.x < .5) p += (uRight.xyz * vQ.x + uUp.xyz * vQ.y) * iPos.w + normalize(uEye.xyz - p) * .12 * uEye.w;
  else if (iKind.x > 2.5) p += (vQ.x * (f * cos(iKind.z) + s * sin(iKind.z)) + vQ.y * iKind.w * (s * cos(iKind.z) - f * sin(iKind.z))) * iPos.w + up * .002;
  else p += (f * vQ.x + s * vQ.y) * iPos.w + up * .003;
  if (iKind.x > .5) p += normalize(uEye.xyz - p) * uMisc.w;
  gl_Position = uVP * vec4(p, 1.);
}`;
const SPRITE_FS = HEAD + `
in vec2 vQ; flat in vec4 vC; flat in vec2 vK; out vec4 o;
void main() {
  float r = length(vQ), a;
  if (r > 1.) discard;
  if (vK.x > 3.5) { o = vec4(0., 0., 0., (1. - r * r) * (1. - r * r) * vC.a); return; } // soft shade under a distant body
  if (vK.x < 1.5 && vK.x > .5) { // ripple: thin leading ring with a soft wake
    float t = vK.y, w = max(fwidth(r), .012), e = r - t;
    a = exp(-e * e / (w * w * 3.)) + (e < 0. ? .30 * exp(e * 9.) : 0.) * smoothstep(0., .2, r);
  } else if (vK.x > 2.5) a = (1. - smoothstep(.45, 1., r)) * .55 + .45 * smoothstep(.5, .8, r) * (1. - smoothstep(.8, 1., r)); // footprint
  else { float k = 1. - r * r; a = k * k * k; }
  a = clamp(a * vC.a + (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5) / 255., 0., 1.);
  o = vec4(vC.rgb * a, 0.);
}`;
const TRAIL_VS = HEAD + `
layout(location=0) in vec4 aP; layout(location=1) in float aA; out float vS, vA;
void main() { vS = aP.w; vA = aA; gl_Position = uVP * vec4(aP.xyz, 1.); }`;
const TRAIL_FS = HEAD + `
in float vS, vA; uniform vec3 uCol; out vec4 o;
void main() {
  float s = abs(vS), w = fwidth(vS), core = 1. - smoothstep(.16 - w, .16 + w, s), g = (1. - s) * (1. - s);
  o = vec4((mix(uCol, vec3(1.), .25 * vA) * core * .75 + uCol * g * .22) * vA, 0.);
}`;
const ARROW_VS = HEAD + `
layout(location=0) in vec4 aP; // radius x, along, radius z, slope
uniform vec4 uTip, uDir; out vec3 vN, vP; out float vT;
void main() {
  vec3 f = uDir.xyz, r = normalize(cross(f, abs(f.y) > .9 ? vec3(1, 0, 0) : vec3(0, 1, 0))), u = cross(r, f);
  float head = .085 * uEye.w, len = uDir.w, y = aP.y > .5 ? -(aP.y - 1.) * head : -mix(len, head * .98, aP.y * 2.);
  vP = uTip.xyz + (r * aP.x + u * aP.z) * uEye.w + f * y;
  vN = normalize(r * aP.x + u * aP.z + 1e-6) + f * aP.w; vT = -y / len;
  gl_Position = uVP * vec4(vP, 1.);
}`;
const ARROW_FS = HEAD + `
in vec3 vN, vP; in float vT; uniform vec4 uTip; out vec4 o;
void main() {
  float nv = clamp(dot(normalize(vN), normalize(uEye.xyz - vP)), 0., 1.);
  float a = uTip.w * (1. - smoothstep(.35, 1., vT));
  o = vec4(vec3(.88, .92, 1.) * (.82 + .18 * nv), 1.) * a;
}`;

/* ---------- geometry ---------- */
// A cube sphere whose vertices carry the octant they belong to: position = normal * radius + octant * core.
// With a zero core it is a sphere, with core (0,h,0) a capsule, with a full core a rounded box.
function shapeMesh(k) {
  const line = [], v = [], idx = [];
  for (let i = -k; i <= k; i++) { const t = Math.tan(i / k * Math.PI / 4); if (i === 0) line.push([0, -1], [0, 1]); else line.push([t, Math.sign(i)]); }
  const m = line.length;
  for (let axis = 0; axis < 3; axis++) for (const s of [-1, 1]) {
    const start = v.length / 6, a = (axis + 1) % 3, b = (axis + 2) % 3;
    for (const [y, cy] of line) for (const [x, cx] of line) {
      const n = [], c = [];
      n[axis] = s; n[a] = x; n[b] = y; c[axis] = s; c[a] = cx; c[b] = cy;
      v.push(...norm(n), ...c);
    }
    for (let j = 0; j < m - 1; j++) for (let i = 0; i < m - 1; i++) {
      const p = start + j * m + i, q = p + m;
      idx.push(...(s > 0 ? [p, p + 1, q, q, p + 1, q + 1] : [p, q, p + 1, q, q + 1, p + 1]));
    }
  }
  return { v: new Float32Array(v), idx: new Uint16Array(idx) };
}
function arrowMesh(n) {
  const rings = [[0.0001, 0, 0], [0.009, 0, 0], [0.009, 0.5, 0], [0.009, 1.999, 0], [0.036, 2, 0.4], [0.0001, 1, 0.4]], v = [], idx = [];
  for (const [r, y, s] of rings) for (let i = 0; i <= n; i++) { const a = i / n * 2 * Math.PI; v.push(Math.cos(a) * r, y, Math.sin(a) * r, s); }
  for (let j = 0; j < rings.length - 1; j++) for (let i = 0; i < n; i++) { const p = j * (n + 1) + i, q = p + n + 1; idx.push(p, q, p + 1, q, q + 1, p + 1); }
  return { v: new Float32Array(v), idx: new Uint16Array(idx) };
}

/* ---------- shapes ---------- */
// Every part becomes a radius plus a core half extent, the same numbers for drawing and for picking.
function shapeOf(p) {
  const s = p.size;
  if (p.shape === 'sphere') return { r: s[0], core: [0, 0, 0] };
  if (p.shape === 'capsule') return { r: s[0], core: [0, s[1], 0] };
  if (p.shape === 'cylinder') { const r = Math.min(s[0], s[1]); return { r, core: [0, s[1] - r, 0] }; }
  const low = Math.min(s[0], s[1], s[2]), r = p.role === 'cargo' ? low * 0.62 : p.kind ? Math.min(low * 0.25, 0.018) : low * 0.62;
  return { r, core: [s[0] - r, s[1] - r, s[2] - r] };
}
// Distance from a point in local space to the drawn surface; taper t makes the +y end thicker or thinner.
function surface({ r, core, taper = 0 }, p) {
  if (taper && !core[0] && !core[2] && core[1] > 0) {
    const h = 2 * core[1], r1 = r * (1 - taper), r2 = r * (1 + taper), b = (r1 - r2) / h, a = Math.sqrt(Math.max(1 - b * b, 0)), x = Math.hypot(p[0], p[2]), y = p[1] + core[1], k = y * a - x * b;
    return k < 0 ? Math.hypot(x, y) - r1 : k > a * h ? Math.hypot(x, y - h) - r2 : x * a + y * b - r1;
  }
  return Math.hypot(Math.max(Math.abs(p[0]) - core[0], 0), Math.max(Math.abs(p[1]) - core[1], 0), Math.max(Math.abs(p[2]) - core[2], 0)) - r;
}
function hitShape(shape, o, d) {                    // ray against the shape in local space, distance or -1
  const e = shape.core.map(c => c + shape.r * (1 + Math.abs(shape.taper || 0)));
  let t0 = 0, t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) { if (Math.abs(o[i]) > e[i]) return -1; continue; }
    const a = (-e[i] - o[i]) / d[i], b = (e[i] - o[i]) / d[i];
    t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
  }
  if (t0 > t1) return -1;
  for (let i = 0, t = t0; i < 200 && t <= t1 + 1e-6; i++) {
    const g = surface(shape, add(o, d, t));
    if (g < 1e-6) return t;
    t += g;
  }
  return -1;
}
const girth = p => p.r + Math.min(p.core[0], p.core[2]);
// The outline of a part seen from above: half length, half width, direction from the path.
function outline(q, F, N) {
  const ax = [0, 1, 2].map(k => { const e = [0, 0, 0]; e[k] = q.core[k] + q.r; const w = rotate(q.quat, e); return add(w, N, -dot(w, N)); }).sort((a, b) => Math.hypot(...b) - Math.hypot(...a));
  return { long: Math.hypot(...ax[0]), wide: Math.max(Math.hypot(...ax[1]), Math.hypot(...ax[2])), axis: ax[0], turn: Math.atan2(dot(ax[0], cross(F, N)), dot(ax[0], F)) };
}
const spell = kg => {                               // up to six glyphs in one number
  const t = Math.abs(kg - Math.round(kg)) < 0.05 ? String(Math.round(kg)) : kg.toFixed(1);
  let v = 0xffffff;
  [...(t + 'kg').slice(0, 6)].forEach((ch, i) => { v = v & ~(15 << (4 * i)) | GLYPHS.indexOf(ch) << (4 * i); });
  return v >>> 0;
};
// what a preview shows when it is given only a kind
const SAMPLES = {
  log: { shape: 'capsule', size: [0.05, 0.6] }, step: { shape: 'box', size: [0.3, 0.05, 0.6] },
  stone: { shape: 'sphere', size: [0.12] }, crate: { shape: 'box', size: [0.15, 0.15, 0.15] },
};
const BLANK = 0xffffff, KINDS = { step: 10, log: 11, stone: 12, crate: 13 };
const toLocal = (p, x) => unrotate(p.quat, sub(x, p.pos));
const gap = (p, x) => surface(p, toLocal(p, x));   // distance from a world point to a part

/* ---------- creatures ---------- */
const HUB = new Set(['torso', 'pelvis', 'head', 'snout', 'foot', 'segment']);
const CHAIN = new Set(['neck', 'tail', 'toe', 'segment']);
const LEG = new Set(['foot', 'toe']);

function styleOf(sim, parts) {
  const key = String(sim.bodyKey || '').toLowerCase(), n = role => parts.filter(p => p.role === role).length;
  for (const [style, words] of Object.entries({ dog: /dog|wolf|horse|quad/, raptor: /raptor|dino|bird|ostrich/, human: /human|man|biped/, kangaroo: /kangaroo|hop/, caterpillar: /caterpillar|worm|crawl/ })) if (words.test(key)) return style;
  if (n('segment') > 2) return 'caterpillar';
  if (n('foot') > 3) return 'dog';
  if (n('tail')) return 'raptor';
  return 'human';
}

// Looks at a body in its starting pose: size, how the limbs flow into each other, where the face is.
function study(sim, parts, joints, com, F, N, level) {
  const style = styleOf(sim, parts), side = cross(F, N), lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  const ends = p => { const h = rotate(p.quat, [0, p.core[1], 0]); return [add(p.pos, h, -1), add(p.pos, h)]; };
  for (const p of parts) [F, N, side].forEach((a, i) => {
    const l = unrotate(p.quat, a), e = p.r + Math.abs(l[0]) * p.core[0] + Math.abs(l[1]) * p.core[1] + Math.abs(l[2]) * p.core[2], x = dot(p.pos, a);
    lo[i] = Math.min(lo[i], x - e); hi[i] = Math.max(hi[i], x + e);
  });
  const height = clamp(hi[1] - level, 0.12, 4), length = hi[0] - lo[0], width = hi[2] - lo[2], size = Math.max(height, 0.45 * length), scale = size / REF;

  // limbs flow: neighbouring ends share a radius, free ends thin out, roots swell a little; the middle keeps the physical radius
  const flows = p => !HUB.has(p.role) && !p.core[0] && !p.core[2] && p.core[1] > 0;
  const tapers = parts.map((p, i) => {
    if (p.role === 'torso' && style === 'dog' && !p.core[0] && !p.core[2]) return (dot(rotate(p.quat, [0, 1, 0]), F) > 0 ? 1 : -1) * 0.09;
    if (!flows(p)) return 0;
    const roots = ends(p).map(e => Math.min(...parts.map((q, j) => j !== i && HUB.has(q.role) ? Math.max(gap(q, e), 0) : 1e9)));
    const at = ends(p).map((e, k) => {
      let best = 1.5, other = null;                // closeness, as a share of both radii
      parts.forEach((q, j) => { if (j !== i && flows(q) && q.side === p.side && !(p.role === 'toe' && q.role === 'toe')) for (const x of ends(q)) { const c = dist(x, e) / (p.r + q.r); if (c < best) { best = c; other = q; } } });
      if (other) return clamp((p.r + other.r) / 2, 0.75 * p.r, 1.25 * p.r);
      const hub = roots[k] <= roots[1 - k] && roots[k] < p.r * 4 && parts.filter((q, j) => j !== i && HUB.has(q.role)).sort((a, b) => gap(a, e) - gap(b, e))[0];
      if (hub) return p.r * (LEG.has(hub.role) ? 0.85 : hub.role === 'head' ? 1 : { thigh: 1.24, tail: 1.25, neck: 1.2, upperarm: 1.18 }[p.role] || 1.05);
      return p.r * ({ tail: 0.35, toe: 0.5, forearm: 0.85, arm: 0.85 }[p.role] || 0.9);
    });
    return clamp((at[1] - at[0]) / (at[1] + at[0]), -0.9 * p.core[1] / p.r, 0.9 * p.core[1] / p.r);
  });

  // joints: which limb carries the pin, and which nearby parts need a dark connector
  const pins = joints.map(j => {
    const near = parts.map((p, i) => ({ p, i, d: gap(p, j.pos) })).sort((a, b) => a.d - b.d).slice(0, 2);
    const limbs = near.filter(n => !HUB.has(n.p.role) && n.d < n.p.r * 0.6).sort((a, b) => b.p.r - a.p.r), limb = limbs[0];
    const reach = Math.max(...near.map(n => n.p.r));
    const links = near.filter(n => n.d > -0.4 * n.p.r && n.d < reach * 1.5).map(n => ({ i: n.i, r: Math.min(...near.map(m => girth(m.p))) * (near.every(m => HUB.has(m.p.role)) ? 0.92 : near.every(m => m.p.role === 'tail') ? 1 : 0.62) }));
    return { limb: limb ? limb.i : -1, r: limb ? limb.p.r : 0, flush: !!limb && CHAIN.has(limb.p.role), links };
  });

  // a neck or a tail grows out of the body: fill the gap at its root
  const ties = [];
  parts.forEach((p, i) => {
    if (p.role !== 'neck' && p.role !== 'tail' || !flows(p) || parts.some((q, j) => j < i && q.role === p.role)) return;
    const hubs = parts.map((q, j) => ({ q, j })).filter(n => ['torso', 'pelvis', 'segment'].includes(n.q.role)), e = ends(p);
    const best = hubs.flatMap(n => e.map((x, k) => ({ ...n, k, d: gap(n.q, x) }))).sort((a, b) => a.d - b.d)[0];
    if (best && best.d < 5 * p.r) ties.push({ i, y: (best.k ? 1 : -1) * p.core[1], hub: best.j, r: Math.min(p.r * 1.12, girth(best.q) * 0.9) });
  });

  const head = parts.findIndex(p => p.role === 'head'), extra = [];
  let neck = null, visor = false;
  if (head >= 0) {
    const p = parts[head], near = parts.map((q, i) => ({ q, i, d: gap(q, p.pos) })).filter(n => n.q.role !== 'head' && n.q.role !== 'snout').sort((a, b) => a.d - b.d)[0];
    if (near) neck = { i: near.i, r: near.q.role === 'neck' ? near.q.r * 0.9 : near.q.role === 'segment' ? near.q.r * 0.7 : near.q.r * 0.33 };
    visor = style === 'human';
    face(style, parts, head, F, N, side, extra);
    if (visor && unrotate(p.quat, F)[0] < 0.8) visor = false;
  }
  if (style === 'human') parts.forEach((p, i) => {  // hands
    if (p.role !== 'forearm' && !(p.role === 'arm' && !parts.some(q => q.role === 'forearm'))) return;
    const [a, b] = ends(p), y = dot(a, N) < dot(b, N) ? -1 : 1, r = p.r * 0.62;
    extra.push({ part: i, at: [0, y * (p.core[1] + p.r * 0.9), 0], quat: [0, 0, 0, 1], r, core: [p.r * 0.45, p.r * 0.8, p.r * 0.05], taper: -0.2 * y, kind: 0 });
  });
  for (const e of extra) { const p = parts[e.part], x = add(p.pos, rotate(p.quat, e.at)); hi[1] = Math.max(hi[1], dot(x, N) + e.r + Math.max(...e.core)); hi[0] = Math.max(hi[0], dot(x, F) + e.r); }
  // a raptor's flat foot is drawn as three toes that fill the outline of the physical box
  const clawed = new Set();
  if (style === 'raptor') parts.forEach((p, i) => {
    const x = p.core[0] + p.r, y = p.core[1] + p.r, z = p.core[2] + p.r;
    if (!LEG.has(p.role) || p.shape !== 'box' || x < 1.4 * z || parts.filter(q => q.role === 'toe' && q.side === p.side).length > 1) return;
    clawed.add(i);
    for (const k of [-1, 0, 1]) {
      const a = [-x + y * 1.1, 0, k * y * 0.4], b = [x * (k ? 0.82 : 1) - y, 0, k * (z - y)], d = sub(b, a), l = Math.hypot(...d);
      extra.push({ part: i, at: lerp3(a, b, 0.5), quat: fromY(d.map(e => e / l)), r: y * 0.85, core: [0, l / 2, 0], taper: -0.3, kind: 0 });
    }
  });
  const crown = Math.max(hi[1] - level, height);
  const root = Math.max(parts.findIndex(p => p.role === 'pelvis'), 0) || Math.max(parts.findIndex(p => p.role === 'torso'), 0);
  return { root, front: unrotate(parts[root].quat, F), style, height, crown, length, width, size, scale, tapers, pins, ties, clawed, extra, neck, visor, middle: (lo[0] + hi[0]) / 2 - dot(com, F), half: width / 2 };
}

// Eyes, ears, nose and crest. Everything sits on the physical head or snout and moves with it.
function face(style, parts, head, F, N, side, out) {
  const p = parts[head], [f, u, s] = [F, N, side].map(a => unrotate(p.quat, a)), snout = parts.findIndex(q => q.role === 'snout');
  const go = (a, b, c) => add(add(f.map(x => x * a), u, b), s, c), flat = [0, 0, 0, 1];
  const size = Math.min(p.r + Math.min(...p.core), p.r * 1.5), R = size;
  const skin = dir => { const d = norm(dir), far = 4 * (p.r + Math.max(...p.core)), t = hitShape(p, d.map(x => x * far), d.map(x => -x)); return d.map(x => x * (far - t)); };
  const stick = (from, to, r, taper, kind = 0) => { const d = sub(to, from), l = Math.hypot(...d); out.push({ part: head, at: lerp3(from, to, 0.5), quat: fromY(d.map(x => x / l)), r, core: [0, l / 2, 0], taper, kind }); };
  const ball = (part, at, r, kind) => out.push({ part, at, quat: flat, r, core: [0, 0, 0], taper: 0, kind });
  const ear = (root, tip, across, wide, thin, taper) => {
    const d = sub(tip, root), l = Math.hypot(...d), y = d.map(x => x / l), z = norm(cross(across, y)), x = cross(y, z);
    out.push({ part: head, at: lerp3(root, tip, 0.5), quat: fromAxes(x, y, z), r: thin, core: [wide, l / 2, thin * 0.2], taper, kind: 0 });
  };
  let tip = null;                                  // end of the muzzle, for the nose
  if (snout >= 0) {
    const q = parts[snout], l = unrotate(q.quat, F), far = 4 * (q.r + Math.max(...q.core));
    tip = { part: snout, at: l.map(x => x * (far - hitShape(q, l.map(y => y * far), l.map(y => -y)))), r: q.r };
  } else if (style === 'dog' || style === 'raptor' || style === 'kangaroo') {
    const long = style === 'raptor' ? 1.75 : 1.35, a = go(R * 0.3, -R * 0.12, 0), b = go(R * long, -R * 0.3, 0);
    stick(a, b, R * 0.5, style === 'raptor' ? -0.28 : -0.2);
    tip = { part: head, at: add(b, norm(sub(b, a)), R * 0.36), r: R * 0.5 };
  }
  for (const k of [-1, 1]) {
    if (style === 'dog') {
      ball(head, skin(go(0.72, 0.42, 0.56 * k)).map(x => x * 0.95), R * 0.135, 7);
      ear(skin(go(-0.25, 0.8, 0.5 * k)).map(x => x * 0.85), go(-R * 0.35, R * 1.6, R * 0.78 * k), f, R * 0.24, R * 0.11, -0.7);
    } else if (style === 'kangaroo') {
      ball(head, skin(go(0.5, 0.4, 0.75 * k)).map(x => x * 0.95), R * 0.14, 7);
      ear(skin(go(-0.25, 0.85, 0.4 * k)).map(x => x * 0.85), go(-R * 0.5, R * 2.3, R * 0.7 * k), f, R * 0.24, R * 0.11, -0.55);
    } else if (style === 'raptor') {
      const e = skin(go(0.45, 0.42, 0.8 * k)).map(x => x * 0.97);
      stick(add(e, go(-1, 0.4, 0), R * 0.17), add(e, go(1, -0.4, -0.25 * k), R * 0.17), R * 0.085, 0, 7);
      stick(add(e, go(-0.3, 0.27, -0.05 * k), R), add(e, go(0.3, 0.1, -0.15 * k), R), R * 0.1, -0.3);
    } else if (style === 'caterpillar') {
      ball(head, skin(go(0.8, 0.3, 0.55 * k)).map(x => x * 0.92), R * 0.2, 7);
      const a = skin(go(0.35, 0.9, 0.35 * k)), b = add(a, go(0.45, 0.9, 0.35 * k), R);
      stick(a, b, R * 0.06, -0.3); ball(head, b, R * 0.11, 7);
    } else if (f[0] < 0.8) ball(head, skin(go(0.8, 0.15, 0.4 * k)).map(x => x * 0.95), R * 0.13, 7);
  }
  if (style === 'raptor') for (let i = 0; i < 3; i++) {
    const a = skin(go(0.1 - 0.5 * i, 1 - 0.18 * i, 0)).map(x => x * 0.9);
    stick(a, add(a, go(-0.95, 0.5 - 0.22 * i, 0), R * (0.95 - 0.12 * i)), R * 0.12, -0.6);
  }
  if (style === 'human') ball(head, go(R * 0.2, -R * 0.34, 0), R * 0.78, 0);
  if (tip && style !== 'raptor') ball(tip.part, tip.at.map((x, i) => x * 0.97), tip.r * 0.36, 6);
}

const floorOf = sim => sim.floor ? { tilt: sim.floor.tilt, point: [...sim.floor.point] } : { tilt: sim.floorTilt || 0, point: [0, 0, 0] };


const studies = new Map();                         // one study per kind of body, taken from its starting pose

// One drawn body: its blended pose, its looks and how it feels. The view itself is the main one, herd members are the others.
class Figure {
  constructor() { this.limbs = []; this.joints = []; this.extras = []; this.rest(); }
  rest() { this.body = null; this.loads = []; this.fall = 0; this.down = 0; this.held = 0; this.lastTime = -1; this.last = null; this.facing = 0; }
  forget() { this.rest(); }

  // Takes the state of a simulation; returns the time that passed for the body, which may run faster than the clock.
  take(sim, prev, alpha, dt, place) {
    const st = sim.state || { time: 0, alive: true, tilt: 0 }, kind = (sim.bodyKey || '') + '/' + sim.parts.filter(p => p.role !== 'cargo').length;
    if (kind !== this.kind || st.time < this.lastTime - 1e-6 || (this.last && dist(this.last, sim.com) > 3)) this.forget();
    const passed = this.lastTime < 0 ? 0 : st.time - this.lastTime;
    this.lastTime = st.time; this.kind = kind; this.last = [...sim.com];
    this.pose(sim, prev, alpha === undefined ? 1 : clamp(alpha, 0, 1));
    this.settle(sim, st, dt, place);
    return passed > 0 ? passed : dt;
  }

  // Blends the last two ticks into this.limbs, this.joints and this.com.
  pose(sim, prev, a) {
    const ok = prev && prev.parts.length === sim.parts.length && dist(prev.com, sim.com) < 0.6 && !(sim.state && prev.time > sim.state.time);
    const all = sim.parts.map((p, i) => {
      const s = shapeOf(p), q = ok ? prev.parts[i] : p;
      return { index: i, r: s.r, core: s.core, taper: 0, shape: p.shape, role: p.role, side: p.side || 0, kg: p.kg, pos: lerp3(q.pos, p.pos, a), quat: nlerp(q.quat, p.quat, a) };
    });
    this.parts = all;                                                 // as in sim.parts, for the page
    this.limbs = all.filter(p => p.role !== 'cargo').slice(0, MAX_PARTS - 1);
    this.pack = all.find(p => p.role === 'cargo') || null;            // the load is no limb: it changes with a slider
    this.joints = [];
    sim.joints.forEach((j, i) => {                 // hinges that share a place (hip and hip roll) are one visible joint
      const q = ok && prev.joints && prev.joints[i] || j, pos = lerp3(q.pos, j.pos, a), load = mix(q.load || 0, j.load || 0, a);
      const same = this.joints.find(k => dist(k.pos, pos) < 0.004);
      if (same) same.load = Math.max(same.load, load);
      else if (this.joints.length < MAX_JOINTS) this.joints.push({ pos, load });
    });
    const now = floorOf(sim), old = ok && prev.floor || now;
    this.floor = { tilt: mix(old.tilt, now.tilt, a), point: lerp3(old.point, now.point, a) };
    this.com = ok ? lerp3(prev.com, sim.com, a) : [...sim.com];
  }

  settle(sim, st, dt, place) {
    // the floor turns about a point under the body; the grid keeps its place at that point
    const { tilt, point } = this.floor, F = [Math.cos(tilt), Math.sin(tilt), 0], N = [-Math.sin(tilt), Math.cos(tilt), 0];
    this.slide = this.body ? this.slide + dot(point, this.F) - dot(point, F) : dot(point, [1, 0, 0]) - dot(point, F);
    this.F = F; this.N = N; this.level = dot(point, N);
    if (sim.map) this.level = this.under = this.body && Math.abs(this.under - this.level) < 3 ? mix(this.under, this.level, ease(dt, 5)) : this.level;
    if (place) {                                   // a guest: its own path, on the floor of the main body
      const by = [0, sim.map ? 0 : (place.level - this.level) / N[1], place.side];
      for (const p of [...this.limbs, ...this.joints, ...(this.pack ? [this.pack] : [])]) p.pos = add(p.pos, by);
      this.moved = by;
      this.com = add(this.com, by); if (!sim.map) this.level = place.level;
    }
    if (!this.body) {                              // first frame of a run
      let b = studies.get(this.kind);
      if (!b || st.time < 0.1) { b = study(sim, this.limbs, this.joints, this.com, F, N, this.level); if (st.time < 0.1 || !studies.has(this.kind)) studies.set(this.kind, b); }
      this.body = b; this.size = b.size; this.scale = b.scale;
    }
    const B = this.body;
    this.limbs.forEach((p, i) => { p.taper = B.tapers[i] || 0; });
    this.extras = B.extra.map(e => { const p = this.limbs[e.part]; return { ...e, pos: add(p.pos, rotate(p.quat, e.at)), quat: qmul(p.quat, e.quat) }; });
    // which way it faces on the floor, counted on through full turns; right is positive; a lying body keeps its last direction
    const ahead = rotate(this.limbs[B.root].quat, B.front), x = dot(ahead, F), z = dot(ahead, cross(F, N));
    if (Math.hypot(x, z) > 0.6) { const a = Math.atan2(z, x) - this.facing; this.facing += a - 2 * Math.PI * Math.round(a / (2 * Math.PI)); }
    this.held = mix(this.held, st.alive === false ? 0 : clamp(sim.assist || 0, 0, 1), ease(dt, 5));
    const S = this.scale;
    const warn = st.alive === false ? (st.cause === 'starved' ? 0.2 : 1) : 0.55 * smooth(0.55, 1.15, st.tilt || 0);
    this.fall = mix(this.fall, warn, ease(dt, 4));
    this.down = mix(this.down || 0, st.alive === false ? 1 : 0, ease(dt, 2.5));
    this.loads = this.joints.map((j, i) => mix(this.loads[i] || 0, 1 - Math.exp(-3 * clamp(j.load, 0, 1)), ease(dt, 16)));
  }

  // Called once the look is known: straps follow the clothes.
  strap(cloth) { this.cloth = cloth; if (this.pack) this.extras.push(...this.harness()); }

  // Straps that follow the surface of the trunk, and a pad that closes the space between trunk and pack. Kept in the frame of the trunk.
  harness() {
    const P = this.pack, hubs = this.limbs.filter(p => p.role === 'torso' || p.role === 'pelvis' || p.role === 'segment'), S = this.scale;
    if (!hubs.length) return [];
    const size = P.core.map(c => c + P.r), key = size.map(x => x.toFixed(3)).join() + this.kind + (this.cloth ? this.cloth.key : '');
    if (!this.straps || this.straps.key !== key) {
      const hub = hubs.reduce((a, b) => gap(b, P.pos) < gap(a, P.pos) ? b : a), [X, Y, Z] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(e => rotate(P.quat, e)), list = [];
      const inward = sub(this.onAxis(hub, P.pos), P.pos), behind = Math.abs(dot(inward, X)) / size[0] > Math.abs(dot(inward, Y)) / size[1];
      const keep = (pos, quat, r, core, strap) => list.push({ strap, at: toLocal(hub, pos), quat: qmul([-hub.quat[0], -hub.quat[1], -hub.quat[2], hub.quat[3]], quat), r, core });
      const [axis, a, b, half] = behind ? [Z, X, Y, size[2]] : [X, Y, Z, size[0]], wide = 0.013 * S, thick = 0.0035 * S;
      if (this.cloth && behind) {                  // over the shoulders, down the chest and under the arms, on the clothes of a look
        const at = this.cloth.torso, near = (o, d, from) => {
          let t = from; for (let i = 0; i < 24; i++) { const g = this.cloth.field(...add(add(at, o), d, t)); t -= g * 0.8; if (Math.abs(g) < 5e-4) break; }
          return { p: add(o, d, t + thick * 0.3), d };
        };
        for (const side of [-1, 1]) {
          const way = [], z = side * 0.088;
          for (let w = 165; w >= 5; w -= 10) { const a = w * Math.PI / 180; way.push(near([-0.01, 0.10, z], [Math.cos(a), Math.sin(a), 0], 0.2)); }
          for (let i = 1; i <= 8; i++) way.push(near([0, 0.10 - 0.025 * i, z * (1 + 0.02 * i)], [1, 0, 0], 0.25));
          for (let w = 48; w <= 150; w += 10) { const a = w * Math.PI / 180, k = smooth(40, 150, w); way.push(near([0, -0.115 - 0.06 * k, side * 0.05], [Math.cos(a), 0, side * Math.sin(a)], 0.21)); }
          way.slice(1).forEach((n, i) => {
            const g = way[i], y = sub(n.p, g.p), l = Math.hypot(...y), yy = y.map(x => x / l), zz = norm(add(g.d, yy, -dot(g.d, yy)));
            if (l > 1e-4) list.push({ strap: 1.05, at: lerp3(g.p, n.p, 0.5), quat: fromAxes(cross(yy, zz), yy, zz), r: thick, core: [wide * 1.15, l * 0.55, thick * 0.5] });
          });
        }
      } else for (const side of [-1, 1]) {         // two loops around the trunk, traced from outside
        const reach = behind ? girth(hub) * 0.62 : hub.r * 0.4 + Math.abs(dot(rotate(hub.quat, hub.core), axis));
        const c = add(hub.pos, axis, clamp(dot(sub(P.pos, hub.pos), axis) + side * half * 0.6, -reach, reach)), ring = [];
        for (let i = 0; i < 36; i++) {
          const w = i / 36 * 2 * Math.PI, d = add(a.map(x => x * Math.cos(w)), b, Math.sin(w)), from = add(c, d, 2), t = hitShape(hub, toLocal(hub, from), unrotate(hub.quat, d.map(x => -x)));
          if (t >= 0) ring.push({ p: add(from, d, -t + thick), d });
        }
        if (ring.length > 8) ring.forEach((g, i) => {
          const n = ring[(i + 1) % ring.length], y = sub(n.p, g.p), l = Math.hypot(...y);
          if (l < 1e-4 || l > 0.6 * S) return;
          const yy = y.map(x => x / l), xx = axis, zz = cross(xx, yy), at = k => ring[(i + k + ring.length) % ring.length].p;
          const bend = Math.acos(clamp(dot(norm(sub(at(0), at(-1))), norm(sub(at(2), at(1)))), -1, 1)) / 4;   // half the turn from link to link
          keep(lerp3(g.p, n.p, 0.5), fromAxes(xx, yy, norm(zz)), thick, [wide, l * 0.5, thick * 0.4], 1 + Math.min(bend, 0.4));
        });
      }
      const k = behind ? 0 : 1, dir = [X, Y][k], sign = Math.sign(dot(inward, dir)) || -1, foot = [0, 1, 2].map(i => (i === k ? 0 : i === 2 ? Math.min(size[2] * 0.72, girth(hub) * 0.8) : size[i] * 0.72));
      let deep = 0;                                // how far the corners of the pack stand off the curved trunk
      for (const u of [-1, 1]) for (const v of [-1, 1]) {
        const corner = add(add(add(P.pos, dir, sign * size[k]), Z, u * foot[2]), k ? X : Y, v * (k ? foot[0] : foot[1]));
        deep = Math.max(deep, Math.max(gap(hub, corner), 0));
      }
      deep = Math.min(deep + 0.012 * S, 0.4 * girth(hub));
      const core = foot.map((x, i) => (i === k ? deep / 2 + 0.01 * S : x)), r = Math.min(...core) * 0.75;
      keep(add(P.pos, dir, sign * (size[k] + deep / 2 - 0.005 * S)), P.quat, r, core.map(x => x - r), 2);
      this.straps = { key, hub: hub.index, list };
    }
    const hub = this.limbs.find(p => p.index === this.straps.hub);
    return this.straps.list.map(e => ({ part: P, r: e.r, core: e.core, taper: 0, kind: 9, text: BLANK, strap: e.strap || 0, pos: add(hub.pos, rotate(hub.quat, e.at)), quat: qmul(hub.quat, e.quat) }));
  }

  nearest(pos) {
    let best = Infinity, at = 0;
    this.limbs.forEach((p, i) => {
      const d = gap(p, pos);
      if (d < best) { best = d; at = i; }
    });
    return at;
  }

  onAxis(p, pos) { const l = toLocal(p, pos); return add(p.pos, rotate(p.quat, l.map((x, i) => clamp(x, -p.core[i], p.core[i])))); }

  // The direction on the floor at an angle from the path.
  toward(a) { return add(this.F.map(x => x * Math.cos(a)), cross(this.F, this.N), Math.sin(a)); }

  // Writes what the shaders know about this body into a frame: colours, joints and occlusion proxies.
  light(g, dim, accent, quiet = 1) {
    const { fall, down } = this, lum = (1 - 0.72 * dim) * (1 - 0.5 * down) * quiet, key = lerp3(KEY, KEY_FALL, fall).map(x => x * (1 - 0.6 * dim) * (1 - 0.55 * down) * quiet);
    this.tint = lerp3(accent === null || accent === undefined ? VIOLET : fromHue(accent), ORANGE, fall); this.lum = lum;
    g[35] = this.scale; g[39] = fall; g.set([...key, lum, ...this.tint, (1 + 0.8 * down) / (1 - 0.55 * down)], 40);
    g[60] = this.limbs.length; g[61] = this.joints.length; g[62] = 0; g[63] = 0;
    const J = 76, A = J + 4 * (MAX_JOINTS + MAX_CONTACTS), Z = A + 4 * MAX_PARTS;
    this.joints.forEach((j, i) => g.set([...j.pos, Math.pow(this.loads[i], 1.3)], J + i * 4));
    if (this.pack) g[60]++;
    [...this.limbs, ...(this.pack ? [this.pack] : [])].forEach((p, i) => {
      const long = p.core.indexOf(Math.max(...p.core)), axis = [0, 0, 0]; axis[long] = p.core[long];
      const half = rotate(p.quat, axis), rad = p.r + (p.core[0] + p.core[1] + p.core[2] - p.core[long]) / 2;
      g.set([...add(p.pos, half, -1), rad], A + i * 4); g.set(add(p.pos, half), Z + i * 4);
    });
  }

  // The bones of a look as dual quaternions, each from the rest pose to now; false when this body has no such bones.
  // Of the two signs of a quaternion each bone takes the one near its parent; an arm can pass half a turn, so it is compared with an arm held forward.
  bones(out, first) {
    const L = window.BodyLooks, turns = [];
    return L.bones.every(([role, side], i) => {
      const p = this.limbs.find(p => p.role === role && p.side === side); if (!p) return false;
      const { pos, quat } = L.rest[i], q = qmul(p.quat, [-quat[0], -quat[1], -quat[2], quat[3]]);
      const up = turns[role === 'torso' || role === 'thigh' ? 0 : role === 'upperarm' ? 1 : i - 1], by = role === 'upperarm' ? qmul(up, [0, 0, 0.64, 0.77]) : up;
      if (by && q[0] * by[0] + q[1] * by[1] + q[2] * by[2] + q[3] * by[3] < 0) q.forEach((x, k) => { q[k] = -x; });
      turns.push(q); const t = sub(p.pos, rotate(q, pos)), d = qmul([...t, 0], q);
      out.set([...q, ...d.map(x => x / 2)], first + 8 * i); return true;
    });
  }

  // Writes the shapes to draw into the instance buffer, starting at a given slot; returns how many. With a look only the pack is left.
  shapes(I, first, dressed) {
    const B = this.body, S = this.scale; let k = 0;
    const put = (pos, rad, q, core, kind, m) => { if (k < MAX_SHAPES) I.set([...pos, rad, ...q, ...core, kind, ...m], 16 * (first + k++)); };
    const coat = role => B.style === 'raptor' ? +['torso', 'pelvis', 'tail', 'neck'].includes(role) : B.style === 'dog' || B.style === 'kangaroo' ? 2 * ['torso', 'pelvis', 'neck', 'tail'].includes(role)
      : B.style === 'caterpillar' ? 3 * ['segment', 'torso'].includes(role) : 4 * (role === 'torso');
    if (!dressed) this.limbs.forEach((p, i) => {
      const shade = HUB.has(p.role) && p.role !== 'foot' ? 1.1 : p.side < 0 ? 0.8 : 1.15;
      if (!B.clawed.has(i)) put(p.pos, p.r, p.quat, p.core, p.role === 'head' && B.visor ? 2 : 0, [shade, 0, p.taper, coat(p.role)]);
    });
    for (const e of this.extras) if (!dressed || e.kind === 9) put(e.pos, e.r, e.quat, e.core, e.kind, [dressed ? 0.62 : 1.1, e.text || 0, e.taper, e.strap || 0]);
    if (this.pack) { const p = this.pack; put(p.pos, p.r, p.quat, p.core, 9, [1.25, p.kg > 0 ? spell(p.kg) : BLANK, 0, 0]); }
    if (dressed) return k;
    const link = (a, b, rad, shade = 0.6) => {                  // a dark connector that belongs to no physical part
      const d = sub(b, a), l = Math.hypot(...d);
      if (l > 1e-4) put(lerp3(a, b, 0.5), rad, fromY([d[0] / l, d[1] / l, d[2] / l]), [0, l / 2, 0], 5, [shade, 0, 0, 0]);
    };
    for (const t of B.ties) { const p = this.limbs[t.i], a = add(p.pos, rotate(p.quat, [0, t.y, 0])); link(a, this.onAxis(this.limbs[t.hub], a), t.r, 1); }
    const head = this.limbs.find(p => p.role === 'head');
    if (B.neck) link(head.pos, this.onAxis(this.limbs[B.neck.i], head.pos), B.neck.r);
    this.joints.forEach((j, i) => {
      const { limb, r: rad, flush, links } = B.pins[i] || { limb: -1, links: [] };
      if (limb >= 0) put(j.pos, rad * (flush ? 0.42 : 0.72), this.limbs[limb].quat, [0, 0, rad * (flush ? 0.66 : 0.55)], 4, [1, Math.pow(this.loads[i], 1.2), 0, 0]);
      for (const l of links) link(j.pos, this.onAxis(this.limbs[l.i], j.pos), l.r);
    });
    return k;
  }
}

/* ---------- renderer ---------- */
class BodyView extends Figure {
  static get features() { return { ...BodyView.can, looks: window.BodyLooks ? { bodies: ['robot', ...BodyLooks.bodies], outfits: BodyLooks.outfits, hairs: BodyLooks.hairs, colors: BodyLooks.colors, defaults: BodyLooks.defaults } : null }; }
  static can = { herd: HERD, flag: true, terrain: true, follow: true, cargo: true, obstacles: true, maps: true };

  constructor(canvas, opts = {}) {
    super();
    this.canvas = canvas;
    this.reducedMotion = !!opts.reducedMotion;
    this.ok = false; this.error = '';
    this.yaw = this.yawTo = HOME; this.pitch = this.pitchTo = 0.21; this.zoomNow = this.zoomTo = 1;
    this.frame = new Float32Array(76 + 4 * (MAX_JOINTS + MAX_CONTACTS + 2 * MAX_PARTS));
    this.arrows = []; this.herd = []; this.shown = []; this.blocks = []; this.warm = new Map();
    this.follow = opts.follow || 'fixed'; this.chase = +(this.follow === 'heading');  // 'heading': the camera turns with the body
    this.forget();
    let gl = null;
    try { gl = canvas.getContext('webgl2', { antialias: true, alpha: false, depth: true, stencil: false, powerPreference: 'high-performance' }); } catch (e) { /* reported below */ }
    this.gl = gl;
    if (!gl) { this.error = 'This browser cannot draw the 3D view because WebGL2 is not available.'; return; }
    this.onLost = e => { e.preventDefault(); this.ok = false; this.error = 'The 3D view was interrupted and will come back by itself.'; };
    this.onBack = () => this.init();
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onBack);
    this.init();
  }

  static snapshot(sim) {
    return {
      time: sim.state ? sim.state.time : 0, com: [...sim.com], floor: floorOf(sim),
      obstacles: (sim.obstacles || []).map(o => ({ pos: [...o.pos], quat: [...o.quat] })),
      parts: sim.parts.map(p => ({ pos: [...p.pos], quat: [...p.quat] })),
      joints: sim.joints.map(j => ({ pos: [...j.pos], load: j.load })),
    };
  }

  init() {
    const gl = this.gl;
    try {
      const names = (t, s) => { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); return h; };
      const program = this.program = (vs, fs) => {
        const p = gl.createProgram(), a = names(gl.VERTEX_SHADER, vs), b = names(gl.FRAGMENT_SHADER, fs);
        gl.attachShader(p, a); gl.attachShader(p, b); gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
          throw new Error(gl.getProgramInfoLog(p) || gl.getShaderInfoLog(a) || gl.getShaderInfoLog(b) || 'shader error');
        gl.deleteShader(a); gl.deleteShader(b);
        gl.uniformBlockBinding(p, gl.getUniformBlockIndex(p, 'Frame'), 0);
        const u = {};
        for (const n of ['uPass', 'uShadow', 'uTan', 'uCol', 'uTip', 'uDir', 'uGlyph', 'uRail', 'uHeight', 'uGround', 'uPal', 'uCut', 'uAt', 'uLand']) u[n] = gl.getUniformLocation(p, n);
        gl.useProgram(p); if (u.uShadow) gl.uniform1i(u.uShadow, 0); if (u.uGlyph) gl.uniform1i(u.uGlyph, 1); if (u.uHeight) gl.uniform1i(u.uHeight, 2);
        return { p, u };
      };
      this.pBody = program(BODY_VS, BODY_FS); this.pFloor = program(FLOOR_VS, FLOOR_FS); this.pSky = program(SKY_VS, SKY_FS);
      this.pSprite = program(SPRITE_VS, SPRITE_FS); this.pTrail = program(TRAIL_VS, TRAIL_FS); this.pArrow = program(ARROW_VS, ARROW_FS);

      this.pLand = null; this.buffers = []; this.vaos = []; this.meshes = new Map(); this.pLook = null;
      const buffer = (target, data, usage) => { const b = gl.createBuffer(); this.buffers.push(b); gl.bindBuffer(target, b); gl.bufferData(target, data, usage); return b; };
      const attribs = (stride, list, div) => list.forEach(([loc, n, off]) => {
        gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride * 4, off * 4); if (div) gl.vertexAttribDivisor(loc, 1);
      });
      const vao = () => { const a = gl.createVertexArray(); gl.bindVertexArray(a); return a; };
      const AB = gl.ARRAY_BUFFER, EB = gl.ELEMENT_ARRAY_BUFFER, ST = gl.STATIC_DRAW, DY = gl.DYNAMIC_DRAW;
      const shape = shapeMesh(9), arrow = arrowMesh(24);

      this.vEmpty = vao();
      this.vBody = vao(); const bShape = buffer(AB, shape.v, ST); attribs(6, [[0, 3, 0], [1, 3, 3]]); const bShapeIdx = buffer(EB, shape.idx, ST); this.nBody = shape.idx.length;
      this.inst = new Float32Array(16 * MAX_SHAPES * (HERD + 2));
      const slot = i => attribs(16, [2, 3, 4, 5].map(n => [n, 4, 4 * (n - 2) + 16 * MAX_SHAPES * i]), 1);
      this.bInst = buffer(AB, this.inst.byteLength, DY); slot(0);
      this.vBlock = vao(); gl.bindBuffer(AB, bShape); attribs(6, [[0, 3, 0], [1, 3, 3]]); gl.bindBuffer(EB, bShapeIdx); gl.bindBuffer(AB, this.bInst); slot(HERD + 1);
      // a coarser mesh for shadows and for the herd
      const small = shapeMesh(4), bSmall = buffer(AB, small.v, ST); this.nSmall = small.idx.length; this.vSmall = []; let bIdx = null;
      for (let i = 0; i <= HERD; i++) {
        this.vSmall.push(vao()); gl.bindBuffer(AB, bSmall); attribs(6, [[0, 3, 0], [1, 3, 3]]);
        if (bIdx) gl.bindBuffer(EB, bIdx); else bIdx = buffer(EB, small.idx, ST);
        gl.bindBuffer(AB, this.bInst); slot(i);
      }
      this.vSprite = vao(); this.sprites = new Float32Array(14 * MAX_SPRITES);
      this.bSprite = buffer(AB, this.sprites.byteLength, DY); attribs(14, [[0, 4, 0], [1, 4, 4], [2, 4, 8], [3, 2, 12]], 1);
      this.vTrail = vao(); this.strip = new Float32Array(5 * 2 * (TRAIL_N + 1 + 4 * RAIL_N));
      this.bTrail = buffer(AB, this.strip.byteLength, DY); attribs(5, [[0, 4, 0], [1, 1, 4]]);
      this.vArrow = vao(); buffer(AB, arrow.v, ST); attribs(4, [[0, 4, 0]]); buffer(EB, arrow.idx, ST); this.nArrow = arrow.idx.length;
      gl.bindVertexArray(null);
      this.bFrame = buffer(gl.UNIFORM_BUFFER, this.frame.byteLength, DY); gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.bFrame);
      this.frames = Array.from({ length: HERD }, () => new Float32Array(this.frame.length));
      this.bFrames = this.frames.map(() => buffer(gl.UNIFORM_BUFFER, this.frame.byteLength, DY));
      this.heights = new Float32Array(TER_N * TER_N); this.cells = null;
      this.tHeight = gl.createTexture(); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.tHeight); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, TER_N, TER_N);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

      this.tShadow = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tShadow);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW, SHADOW);
      for (const [k, x] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D, k, x);
      // digits for the ruler, drawn once with a system font
      const sheet = document.createElement('canvas'), ink = sheet.getContext('2d'); sheet.width = GLYPH_W * GLYPHS.length; sheet.height = GLYPH_H;
      ink.fillStyle = '#000'; ink.fillRect(0, 0, sheet.width, sheet.height); ink.fillStyle = '#fff'; ink.textAlign = 'center'; ink.textBaseline = 'alphabetic';
      ink.font = '600 84px "Avenir Next", -apple-system, system-ui, "Segoe UI", sans-serif';
      [...GLYPHS].forEach((ch, i) => { ink.save(); ink.translate((i + 0.5) * GLYPH_W, GLYPH_H - 13); if (ch === 'm' || ch === 'k' || ch === 'g') ink.scale(0.68, 0.68); ink.fillText(ch, 0, 0); ink.restore(); });
      this.tGlyph = gl.createTexture(); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tGlyph);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, sheet); gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const aniso = gl.getExtension('EXT_texture_filter_anisotropic'); if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      gl.activeTexture(gl.TEXTURE0);
      this.fShadow = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fShadow);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.tShadow, 0);
      gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (gl.isContextLost()) return;
      this.ok = true; this.error = '';
      this.resize();
    } catch (e) { this.ok = false; this.error = 'The 3D view could not start: ' + e.message; }
  }

  // Clears everything that depends on earlier frames; used when a run starts again.
  forget() { this.rest(); this.trail = []; this.ripples = []; this.touch = []; this.prints = []; this.weight = 0; this.rail = null; this.focus = null; this.track = null; this.turn = null; if (this.warm) this.warm.clear(); if (this.arrows) this.arrows.length = 0; }

  resize() {
    const c = this.canvas, d = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round((c.clientWidth || c.width) * d)), h = Math.max(1, Math.round((c.clientHeight || c.height) * d));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  }

  orbit(dx, dy) { this.yawTo -= dx * 0.0065; this.pitchTo = clamp(this.pitchTo + dy * 0.005, 0.015, 1.4); }
  zoom(f) { if (f > 0) this.zoomTo = clamp(this.zoomTo * f, 0.4, 2.8); }   // f > 1 moves closer

  showPush(point, impulse) {
    const m = Math.hypot(...impulse);
    if (!(m > 0)) return;
    this.arrows.push({ point: [...point], dir: norm(impulse), len: 0.2 + 0.34 * (1 - Math.exp(-m / 12)), age: 0 });
    if (this.arrows.length > 4) this.arrows.shift();
  }

  ray(clientX, clientY) {
    const b = this.canvas.getBoundingClientRect();
    if (!this.cam || !b.width || !b.height) return null;
    const { eye, r, u, f, aspect } = this.cam;
    const x = ((clientX - b.left) / b.width * 2 - 1) * TAN * aspect, y = (1 - (clientY - b.top) / b.height * 2) * TAN;
    return { eye, dir: norm(add(add(f, r, x), u, y)) };
  }

  // What lies under the pointer: { part, point, dir }, { obstacle, point, dir } or null.
  pick(clientX, clientY) {
    const line = this.ray(clientX, clientY);
    if (!line) return null;
    const { eye, dir } = line;
    let best = Infinity, part = -1, block = -1;
    const test = (p, i, o = -1) => { const t = hitShape(p, toLocal(p, eye), unrotate(p.quat, dir)); if (t >= 0 && t < best) { best = t; part = i; block = o; } };
    for (const p of this.limbs) test(p, p.index);
    for (const e of this.extras) test(e, typeof e.part === 'number' ? this.limbs[e.part].index : e.part.index);  // an ear or a hand counts as the part that carries it
    if (this.pack) test(this.pack, this.pack.index);
    for (const o of this.blocks) if (o.index >= 0) test(o, -1, o.index);
    return block >= 0 ? { obstacle: block, point: add(eye, dir, best), dir } : part < 0 ? null : { part, point: add(eye, dir, best), dir };
  }

  // Index in sim.obstacles, or -1 when there is none or the body is in front of it.
  pickObstacle(clientX, clientY) { const hit = this.pick(clientX, clientY); return hit && hit.obstacle !== undefined ? hit.obstacle : -1; }

  // The point of the ground under the pointer, { x, z } in metres, or null.
  pickGround(clientX, clientY) {
    const line = this.ray(clientX, clientY);
    if (!line) return null;
    const { eye, dir } = line, at = t => add(eye, dir, t), over = t => { const p = at(t); return dot(sub(p, this.onGround(p)), this.N); };
    let t = -1;
    if (!this.rough) t = dot(dir, this.N) < -1e-4 ? -over(0) / dot(dir, this.N) : -1;
    else for (let a = 0, b = 0.05; b < 60; a = b, b *= 1.04) if (over(a) > 0 && over(b) <= 0) {
      for (let i = 0; i < 18; i++) { const m = (a + b) / 2; if (over(m) > 0) a = m; else b = m; }
      t = b; break;
    }
    if (!(t > 0 && t < 60)) return null;
    const p = at(t);
    return { x: p[0], z: p[2] };
  }

  draw(sim, opts = {}) {
    if (!this.ok || !sim) return;
    this.resize();
    const { prev = null, accent = null } = opts, dim = clamp(opts.dim || 0, 0, 1), dt = clamp(opts.dt === undefined ? 1 / 60 : opts.dt, 0, 0.1);
    const st = sim.state || { time: 0, alive: true, tilt: 0 }, passed = this.take(sim, prev, opts.alpha, dt);
    this.wear = this.dress(); this.strap(this.wear && this.wear.cloth);
    const guests = (opts.herd || []).slice(0, HERD).filter(h => h && h.sim);
    while (this.herd.length < guests.length) this.herd.push(new Figure());
    guests.forEach((h, i) => this.herd[i].take(h.sim, h.prev, opts.alpha, dt, { side: h.side || 0, level: this.level }));
    for (const f of this.herd.slice(0, guests.length)) f.strap(this.wear && f.body.style === 'human' ? this.wear.cloth : null);
    this.guests = guests.length;
    this.survey(sim, guests);
    this.strew(sim, prev, opts.alpha === undefined ? 1 : clamp(opts.alpha, 0, 1), guests, dt, opts.ghost, opts.marked);
    this.animate(sim, st, dt, passed);
    this.steer(st, dt, passed);
    this.camera(dt);
    this.gather(guests);
    this.flag = Number.isFinite(opts.flag) ? opts.flag : null; this.clock = (this.clock || 0) + dt;
    this.fill(dim, accent);
    this.render();
  }

  // Rough ground: heights above the flat floor, kept in a texture that wraps around as the body walks. Every lane shows the ground its own body feels.
  survey(sim, guests) {
    this.land = sim.map && sim.heightAt ? sim.map : null;
    if (this.land) {
      const { map, steepness, size, slope, height } = sim.map, mountain = map === 'mountain', climb = Math.tan((mountain ? steepness : slope) * Math.PI / 180);
      this.lay = [1, climb, 1 / (mountain ? 0.3 * (0.15 + Math.abs(climb)) * size : 0.7 * height), mountain ? 1 : 0];
      this.rough = true; this.cells = null; this.chart(sim, guests); return;
    }
    const rough = s => s.heightAt && s.terrain > 0;
    this.rough = !!rough(sim);
    if (!this.rough) { this.cells = null; return; }
    const { N, level } = this, flat = x => (level - x * N[0]) / N[1];
    const lanes = [{ sim, side: 0 }, ...guests.filter(h => rough(h.sim)).map(h => ({ sim: h.sim, side: h.side || 0 }))].sort((a, b) => a.side - b.side);
    const own = (l, x, z) => { const f = floorOf(l.sim), t = Math.tan(f.tilt); return l.sim.heightAt(x, z - l.side) - (f.point[1] + (x - f.point[0]) * t); };
    this.bump = (x, z) => {
      let i = 0;
      while (i < lanes.length - 2 && z > lanes[i + 1].side) i++;
      const a = lanes[i], b = lanes[i + 1];
      if (!b || z <= a.side || a.side === b.side) return own(a, x, z);
      const t = smooth(0.3, 0.7, (z - a.side) / (b.side - a.side));
      return t <= 0 ? own(a, x, z) : t >= 1 ? own(b, x, z) : mix(own(a, x, z), own(b, x, z), t);
    };
    this.flat = flat;
    const i0 = Math.round(this.com[0] / CELL) - TER_N / 2, k0 = Math.round(this.com[2] / CELL) - TER_N / 2, wrap = i => ((i % TER_N) + TER_N) % TER_N;
    const key = lanes.map(l => l.side).join() + '/' + sim.terrain;
    let old = this.cells;
    if (old && old.key === key) for (let n = 0; n < 6 && old; n++) {   // spot checks notice a new seed or strength
      const i = old.i0 + 1 + Math.floor(Math.random() * (TER_N - 2)), k = old.k0 + 1 + Math.floor(Math.random() * (TER_N - 2));
      if (Math.abs(this.heights[wrap(k) * TER_N + wrap(i)] - this.bump(i * CELL, k * CELL)) > 1e-3) old = null;
    } else old = null;
    if (old && old.i0 === i0 && old.k0 === k0) return;
    for (let k = k0; k < k0 + TER_N; k++) for (let i = i0; i < i0 + TER_N; i++) {
      if (old && i >= old.i0 && i < old.i0 + TER_N && k >= old.k0 && k < old.k0 + TER_N) continue;
      this.heights[wrap(k) * TER_N + wrap(i)] = this.bump(i * CELL, k * CELL);
    }
    this.cells = { i0, k0, key }; this.fresh = true;
  }

  // The point of the ground straight above or below a point.
  // The heights of a generated map, ring by ring; only new rows are computed as the body moves on.
  chart(sim, guests) {
    const lanes = [{ sim, side: 0 }, ...guests.filter(h => h.sim.map).map(h => ({ sim: h.sim, side: h.side || 0 }))].sort((a, b) => a.side - b.side), gl = this.gl;
    const key = JSON.stringify(sim.map) + sim.floorTilt + '/' + sim.terrain + '/' + lanes.map(l => l.side).join();
    const height = this.height = (x, z) => {       // every lane has the map under its own path; halfway to the next one they blend
      let i = 0; while (i < lanes.length - 2 && z > lanes[i + 1].side) i++;
      const a = lanes[i], b = lanes[i + 1], own = l => l.sim.heightAt(x, z - l.side);
      if (!b || z <= a.side) return own(a);
      const t = smooth(0.3, 0.7, (z - a.side) / (b.side - a.side)); return t <= 0 ? own(a) : t >= 1 ? own(b) : mix(own(a), own(b), t);
    };
    this.flat = () => 0; this.bump = height;
    if (!this.pLand) {
      this.pLand = this.program(LAND_VS, LAND_FS); this.tLand = gl.createTexture(); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.tLand);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, LAND_N, LAND_N * LAND.length); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); gl.activeTexture(gl.TEXTURE0);
      const n = LAND_N - 2, idx = new Uint16Array(6 * (n - 1) * (n - 1)); let k = 0;
      const m = (n - 2) / 2, hole = a => Math.abs(a - m) < HOLE - 0.5;
      for (const inner of [true, false]) { for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) if ((hole(i) && hole(j)) === inner) { const a = j * n + i; idx.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], k); k += 6; } if (inner) this.nHole = k; }
      this.vLand = gl.createVertexArray(); this.vaos.push(this.vLand); gl.bindVertexArray(this.vLand); const b = gl.createBuffer(); this.buffers.push(b); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW); gl.bindVertexArray(null);
      this.nLand = idx.length; this.rings = null;
    }
    if (!this.rings || this.rings.key !== key) this.rings = { key, at: LAND.map(() => null), v: LAND.map(() => new Float32Array(LAND_N * LAND_N)), stale: new Set() };
    const R = this.rings, wrap = i => ((i % LAND_N) + LAND_N) % LAND_N;
    LAND.forEach((c, l) => {
      const at = [Math.round(this.com[0] / c) - LAND_N / 2, Math.round(this.com[2] / c) - LAND_N / 2], old = R.at[l], v = R.v[l];
      if (old && old[0] === at[0] && old[1] === at[1]) return;
      for (let k = at[1]; k < at[1] + LAND_N; k++) for (let i = at[0]; i < at[0] + LAND_N; i++) {
        if (old && i >= old[0] && i < old[0] + LAND_N && k >= old[1] && k < old[1] + LAND_N) { i = Math.min(old[0] + LAND_N, at[0] + LAND_N) - 1; continue; }
        v[wrap(k) * LAND_N + wrap(i)] = height(i * c, k * c);
      }
      R.at[l] = at; R.stale.add(l);
    });
  }

  slopeAt(p) { const e = 0.07; return [(this.height(p[0] + e, p[2]) - this.height(p[0] - e, p[2])) / (2 * e), (this.height(p[0], p[2] + e) - this.height(p[0], p[2] - e)) / (2 * e)]; }

  onGround(p) { const N = this.N; return this.rough ? [p[0], this.flat(p[0]) + this.bump(p[0], p[2]), p[2]] : add(p, N, this.level - dot(p, N)); }

  // Obstacles near the main body, those of the herd's lanes included: { shape, pos, quat, index in sim.obstacles or -1, warmth after a touch }.
  strew(sim, prev, a, guests, dt, ghost, marked) {
    const list = [], S = this.scale, warm = this.warm;
    for (const [i, w] of warm) { const n = w * Math.exp(-dt * 4); if (n < 0.02) warm.delete(i); else warm.set(i, n); }
    const lane = (s, p, by, own) => {
      const all = s.obstacles || [], old = p && p.obstacles && p.obstacles.length === all.length ? p.obstacles : null;
      all.forEach((o, i) => {
        const q = old && dist(old[i].pos, o.pos) < 0.5 ? old[i] : o, pos = add(lerp3(q.pos, o.pos, a), by), body = shapeOf(o);
        if (dist(pos, this.com) > 10.5 * S + Math.max(...body.core)) return;
        list.push({ ...body, taper: 0, kind: KINDS[o.kind] || KINDS.step, pos, quat: nlerp(q.quat, o.quat, a), index: own ? i : -1, heat: own ? warm.get(i) || 0 : 0 });
      });
    };
    lane(sim, prev, [0, 0, 0], true);
    guests.forEach((h, i) => { if (h.sim.obstacles && h.sim.obstacles !== sim.obstacles) lane(h.sim, h.prev, this.herd[i].moved || [0, 0, 0], false); });
    if (ghost && Number.isFinite(ghost.x + ghost.z)) {
      const o = { ...SAMPLES[ghost.kind] || SAMPLES.step, ...ghost }, body = shapeOf(o), p = this.onGround([ghost.x, 0, ghost.z]), quat = o.quat || qmul([0, 0, Math.sin(-this.lean() / 2), Math.cos(this.lean() / 2)], o.kind === 'log' ? [Math.SQRT1_2, 0, 0, Math.SQRT1_2] : [0, 0, 0, 1]);
      const up = o.kind === 'log' ? o.size[0] : o.shape === 'sphere' ? o.size[0] * 0.2 : o.size[1];
      list.push({ ...body, taper: 0, kind: KINDS[o.kind] || KINDS.step, pos: o.pos || add(p, this.N, up), quat, index: -1, heat: 0, ghost: true });
    }
    const chosen = list.find(o => o.index >= 0 && o.index === marked);
    if (chosen) chosen.heat = 1;
    this.blocks = list.length > MAX_SHAPES ? list.sort((x, y) => dist(x.pos, this.com) - dist(y.pos, this.com)).slice(0, MAX_SHAPES) : list;
  }

  lean() { return Math.atan2(this.N[0], this.N[1]); }

  // The look with everything filled in, or null for the robot. The first use of a shape makes its mesh.
  dress() {
    const L = window.BodyLooks, w = this.look, gl = this.gl;
    if (!L || !w || !L.bodies.includes(w.body) || this.body.style !== 'human') return null;
    const base = L.defaults[w.body], pick = (list, x, y) => list.includes(x) ? x : y, spec = { body: w.body, outfit: pick(L.outfits, w.outfit, base.outfit), hair: pick(L.hairs, w.hair, base.hair) }, c = w.colors || {};
    if (!this.pLook) {
      this.pLook = this.program(HEAD + L.VS, HEAD + LIGHT + L.FS); gl.uniformBlockBinding(this.pLook.p, gl.getUniformBlockIndex(this.pLook.p, 'Bones'), 1);
      this.pose3 = new Float32Array(128 * (HERD + 1)); this.bBones = gl.createBuffer(); this.buffers.push(this.bBones); gl.bindBuffer(gl.UNIFORM_BUFFER, this.bBones); gl.bufferData(gl.UNIFORM_BUFFER, this.pose3.byteLength, gl.DYNAMIC_DRAW);
    }
    const key = Object.values(spec).join('/'); let m = this.meshes.get(key);
    if (!m) {
      const made = L.build(spec), load = g => {
        const vao = gl.createVertexArray(), v = gl.createBuffer(), i = gl.createBuffer(); this.buffers.push(v, i); this.vaos.push(vao); gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, v); gl.bufferData(gl.ARRAY_BUFFER, g.v, gl.STATIC_DRAW); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, i); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.idx, gl.STATIC_DRAW);
        [[3, 0], [3, 3], [3, 6], [4, 9]].forEach(([n, at], k) => { gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, n, gl.FLOAT, false, 52, at * 4); });
        gl.bindVertexArray(null); return { vao, n: g.idx.length };
      };
      this.meshes.set(key, m = { fine: load(made.fine), coarse: load(made.coarse), cloth: { key, field: made.field, torso: L.rest[1].pos } });
    }
    const colour = k => lin(typeof c[k] === 'number' ? c[k] : L.colors[k][c[k]] !== undefined ? L.colors[k][c[k]] : /^#[0-9a-f]{6}$/i.test(c[k]) ? parseInt(c[k].slice(1), 16) : L.colors[k][base.colors[k]]);
    return { ...m, pal: ['skin', 'hair', 'top', 'bottom', 'shoes'].flatMap(colour), cut: [L.outfits.indexOf(spec.outfit), +(spec.body === 'woman'), w.glow === true ? 1 : 0, L.hairs.indexOf(spec.hair)] };
  }

  // Which herd members are worth drawing, and how far they have faded.
  gather(guests) {
    const { eye, r, u, f, aspect, d } = this.cam;
    this.shown = guests.map((h, i) => ({ h, fig: this.herd[i] })).filter(m => {
      const c = sub(m.fig.com, eye), R = 0.6 * Math.hypot(m.fig.body.length, m.fig.body.height), z = dot(c, f), away = dist(m.fig.com, this.com) / this.scale;
      m.fade = smooth(5, 10, away); m.away = away * this.scale + R;
      // how much it stands between the viewer and the main body
      const line = sub(this.com, eye), t = dot(c, line) / dot(line, line), near = dist(m.fig.com, add(eye, line, t)) / (0.5 * this.body.length + 0.35 * this.scale);
      m.veil = t > 0.97 ? 0 : 0.86 * (1 - smooth(0.55, 1.15, near)) * smooth(0.97, 0.88, t);
      return m.fade < 0.98 && z > Math.max(0.4 * d, R) && Math.abs(dot(c, r)) < z * TAN * aspect + R * 1.2 && Math.abs(dot(c, u)) < z * TAN + R * 1.2;
    });
  }

  animate(sim, st, dt, passed) {
    const S = this.scale, { F, N } = this;
    // contacts: one patch for every part that touches the floor; it glows and sends out ripples
    const patches = new Map(), total = (sim.contacts || []).reduce((a, c) => a + Math.max(c.force, 0), 0);
    this.weight = this.weight ? mix(this.weight, total, ease(passed, 0.5)) : total;
    for (const c of sim.contacts || []) {
      if (!(c.force > 0)) continue;
      const part = this.nearest(c.pos), p = patches.get(part);
      if (p) { p.force += c.force; p.pos = lerp3(p.pos, c.pos, c.force / p.force); } else patches.set(part, { pos: [...c.pos], force: c.force });
    }
    for (const t of this.touch) t.seen = false;
    for (const [part, p] of patches) {
      let t = this.touch.find(q => q.part === part);
      if (!t) { t = { part, pos: p.pos, glow: 0, idle: 0, gone: 9 }; this.touch.push(t); }
      t.goal = (1 - Math.exp(-2.2 * p.force / Math.max(this.weight, 1))) * (1 - 0.8 * this.down);
      const q = this.limbs[part], sole = LEG.has(q.role), long = Math.max(q.r + Math.max(...q.core), 0.02 * S);
      // a new step: the foot was in the air, or it comes down somewhere else (at high speed the air time can fall between two frames)
      const landed = t.gone > 0.07 || dist(p.pos, t.from) > 2.4 * long;
      t.pos = landed ? p.pos : lerp3(t.pos, p.pos, ease(dt, 20)); t.seen = true;
      if (landed) t.from = p.pos;
      const on = this.blocks.find(o => o.index >= 0 && gap(o, p.pos) < 0.02);   // it stepped on or ran into something
      if (on) this.warm.set(on.index, Math.max(this.warm.get(on.index) || 0, Math.min(1, 0.3 + t.goal)));
      if (landed || t.idle > 2.2) {
        t.wave = this.ripples.some(r => r.age < 0.2 && dist(r.pos, t.pos) < 0.14 * S) ? null : { pos: t.pos, power: 0, age: 0, soft: landed ? 1 : 0.35, warm: !!on };
        if (t.wave) { this.ripples.push(t.wave); if (this.ripples.length > 24) this.ripples.shift(); }
        t.idle = 0;
      }
      if (t.wave && t.wave.age < 0.15) t.wave.power = Math.max(t.wave.power, t.goal * t.wave.soft); // the ring is as strong as the impact
      // footprint: stamped where the foot presses hardest, and left there
      if (on) t.print = null;
      if (!on && st.alive !== false && (sole || !this.limbs.some(e => LEG.has(e.role)))) {
        const again = t.print && t.print.at && t.print.age < 0.06 && dist(t.print.at, p.pos) < 1.2 * long;  // a foot that chatters leaves one print
        if ((landed && !again) || !t.print) { t.print = { age: 0, power: 0 }; this.prints.push(t.print); if (this.prints.length > MAX_PRINTS) this.prints.shift(); }
        if (t.goal > t.print.power) {
          const o = outline(q, F, N), back = dot(o.axis, this.toward(this.facing)) < 0;
          const at = sole ? q.pos : t.pos;
          Object.assign(t.print, { at: p.pos, claw: this.body.clawed.has(part), pos: this.onGround(at), long: long * 1.2, wide: clamp(o.wide / long * 1.15, 0.3, 1), turn: o.turn + (back ? Math.PI : 0), power: t.goal });
        }
      }
      t.gone = 0; t.idle += passed;
    }
    for (const t of this.touch) { if (!t.seen) { t.gone += passed; t.goal = 0; } t.glow = mix(t.glow, t.goal, ease(dt, t.goal > t.glow ? 40 : 9)); }
    this.touch = this.touch.filter(t => t.gone < 0.5).slice(-MAX_CONTACTS);
    for (const p of this.prints) p.age += dt / PRINT_LIFE;
    this.prints = this.prints.filter(p => p.age < 1);
    for (const r of this.ripples) r.age += dt / RIPPLE_LIFE;
    this.ripples = this.ripples.filter(r => r.age < 1);
    for (const a of this.arrows) a.age += dt / ARROW_LIFE;
    this.arrows = this.arrows.filter(a => a.age < 1);

    // trail: a point every few centimetres, forgotten after a few seconds
    for (const t of this.trail) t.age += dt;
    const last = this.trail[0];
    if (!last || dist(last.pos, this.com) > 0.03 * S) this.trail.unshift({ pos: [...this.com], age: 0 });
    while (this.trail.length && (this.trail.length > TRAIL_N || this.trail[this.trail.length - 1].age > TRAIL_LIFE)) this.trail.pop();
  }

  // How far the drawn body reaches from its centre of mass along a direction: back, front, up, left, right.
  reach(F) {
    const { N } = this, side = cross(F, N), out = [0, 0, 0, 0, 0];
    for (const p of [...this.limbs, ...this.extras, ...(this.pack ? [this.pack] : [])]) {
      const l = p.core, x = rotate(p.quat, [l[0], 0, 0]), y = rotate(p.quat, [0, l[1], 0]), z = rotate(p.quat, [0, 0, l[2]]);
      const half = a => Math.abs(dot(x, a)) + Math.abs(dot(y, a)) + Math.abs(dot(z, a)) + p.r, c = sub(p.pos, this.com);
      const f = dot(c, F), s = dot(c, side), hf = half(F), hs = half(side);
      out[0] = Math.max(out[0], hf - f); out[1] = Math.max(out[1], hf + f); out[2] = Math.max(out[2], dot(p.pos, N) - this.level + half(N));
      out[3] = Math.max(out[3], hs - s); out[4] = Math.max(out[4], hs + s);
    }
    return out;
  }

  // The heading the camera turns with: slow enough to ignore the sway of a step and a short twist after a kick.
  steer(st, dt, passed) {
    const chase = this.follow === 'heading', full = 2 * Math.PI;
    if (this.turn === null) { this.turn = this.facing; this.spin = 0; this.calm = 1; }
    if (this.chase === 0 || (this.chase === 1 && !chase)) { const k = full * Math.round(this.turn / full); this.turn -= k; this.facing -= k; } // whole turns are not unwound
    // it hardly moves after a kick, and waits while the body lies on the floor or gets up
    const wanted = st.alive === false || st.skill === 'getup' || st.tilt > 0.9 ? 0.04 : st.recovering ? 0.35 : 1;
    this.calm = mix(this.calm, wanted, ease(passed, wanted < this.calm ? 12 : 1.5));
    const w = 3.4 * this.calm, n = Math.ceil(passed / 0.02);
    for (let i = 0; i < n; i++) {
      const h = passed / n;
      this.spin = clamp(this.spin + h * (w * w * (this.facing - this.turn) - (2 * w + 6 * (1 - this.calm)) * this.spin), -1.8, 1.8);
      this.turn += h * this.spin;
    }
    this.chase = clamp(this.chase + (chase ? dt : -dt) / 1.2, 0, 1);
  }

  // Follows without lag by carrying the body's speed, and frames the space the gait really uses, with room ahead.
  camera(dt) {
    const S = this.size, { N, com } = this, blend = this.chase * this.chase * (3 - 2 * this.chase), heading = this.turn * blend;
    const F = heading ? this.toward(heading) : this.F, side = cross(F, N), now = this.reach(F);
    if (!this.track) this.track = { com: [...com], at: [...com], v: [0, 0, 0], reach: now };
    const t = this.track;
    if (dt > 0) {
      const v = sub(com, t.com).map(x => x / dt);
      t.v = lerp3(t.v, v, ease(dt, 3.5));
      t.at = lerp3(add(t.at, t.v, dt), com, ease(dt, 4));
      t.reach = t.reach.map((x, i) => mix(x, now[i], ease(dt, now[i] > x ? 9 : 0.6)));  // opens fast, closes slowly: no breathing with every step
    }
    t.com = [...com];
    const [back, front, up, left, right] = t.reach, long = back + front, pace = clamp(dot(t.v, F) / (3 * long), -0.5, 1);
    const o = this.reducedMotion ? 1 : ease(dt, 13);
    this.yaw = mix(this.yaw, this.yawTo, o); this.pitch = mix(this.pitch, this.pitchTo, o); this.zoomNow = mix(this.zoomNow, this.zoomTo, o);
    const aspect = this.canvas.width / this.canvas.height;
    // on the mountain the camera stands lower, farther away and more behind the body, and looks along the slope, so that the way up is in the picture
    const hill = this.land && this.lay[3] ? 1 : 0, yaw = this.yaw + blend * (CHASE - HOME) - heading - 0.95 * hill * (1 - blend);   // what the user turned stays on top
    const rise = hill * Math.atan(Math.max(this.lay ? -Math.sin(yaw) * this.lay[1] : 0, 0)), pitch = Math.min(this.pitch + 0.09 * blend - hill * 0.11 - rise, 1.45);
    const cp = Math.cos(pitch), dir = [Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp], [r, u] = basis(dir.map(x => -x));
    // corners of the box to show, seen from the point on the floor under the centre of mass
    const ahead = long * (0.16 + 0.22 * Math.max(pace, 0)), corners = [];
    for (const x of [-back - 0.04 * S, front + ahead]) for (const y of [0, Math.max(up, 0.5 * S)]) for (const z of [-left, right])
      corners.push(add(add(F.map(e => e * x), N, y), side, z + (y ? 0 : Math.sign(z) * 0.5 * this.scale)));       // the ruler and its numbers count too
    // the smallest distance that shows them all, with the frame centred on what is seen
    const tx = TAN * aspect * 0.94, ty = TAN * 0.88, span = (a, tan, d, c) => {
      let lo = Infinity, hi = -Infinity;
      for (const p of corners) { const q = sub(p, c), e = dot(q, a) / Math.max(d - dot(q, dir), 0.05); lo = Math.min(lo, e); hi = Math.max(hi, e); }
      return [(lo + hi) / 2, (hi - lo) / 2 / tan];
    };
    let c = [0, 0, 0], d = 3 * long;
    for (let i = 0; i < 12; i++) {
      const [mx, kx] = span(r, tx, d, c), [my, ky] = span(u, ty, d, c);
      c = add(add(c, r, mx * d), u, my * d); d *= mix(1, Math.max(kx, ky), 0.9);
    }
    // with a herd the frame opens up, so that the neighbours are seen too
    t.herd = mix(t.herd === undefined ? +(this.guests > 0) : t.herd, +(this.guests > 0), ease(dt, 2));
    d *= (1 + 0.35 * t.herd) * (hill ? 1.6 : this.land ? 1.15 : 1) / this.zoomNow;
    const under = add(t.at, N, this.level - dot(t.at, N)), aim = add(add(under, c), N, hill * 0.03 * d);
    this.focus = add(under, N, up * 0.5);           // light and shadow stay with the body
    let eye = add(aim, dir, d);
    const low = this.rough ? eye[1] - this.onGround(eye)[1] - 0.12 * S : dot(eye, N) - this.level - 0.07 * S;
    if (this.land) {                               // nothing of the ground may stand between the viewer and the body
      const feet = add(this.onGround(this.focus), N, 0.12 * S); let lift = 0;
      for (let i = 2; i <= 20; i++) { const k = i / 20, p = lerp3(feet, eye, k); lift = Math.max(lift, (this.height(p[0], p[2]) + (0.02 + 0.14 * k) * S - p[1]) / k); }
      t.lift = t.lift === undefined ? lift : mix(t.lift, lift, ease(dt, lift > t.lift ? 9 : 1.5)); eye = add(eye, N, Math.max(t.lift, -low));
    } else if (low < 0) eye = add(eye, N, -low);
    const f = norm(sub(aim, eye)), [cr, cu] = basis(f);
    this.cam = { eye, r: cr, u: cu, f, aspect, d };
    // the ruler lies on the viewer's side of the path, on whole steps, and changes place only while it is invisible;
    // it measures along the path, so it rests while a steered body walks across
    const across = Math.cos(yaw), step = 0.5 * S, z = this.focus[2], along = Math.abs(Math.cos(this.turn)), off = blend > 0.5 && along < (this.rail && this.rail.off ? 0.85 : 0.7);
    if (!this.rail) this.rail = { lane: Math.round(z / step) * step, side: across > 0 ? 1 : -1, a: 1 };
    const R = this.rail, hand = Math.abs(across) < 0.12 * blend ? R.side : across > 0 ? 1 : -1, move = Math.abs(z - R.lane) > (blend > 0.5 ? 2 : 0.75) * step || hand !== R.side;
    R.off = off;
    R.a = clamp(R.a + (move || off ? -dt : dt) * 4, 0, 1);
    if (move && R.a === 0) { R.lane = Math.round(z / step) * step; R.side = hand; }
  }

  fill(dim, accent) {
    const g = this.frame, S = this.scale, { eye, r, u, f, aspect, d } = this.cam, N = this.N;
    const n = Math.max(0.02, d * 0.05), z = d + (this.land ? 900 : 60 * S);
    const proj = [1 / (TAN * aspect), 0, 0, 0, 0, 1 / TAN, 0, 0, 0, 0, -(z + n) / (z - n), -1, 0, 0, -2 * z * n / (z - n), 0];
    g.set(mul(proj, view(eye, r, u, f)), 0);
    // the light comes from above, over the camera's shoulder at the default view; it stays put when the camera orbits
    const sun = norm([-0.55, 1.35, 0.62]), h0 = 0.8 * Math.hypot(this.body.height, this.body.length, this.body.width) + 0.15 * this.size, h = clamp(Math.max(0, ...this.shown.map(m => m.away)), h0, 3.2 * h0), sf = sun.map(x => -x), [sr, su] = basis(sf);
    const texel = 2 * h / SHADOW, snap = a => Math.round(dot(this.focus, a) / texel) * texel;
    const c = add(add(sr.map(x => x * snap(sr)), su, snap(su)), sf, dot(this.focus, sf));
    const ortho = [1 / h, 0, 0, 0, 0, 1 / h, 0, 0, 0, 0, -1 / (2 * h), 0, 0, 0, 0, 1];
    g.set(mul(ortho, view(c, sr, su, sf)), 16);
    g.set([...eye, S, ...sun], 32);
    g.set([...this.focus, 0.6 * Math.hypot(this.body.length, this.body.width) / S + 0.35, ...N, this.level, ...this.F, this.slide], 48);
    g.set([...r, 0, ...u, 0, h0 / h, Math.max(2.4, this.shown.length ? h / S : 0), 0.34 * h0 / h, this.rough ? 0.1 : 0], 64);
    this.light(g, dim, accent);
    const lum = this.lum, B = this.body;
    g[62] = this.touch.length;
    this.touch.forEach((t, i) => g.set([...t.pos, t.glow], 76 + 4 * (MAX_JOINTS + i)));
    if (this.wear && !this.bones(this.pose3, 0)) this.wear = null;
    let k = this.shapes(this.inst, 0, !!this.wear);
    if (this.flag !== null) k += this.plant(this.inst, k);
    this.nInst = k;
    this.shown.forEach((m, i) => {
      m.g = this.frames[i]; m.g.set(g);
      m.fig.light(m.g, clamp(m.h.dim || 0, 0, 1), m.h.accent, 0.62); m.g[63] = m.fade; m.g[67] = m.veil;
      m.dressed = !!this.wear && m.fig.body.style === 'human' && m.fig.bones(this.pose3, 128 * (i + 1));
      m.n = m.fig.shapes(this.inst, MAX_SHAPES * (i + 1), m.dressed);
    });

    // obstacles: after the bodies in the same buffer
    this.blocks.forEach((o, i) => this.inst.set([...o.pos, o.r, ...o.quat, ...o.core, o.kind, o.index < 0 ? 0.55 : 1, o.heat, 0, o.ghost ? 1 : 0], 16 * (MAX_SHAPES * (HERD + 1) + i)));

    const P = this.sprites; k = 0;
    const sprite = (pos, size, col, a, kind, t, turn = 0, wide = 1) => { if (k < MAX_SPRITES && a > 0.002) P.set([...pos, size, ...col.map(x => Math.pow(x, 1 / 2.2)), a, kind, t, turn, wide, ...(this.land && kind ? this.slopeAt(pos) : [0, 0])], 14 * k++); };
    for (const o of this.blocks) {
      const e = outline(o, this.F, N), fade = 1 - smooth(6, 10, dist(o.pos, this.com) / S), base = this.onGround(o.pos), lift = Math.max(0, dot(sub(o.pos, base), N) - (Math.abs(dot(rotate(o.quat, [o.core[0], 0, 0]), N)) + Math.abs(dot(rotate(o.quat, [0, o.core[1], 0]), N)) + Math.abs(dot(rotate(o.quat, [0, 0, o.core[2]]), N)) + o.r)), near = fade * Math.exp(-lift * 14);
      const long = e.long + 0.07 * S, wide = clamp((e.wide + 0.07 * S) / long, 0.05, 1);
      sprite(base, long * 1.15, WHITE, 0.8 * near, 4, 0, e.turn, wide);
      sprite(base, long * 1.3, ORANGE, (0.10 + 0.2 * o.heat) * near * (o.index < 0 ? 0.5 : 1), 3, 0, e.turn, wide);
    }
    for (const { fig, fade } of this.shown) sprite(this.onGround(add(fig.com, this.toward(fig.facing), fig.body.middle * 0.6)), fig.body.length * 0.42, WHITE, 0.55 * (1 - fade), 4, 0, fig.facing, clamp(fig.body.width / fig.body.length * 1.4, 0.3, 1));
    this.prints.forEach((p, i) => {
      if (!p.power) return;
      const a = 0.42 * p.power * Math.min(1, (MAX_PRINTS - this.prints.length + i) / 12) * Math.pow(1 - p.age, 1.5) * Math.min(1, 0.35 + p.age * 12) * (0.4 + 0.6 * lum), side = cross(this.F, N);
      if (!p.claw) { sprite(p.pos, p.long, SKY, a, 3, 0, p.turn, p.wide); return; }
      for (const k of [-1, 0, 1]) { const t = p.turn + k * 0.42; sprite(add(add(p.pos, this.F, (Math.cos(t) * 0.75 - Math.cos(p.turn) * 0.7) * p.long), side, (Math.sin(t) * 0.75 - Math.sin(p.turn) * 0.7) * p.long), p.long * 0.72, SKY, a, 3, 0, t, 0.24); }
    });
    this.joints.forEach((j, i) => sprite(j.pos, 0.15 * S, YELLOW, (this.wear ? this.wear.cut[2] * 0.10 : 0.24) * Math.pow(this.loads[i], 1.5) * lum, 0, 0));
    for (const t of this.touch) sprite(t.pos, 0.24 * S, SKY, 0.20 * t.glow * lum, 2, 0);
    for (const q of this.ripples) { const e = this.reducedMotion ? 0.35 : 1 - Math.pow(1 - q.age, 2.4); sprite(q.pos, 0.32 * S * (q.warm ? 0.7 : 1), q.warm ? ORANGE : SKY, 0.75 * q.power * Math.pow(1 - q.age, 1.7) * lum, 1, 0.12 + 0.8 * e); }
    for (const a of this.arrows) sprite(a.point, (0.05 + 0.13 * a.age) * S, WHITE, 0.5 * Math.pow(1 - a.age, 3), 0, 0);
    this.nSprite = k;

    // camera-facing ribbon through the trail; it thins out and fades with age
    const T = this.strip, pts = [{ pos: this.com, age: 0 }, ...this.trail]; k = 0;
    if (pts.length > 2 && dist(pts[0].pos, pts[1].pos) < 0.01 * S) pts.splice(1, 1);
    const reach = pts.reduce((m, p) => Math.max(m, dist(p.pos, this.com)), 0), shown = smooth(0.12, 0.45, reach / S); // swaying on the spot leaves no scribble
    for (let i = 0; i < pts.length && i <= TRAIL_N; i++) {
      const p = pts[i].pos, along = sub(pts[Math.max(i - 1, 0)].pos, pts[Math.min(i + 1, pts.length - 1)].pos);
      const side = norm(cross(along, sub(eye, p))), life = 1 - pts[i].age / TRAIL_LIFE, a = Math.pow(Math.max(life, 0), 1.6) * (1 - i / pts.length * 0.3) * shown, w = 0.02 * S * (0.45 + 0.55 * life);
      for (const s of [-1, 1]) { T.set([...add(p, side, w * s), s, a], 5 * k); k++; }
    }
    this.nTrail = k;

    // sideways support: two faint rails beside the body, and a tether to each
    this.nRail = 0;
    if (this.held > 0.01) {
      const hub = this.limbs.find(p => p.role === 'pelvis') || this.limbs.find(p => p.role === 'torso') || this.limbs[0], side = cross(this.F, N), a = this.held * 0.3 + Math.min(this.held * 8, 1) * 0.22;
      const strip = (from, to, w, alpha) => { for (let i = 0; i < RAIL_N; i++) { const t = i / (RAIL_N - 1), p = lerp3(from, to, t), e = norm(cross(sub(to, from), sub(eye, p))); for (const s of [-1, 1]) { T.set([...add(p, e, s * w), s, a * alpha(t)], 5 * k); k++; } } };
      for (const s of [-1, 1]) {
        const at = add(hub.pos, side, s * (B.half + 0.16 * S));
        strip(add(at, this.F, -1.5 * S), add(at, this.F, 1.5 * S), 0.012 * S, t => Math.pow(Math.sin(Math.PI * t), 1.5));
        strip(add(hub.pos, side, s * hub.r * 0.9), at, 0.007 * S, () => 0.8);
      }
      this.nRail = 4;
    }
    this.nStrip = k;
  }

  // The record flag: a thin pole beside the path with a pennant that points back to the start.
  plant(I, first) {
    const S = this.scale, side = cross(this.F, this.N), foot = this.onGround(add(add(this.F.map(x => x * (this.flag - this.slide)), this.N, this.level), side, -(this.body.half + 0.45 * S)));
    if (dist(foot, this.com) > 11 * S) return 0;
    const up = [0, 1, 0], tall = clamp(this.body.crown * 0.95, 0.5 * S, 1.5 * S), r = 0.011 * S, sway = this.reducedMotion ? 0 : 0.16 * Math.sin(this.clock * 1.7) + 0.05 * Math.sin(this.clock * 4.1);
    const out = norm(add(add(this.F.map(x => -x), side, sway), up, -0.08)), l = 0.26 * S, high = 0.075 * S, thin = cross(up, out), y = norm(cross(out, thin));
    const put = (k, pos, rad, q, core, kind, m) => I.set([...pos, rad, ...q, ...core, kind, ...m], 16 * (first + k));
    put(0, add(foot, up, tall / 2), r, [0, 0, 0, 1], [0, tall / 2, 0], 5, [1.6, 0, 0, 0]);
    put(1, add(add(foot, up, tall - high), out, l / 2), 0.006 * S, fromAxes(norm(cross(out, norm(thin))), out, norm(thin)), [high, l / 2, 0.001 * S], 8, [1, 0, -0.92, 0]);
    return 2;
  }

  render() {
    const gl = this.gl, W = this.canvas.width, H = this.canvas.height, { aspect } = this.cam;
    const use = p => { gl.useProgram(p.p); return p.u; };
    const load = (buf, data, n) => { gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n); };
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.bFrame); gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.frame);
    load(this.bInst, this.inst, 16 * (this.shown.length ? MAX_SHAPES * this.shown.length + this.shown[this.shown.length - 1].n : this.nInst));
    this.shown.forEach((m, i) => { gl.bindBuffer(gl.UNIFORM_BUFFER, this.bFrames[i]); gl.bufferSubData(gl.UNIFORM_BUFFER, 0, m.g); });
    if (this.nSprite) load(this.bSprite, this.sprites, 14 * this.nSprite);
    load(this.bTrail, this.strip, 5 * this.nStrip);
    const blocks = this.blocks.length;
    if (blocks) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bInst); gl.bufferSubData(gl.ARRAY_BUFFER, 64 * MAX_SHAPES * (HERD + 1), this.inst, 16 * MAX_SHAPES * (HERD + 1), 16 * blocks);
    }
    const obstacles = () => {
      if (!blocks) return;
      gl.bindVertexArray(this.vBlock);
      gl.drawElementsInstanced(gl.TRIANGLES, this.nBody, gl.UNSIGNED_SHORT, 0, blocks); gl.bindVertexArray(this.vBody);
    };
    const bodies = () => gl.drawElementsInstanced(gl.TRIANGLES, this.nBody, gl.UNSIGNED_SHORT, 0, this.nInst);

    // a look: one draw call for body, clothes and hair of a figure
    const wear = this.wear;
    if (wear) { gl.bindBuffer(gl.UNIFORM_BUFFER, this.bBones); gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.pose3, 0, 128 * (this.shown.length + 1)); }
    const dressed = (pass, coarse, i = 0, on = true) => {
      if (!wear || !on) return;
      const u = use(this.pLook), m = coarse ? wear.coarse : wear.fine;
      gl.uniform1i(u.uPass, pass); gl.uniform3fv(u.uPal, wear.pal); gl.uniform4fv(u.uCut, wear.cut);
      gl.bindBufferRange(gl.UNIFORM_BUFFER, 1, this.bBones, 512 * i, 448); gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_SHORT, 0);
      gl.useProgram(this.pBody.p); gl.bindVertexArray(this.vBody);
    };
    const small = (i, n) => { gl.bindVertexArray(this.vSmall[i]); gl.drawElementsInstanced(gl.TRIANGLES, this.nSmall, gl.UNSIGNED_SHORT, 0, n); };

    // shadow map
    gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.enable(gl.CULL_FACE); gl.frontFace(gl.CCW);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fShadow); gl.viewport(0, 0, SHADOW, SHADOW); gl.clear(gl.DEPTH_BUFFER_BIT);
    let u = use(this.pBody);
    gl.uniform1i(u.uPass, 2);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
    small(0, this.nInst); this.shown.forEach((m, i) => small(i + 1, m.n)); obstacles(); dressed(2, true); this.shown.forEach((m, i) => dressed(2, true, i + 1, m.dressed)); gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.bindTexture(gl.TEXTURE_2D, this.tShadow);
    gl.clearColor(0.035, 0.047, 0.07, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // background, then the faint reflection, then the real body, then the floor over the reflection
    gl.depthMask(false); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    u = use(this.pSky); gl.uniform4fv(u.uLand, this.land ? this.lay : [0, 0, 0, 0]); gl.uniform2f(u.uTan, TAN * aspect, TAN); gl.bindVertexArray(this.vEmpty); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE);
    u = use(this.pBody); gl.bindVertexArray(this.vBody);
    if (!this.rough) { gl.uniform1i(u.uPass, 1); gl.frontFace(gl.CW); bodies(); obstacles(); dressed(1, true); gl.frontFace(gl.CCW); }
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.uniform1i(u.uPass, 0); bodies(); obstacles(); dressed(0, false);
    this.shown.forEach((m, i) => { gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.bFrames[i]); small(i + 1, m.n); dressed(0, m.away > 4 * this.scale, i + 1, m.dressed); });
    if (this.shown.length) gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.bFrame);
    gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (this.land) {
      const R = this.rings; u = use(this.pLand); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.tLand);
      for (const l of R.stale) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, l * LAND_N, LAND_N, LAND_N, gl.RED, gl.FLOAT, R.v[l]);
      R.stale.clear(); gl.activeTexture(gl.TEXTURE0); gl.uniform2iv(u.uAt, R.at.flat()); gl.bindVertexArray(this.vLand); gl.disable(gl.BLEND);
      gl.uniform4fv(u.uLand, this.lay);
      gl.drawElementsInstanced(gl.TRIANGLES, this.nLand - this.nHole, gl.UNSIGNED_SHORT, 2 * this.nHole, LAND.length); // all rings but for their middles
      gl.drawElementsInstanced(gl.TRIANGLES, this.nHole, gl.UNSIGNED_SHORT, 0, 1); gl.enable(gl.BLEND);      // and the middle of the finest
    } else {
      u = use(this.pFloor); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tGlyph); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.tHeight);
      if (this.rough && this.fresh) { gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TER_N, TER_N, gl.RED, gl.FLOAT, this.heights); this.fresh = false; }
      gl.activeTexture(gl.TEXTURE0);
      const { lane, side, a: seen } = this.rail; gl.uniform4f(u.uRail, lane + side * (this.body.half + 0.3 * this.scale), side, seen * (1 - 0.6 * this.down), 0.085 * this.scale);
      gl.bindVertexArray(this.vEmpty);
      if (this.rough) { gl.uniform3f(u.uGround, 1, this.cells.i0, this.cells.k0); gl.drawArrays(gl.TRIANGLES, 0, 6 * (TER_N - 1) * (TER_N - 1)); }
      else { gl.uniform3f(u.uGround, 0, 0, 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
    }

    // light on top: trail, halos, ripples, push arrows
    gl.depthMask(false);
    if (this.nTrail > 4) {
      u = use(this.pTrail); const c = this.tint.map(x => Math.pow(x, 1 / 2.2) * (0.35 + 0.65 * this.lum) * 0.8);
      gl.uniform3f(u.uCol, c[0], c[1], c[2]); gl.bindVertexArray(this.vTrail); gl.drawArrays(gl.TRIANGLE_STRIP, 0, this.nTrail);
    }
    if (this.nRail) {
      u = use(this.pTrail); gl.uniform3f(u.uCol, 0.55, 0.64, 0.78); gl.bindVertexArray(this.vTrail);
      for (let i = 0; i < this.nRail; i++) gl.drawArrays(gl.TRIANGLE_STRIP, this.nTrail + i * 2 * RAIL_N, 2 * RAIL_N);
    }
    if (this.nSprite) { use(this.pSprite); gl.bindVertexArray(this.vSprite); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.nSprite); }
    if (this.arrows.length) {
      u = use(this.pArrow); gl.bindVertexArray(this.vArrow); gl.depthMask(true); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
      for (const a of this.arrows) {
        const { eye, r, u: up } = this.cam, look = norm(sub(a.point, eye)), along = dot(a.dir, look);
        let dir = a.dir;
        if (Math.abs(along) > 0.72) {              // a push along the line of sight is turned until its length shows
          let side = add(a.dir, look, -along);
          side = norm(Math.hypot(...side) > 0.12 ? side : add(r.map(x => -x), up, 0.55));
          dir = add(look.map(x => x * Math.sign(along) * 0.72), norm(add(side, look, -dot(side, look))), 0.694);
        }
        const inn = 1 - Math.pow(1 - Math.min(a.age * 7, 1), 3), tip = add(a.point, dir, -0.06 * this.scale * (1 - inn) - 0.004);
        gl.uniform4f(u.uTip, tip[0], tip[1], tip[2], inn * (1 - smooth(0.45, 1, a.age)));
        gl.uniform4f(u.uDir, dir[0], dir[1], dir[2], a.len * this.scale * (0.6 + 0.4 * inn));
        gl.drawElements(gl.TRIANGLES, this.nArrow, gl.UNSIGNED_SHORT, 0);
      }
    }
    gl.depthMask(true); gl.bindVertexArray(null);
  }

  dispose() {
    const gl = this.gl, c = this.canvas;
    this.ok = false; this.cam = null;
    if (!gl) return;
    c.removeEventListener('webglcontextlost', this.onLost); c.removeEventListener('webglcontextrestored', this.onBack);
    for (const p of [this.pBody, this.pFloor, this.pSky, this.pSprite, this.pTrail, this.pArrow, this.pLook, this.pLand]) if (p) gl.deleteProgram(p.p);
    for (const v of [...(this.vSmall || []), ...(this.vaos || []), this.vBlock, this.vEmpty, this.vBody, this.vSprite, this.vTrail, this.vArrow]) if (v) gl.deleteVertexArray(v);
    for (const b of this.buffers || []) gl.deleteBuffer(b);
    for (const t of [this.tShadow, this.tGlyph, this.tHeight, this.tLand]) if (t) gl.deleteTexture(t);
    if (this.fShadow) gl.deleteFramebuffer(this.fShadow);
    this.gl = null;
  }
}

window.BodyView = BodyView;
})();
