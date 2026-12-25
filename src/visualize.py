"""Render the README assets from the recorded runs (Pillow for the GIF, matplotlib for the figures)."""
import os

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.gridspec import GridSpecFromSubplotSpec
from matplotlib.lines import Line2D
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

BG, CARD, EDGE = "#0d1117", "#11161f", "#2d3644"
TEXT, MUTED = "#e6edf3", "#9aa7b6"
DANGER, FOOD = "#ff7a33", "#38c6ff"   # orange / sky blue: separable under all common colour-vision deficiencies
NEURAL, MOTOR = "#b79cff", "#ffd45c"

# GIF geometry (final pixels); drawing happens at SS times this size
WIDTH, MARGIN, GAP, SS = 960, 14, 16, 2
PANEL = (WIDTH - 2 * MARGIN - GAP) // 2
HEAD, HUD, FOOT = 36, 34, 56
MAX_FRAMES, DELAY_CS, HOLD_CS, MAX_BYTES = 240, 4, 220, 5_800_000
TRAIL = 5.0                                                     # simulated seconds
AFTERGLOW = 1.3                                                 # playback seconds until an echo has faded


def _rgb(colour, k=1.0):
    """Hex colour scaled by intensity k, as an RGB tuple."""
    return tuple(int(int(colour[i:i + 2], 16) * k) for i in (1, 3, 5))


def _mix(a, b, t, k=1.0):
    """Blend of two hex colours at t in 0..1, scaled by k."""
    return tuple(int((x + (y - x) * t) * k) for x, y in zip(_rgb(a), _rgb(b)))


def _tint(mask, colour, k=1.0):
    """Greyscale image to a coloured light layer."""
    return Image.merge("RGB", [mask.point([int(v * c / 255) for v in range(256)]) for c in _rgb(colour, k)])


def _font(size, bold=False):
    path = os.path.join(matplotlib.get_data_path(), "fonts/ttf", f"DejaVuSans{'-Bold' if bold else ''}.ttf")
    return ImageFont.truetype(path, size)


def _load(path):
    with np.load(path) as z:
        return {k: z[k] for k in z.files}


# ---------------------------------------------------------------- hero GIF

class _Panel:
    """One agent in its arena: the world stays dark except where an echo recently came back."""

    def __init__(self, trace, width=PANEL, fade=60):
        self.tr, self.width, self.fade = trace, width, max(fade, 1)
        self.n, self.dt = len(trace["pos"]), float(trace["dt_ping"])
        self.died = int(trace["alive_steps"]) < int(trace["max_steps"])
        self.scale = width / float(trace["W"])
        self.line = width / PANEL                               # stroke scale relative to the GIF
        self.h = round(float(trace["H"]) * self.scale)
        self.eaten = np.cumsum(trace["ate"])
        spikes = trace["hid_spk"].sum((1, 2)) + trace["mot_spk"].sum((1, 2))
        neurons = trace["hid_spk"].shape[2] + trace["mot_spk"].shape[2]
        k = max(1, round(1.0 / self.dt))                       # trailing 1 s firing rate
        total = np.concatenate([np.zeros(k), np.cumsum(spikes)])
        lived = np.minimum(np.arange(1, self.n + 1), k) * self.dt
        self.rate = (total[k:] - total[:-k]) / neurons / lived
        a = trace["heading"][:, None] + trace["ray_angles"]
        self.ends = trace["pos"][:, None] + trace["ray_dist"][..., None] * np.stack([np.cos(a), np.sin(a)], -1)
        self.unheard = self._food_silence()
        self.dim, self.lit = self._draw_arena(False), self._draw_arena(True)
        self.cone = self._falloff()
        self.final = None

    def _food_silence(self):
        """Pings since each food item last returned an echo (reset when it respawns)."""
        food, out = self.tr["food"], np.full(self.tr["food"].shape[:2], 1e9)
        for i in range(self.n):
            if i:
                moved = (food[i] != food[i - 1]).any(1)
                out[i] = np.where(moved, 1e9, out[i - 1] + 1)
            ends = self.ends[i][self.tr["ray_hit"][i] == 1]
            if len(ends):
                gap = np.abs(np.hypot(*(ends[:, None] - food[i][None, :, :2]).transpose(2, 0, 1)) - food[i][:, 2])
                out[i, gap.argmin(1)] = 0
        return out

    def _level(self, age, steps=8):
        """Echo brightness 1..0 after `age` pings, in steps so that GIF frames stay small."""
        return np.ceil(steps * np.clip(1 - age / self.fade, 0, 1)) / steps

    def px(self, p, s=1):
        """World to panel pixels, y up."""
        p = np.asarray(p, float)
        return p[..., 0] * self.scale * s, (float(self.tr["H"]) - p[..., 1]) * self.scale * s

    def _disc(self, d, x, y, r, s=1, **kw):
        cx, cy = self.px((x, y), s)
        r = r * self.scale * s
        d.ellipse([cx - r, cy - r, cx + r, cy + r], **kw)

    def _draw_arena(self, lit):
        """The unheard world (barely visible) or, if lit, the light it returns when an echo hits it."""
        size, w = (self.width * SS, self.h * SS), round(2 * SS * self.line)
        im = Image.new("RGB", size, "#000000" if lit else "#090c12")
        d = ImageDraw.Draw(im)
        for x, y, r in self.tr["obstacles"]:
            self._disc(d, x, y, r, SS, fill=_rgb(DANGER, .16) if lit else "#121821",
                       outline=DANGER if lit else "#2b3543", width=w)
        for x, y, r in self.tr["hazards"]:
            ink = _rgb(DANGER, 1 if lit else .4)
            self._disc(d, x, y, r, SS, fill=_rgb(DANGER, .3 if lit else .09), outline=ink, width=w)
            cx, cy = self.px((x, y), SS)                        # cross: danger is not encoded by colour alone
            q = r * self.scale * SS * .38
            for sx in (-1, 1):
                d.line([cx - q, cy - sx * q, cx + q, cy + sx * q], fill=ink, width=w)
        d.rectangle([0, 0, size[0] - 1, size[1] - 1], outline=DANGER if lit else "#2b3543", width=w if lit else SS)
        im = im.reduce(SS)
        if not lit:
            return im
        soft = im.filter(ImageFilter.GaussianBlur(5 * self.line)).point(lambda v: min(255, int(v * 1.6)))
        return ImageChops.add(im, soft)

    def _falloff(self):
        """Half-resolution radial falloff, one sonar range wide."""
        r = max(2, int(float(self.tr["sonar_range"]) * self.scale / 2))
        y, x = np.mgrid[-r:r + 1, -r:r + 1] / r
        return Image.fromarray((255 * np.clip(1 - np.hypot(x, y), 0, 1) ** 1.2).astype(np.uint8))

    def lerp(self, u):
        u = min(max(u, 0), self.n - 1)
        i = int(u)
        p = self.tr["pos"]
        return p[i] + (u - i) * (p[min(i + 1, self.n - 1)] - p[i])

    def _beam(self, u, i):
        """Soft light over the area the current ping can reach."""
        size = (self.width // 2, self.h // 2)
        shape, light = Image.new("L", size), Image.new("L", size)
        x, y = self.px(self.lerp(u), .5)
        ex, ey = self.px(self.ends[i][np.argsort(self.tr["ray_angles"])], .5)
        ImageDraw.Draw(shape).polygon([(x, y), *zip(ex, ey)], fill=255)
        c = self.cone.width // 2
        light.paste(self.cone, (round(float(x)) - c, round(float(y)) - c))
        cone = ImageChops.multiply(light, shape.filter(ImageFilter.GaussianBlur(2 * self.line)))
        halo = light.point([int(max(0, v - 185) * 2.2) for v in range(256)])
        return _tint(ImageChops.lighter(cone, halo), "#7fb4e6", .42).resize((self.width, self.h), Image.BILINEAR)

    def _heard(self, u, i):
        """Surfaces near recent danger echoes, fading with the age of the echo."""
        mask = Image.new("L", (self.width, self.h))
        d = ImageDraw.Draw(mask)
        q = max(5 * self.line, .26 * self.scale)
        for j in range(max(0, i - self.fade + 1), i + 1):
            v = int(255 * self._level(u - j) ** 1.4)
            ex, ey = self.px(self.ends[j][self.tr["ray_hit"][j] == 0])
            for x, y in zip(ex, ey):
                d.ellipse([x - q, y - q, x + q, y + q], fill=v)
        mask = mask.filter(ImageFilter.GaussianBlur(3 * self.line))
        return ImageChops.multiply(self.lit, Image.merge("RGB", [mask] * 3))

    def _light(self, u, i, rings, burst):
        """Rays, rings, trail and food on black; the glow is derived from this layer."""
        tr, rng, s = self.tr, float(self.tr["sonar_range"]), SS * self.line
        im = Image.new("RGB", (self.width * SS, self.h * SS))
        d = ImageDraw.Draw(im)
        for u0, age in rings:
            x, y = self.lerp(u0)
            self._disc(d, x, y, float(tr["agent_r"]) + age * rng, SS,
                       outline=_rgb("#9fd8e8", .5 * (1 - age) ** 1.3), width=round(s))
        span = TRAIL / self.dt
        knots = [*range(max(0, i - int(span)), i + 1), u]       # fixed vertices: old trail pixels stay put
        xy = np.stack(self.px(np.array([self.lerp(t) for t in knots]), SS), 1)
        for k in range(1, len(xy)):
            f = np.ceil(10 * (1 - (u - knots[k]) / (span + 1))) / 10
            w = s * (1 + 3 * f)
            ink = _mix("#5a3df0", "#f4f1ff", f ** 1.6, .12 + .74 * f)
            d.line([*xy[k - 1], *xy[k]], fill=ink, width=round(w))
            d.ellipse([xy[k][0] - w / 2, xy[k][1] - w / 2, xy[k][0] + w / 2, xy[k][1] + w / 2], fill=ink)
        for (x, y, r), silence in zip(tr["food"][i], self.unheard[i]):
            f = self._level(silence)
            self._disc(d, x, y, r, SS, fill=_rgb(FOOD, .13 + .5 * f), outline=_rgb(FOOD, .42 + .5 * f), width=round(2 * s))
        ox, oy = self.px(self.lerp(u), SS)
        ex, ey = self.px(self.ends[i], SS)
        for r in np.argsort(-tr["ray_dist"][i]):
            kind = tr["ray_hit"][i, r]
            if kind < 0:
                continue
            near = 1 - tr["ray_dist"][i, r] / rng
            c = FOOD if kind == 1 else DANGER
            d.line([ox, oy, ex[r], ey[r]], fill=_rgb(c, (.5 if kind else .34) + .4 * near), width=round(s * (2 if kind else 1.4)))
            q = 3.2 * s
            d.ellipse([ex[r] - q, ey[r] - q, ex[r] + q, ey[r] + q], fill=c)
        if burst:
            u0, age = burst                                     # sparks fly out from the point of capture
            cx, cy = self.px(self.lerp(u0), SS)
            reach = 46 * s * (1 - (1 - age) ** 2.5)
            for k in range(12):
                a, far = 2 * np.pi * (k + .5) / 12, reach * (1 if k % 2 else .72)
                near = max(far - 15 * s * (1 - age), 0)
                d.line([cx + near * np.cos(a), cy + near * np.sin(a), cx + far * np.cos(a), cy + far * np.sin(a)],
                       fill=_mix(FOOD, "#ffffff", 1 - age, 1 - .75 * age), width=round(s * (3.4 - 2 * age)))
            q = 17 * s * (1 - age)
            d.ellipse([cx - q, cy - q, cx + q, cy + q], fill=_rgb(FOOD, .7 * (1 - age)))
        return im.reduce(SS)

    def scene(self, u, rings=(), burst=None, bump=None):
        """The arena at ping time u (float)."""
        i = min(int(u), self.n - 1)
        light = self._light(u, i, rings, burst)
        half = light.reduce(2).filter(ImageFilter.GaussianBlur(3.2 * self.line))
        glow = half.resize(light.size, Image.BILINEAR).point(lambda v: max(0, min(255, int(v * 1.3) - 9)))
        im = self.dim
        for layer in (self._beam(u, i), self._heard(u, i), glow, light):
            im = ImageChops.add(im, layer)
        self._agent(im, u, i)
        x, y = (float(v) for v in self.px(self.lerp(u)))
        d = ImageDraw.Draw(im)
        if bump is not None:
            q = (12 + 14 * bump) * self.line
            d.ellipse([x - q, y - q, x + q, y + q], outline=DANGER, width=2)
        if burst:
            x, y = (float(v) for v in self.px(self.lerp(burst[0])))
            ty = y - 26 - 14 * burst[1]
            d.text((min(max(x, 30), self.width - 30), ty if ty > 14 else y + 34), "+1", fill=FOOD,
                   font=_font(19, True), anchor="mm", stroke_width=3, stroke_fill="#090c12")
        return im

    def _agent(self, im, u, i):
        s, r = 4, max(float(self.tr["agent_r"]) * self.scale, 6 * self.line)
        half = int(r * 2)
        tile = Image.new("L", (2 * half * s,) * 2)
        h, c = self.tr["heading"][i], half * s
        pts = [(1.45, 0), (1.05, 2.5), (.45, np.pi), (1.05, -2.5)]
        ImageDraw.Draw(tile).polygon([(c + k * r * s * np.cos(h + a), c - k * r * s * np.sin(h + a)) for k, a in pts],
                                     fill=255)
        x, y = (int(round(float(v))) for v in self.px(self.lerp(u)))
        mask = tile.reduce(s)
        im.paste(Image.new("RGB", mask.size, "#ffffff"), (x - half, y - half), mask)

    def render(self, u, rings, burst, bump):
        """Arena at time u, or the dimmed last state once the agent has run out of energy."""
        if not (self.died and u >= self.n - 1):
            return self.scene(min(u, self.n - 1), rings, burst, bump)
        if self.final is None:
            im = self.scene(self.n - 1)
            self.final = Image.blend(im, Image.new("RGB", im.size, BG), .62)
            ImageDraw.Draw(self.final).text((self.width / 2, self.h / 2), f"starved at {self.n * self.dt:.1f} s", fill=TEXT,
                                            font=_font(27, True), anchor="mm", stroke_width=5, stroke_fill=BG)
        return self.final


class _Raster:
    """Oscilloscope-style spike raster: a playhead sweeps right and older spikes fade behind it.

    Rows are motor neurons, then hidden neurons in index order; scale and order never depend on the agent.
    """

    def __init__(self, trace, width, px_ping=6, budget=120):
        mot, hid = trace["mot_spk"], trace["hid_spk"]
        spk = np.concatenate([mot, hid], 2)
        n, t, units = spk.shape
        col = np.arange(t) * px_ping // t
        on = np.stack([spk[:, col == c].any(1) for c in range(px_ping)], 1).reshape(n * px_ping, units).T
        self.width, self.px_ping = width, px_ping
        pitch, m = int(np.clip(budget // units, 2, 5)), mot.shape[2]
        top = 5 + np.arange(units) * pitch + 4 * (np.arange(units) >= m)
        self.height = int(top[-1]) + pitch + 5
        self.ink = np.zeros((self.height, on.shape[1], 3), np.float32)
        for k in range(units):
            colour = np.array(_rgb(MOTOR if k < m else NEURAL)) - np.array(_rgb(CARD))
            self.ink[top[k]:top[k] + pitch - 1] = on[k][None, :, None] * colour

    def draw(self, u, playhead=True):
        """Strip at ping time u; without a playhead the newest spikes sit at the right edge."""
        now = min(round((u + 1) * self.px_ping), self.ink.shape[1]) - 1
        cols = np.arange(self.width)
        age = (now - cols) % self.width if playhead else self.width - 1 - cols
        src = now - age
        k = np.ceil(6 * (1 - age / self.width)) / 6
        k = np.where((src < 0) | (playhead & (age > self.width - 12)), 0, .16 + .84 * k ** 1.5)
        img = np.array(_rgb(CARD)) + self.ink[:, np.maximum(src, 0)] * k[None, :, None]
        im = Image.fromarray(img.astype(np.uint8))
        if playhead:
            x = now % self.width
            ImageDraw.Draw(im).line([x, 0, x, self.height], fill=TEXT, width=2)
        return im


def _pill(canvas, x, y, w, h, frac):
    """Antialiased energy bar that turns orange as it empties."""
    s = 4
    im = Image.new("RGB", (w * s, h * s), BG)
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, w * s - 1, h * s - 1], h * s // 2, fill="#1d2531")
    if frac > 0:
        warm = float(np.clip((.5 - frac) / .3, 0, 1))
        d.rounded_rectangle([0, 0, max(frac * w, h) * s - 1, h * s - 1], h * s // 2,
                            fill=_mix("#dfe6ff", DANGER, round(warm * 6) / 6))
    canvas.paste(im.reduce(s), (x, y - h // 2))


def _hud(canvas, x0, y, panel, i, dead):
    """Energy bar, food counter and trailing 1 s firing rate."""
    d, small, big = ImageDraw.Draw(canvas), _font(13), _font(16, True)
    tr = panel.tr
    d.text((x0, y), "energy", fill=MUTED, font=small, anchor="lm")
    _pill(canvas, x0 + 56, y, 150, 12, 0 if dead else float(np.clip(tr["energy"][i] / tr["energy_max"], 0, 1)))
    d.text((x0 + 232, y), "food", fill=MUTED, font=small, anchor="lm")
    d.text((x0 + 270, y), str(int(panel.eaten[i])), fill=MUTED if dead else FOOD, font=big, anchor="lm")
    d.text((x0 + PANEL - 72, y), "firing", fill=MUTED, font=small, anchor="rm")
    d.text((x0 + PANEL, y), f"{0 if dead else panel.rate[i]:.0f} Hz", fill=MUTED if dead else NEURAL, font=big, anchor="rm")


def _recent(events, u, span):
    """Latest event within `span` pings before u, as (ping, age 0..1)."""
    idx = np.flatnonzero(events[:int(min(u, len(events) - 1)) + 1])
    return (int(idx[-1]), (u - idx[-1]) / span) if len(idx) and u - idx[-1] < span else None


def _write_gif(frames, path, colours, tolerance):
    """Shared palette, no dithering; pixels that barely change keep their old index so frame diffs stay small."""
    picks = frames[::max(1, len(frames) // 12)]
    sheet = Image.new("RGB", (frames[0].width, frames[0].height * len(picks)))
    for k, f in enumerate(picks):
        sheet.paste(f, (0, k * f.height))
    auto = sheet.quantize(colours, method=Image.MEDIANCUT, dither=Image.Dither.NONE).getpalette()[:3 * colours]
    keys = [_rgb(c) for c in (BG, CARD, DANGER, FOOD, NEURAL, MOTOR, TEXT, MUTED)]
    keys += [_mix(CARD, c, t / 9) for c in (NEURAL, MOTOR) for t in range(1, 9)]           # fading spikes keep their hue
    keys += [_mix("#090c12", c, t / 9) for c in ("#6a4cff", "#b9a8ff", DANGER) for t in range(1, 9)]
    palette = Image.new("P", (1, 1))
    palette.putpalette(auto + [v for c in keys for v in c])
    out, shown, index = [], None, None
    for f in frames:
        rgb = np.asarray(f, np.int16)
        new = np.asarray(f.quantize(palette=palette, dither=Image.Dither.NONE))
        if shown is None:
            shown, index = rgb.copy(), new.copy()
        else:
            moved = np.abs(rgb - shown).max(2) > tolerance
            index = np.where(moved, new, index)
            shown[moved] = rgb[moved]
        im = Image.fromarray(index.astype(np.uint8), "P")
        im.putpalette(palette.getpalette())
        out.append(im)
    delays = [DELAY_CS * 10] * (len(out) - 1) + [HOLD_CS * 10]
    out[0].save(path, save_all=True, append_images=out[1:], duration=delays, loop=0, optimize=True, disposal=1)


def _save_gif(frames, path):
    """Write at the best quality that stays under MAX_BYTES."""
    for colours, tolerance in ((104, 3), (80, 6), (56, 10), (40, 16)):
        _write_gif(frames, path, colours, tolerance)
        if os.path.getsize(path) <= MAX_BYTES:
            break


def hero_evolution(runs_dir, assets_dir):
    """Side-by-side replay of the first and last champion in the same arena."""
    traces = [_load(os.path.join(runs_dir, f"trace_{n}.npz")) for n in ("gen1", "final")]
    longest = max(len(t["pos"]) for t in traces)
    step = next((s for s in (.5, .75, 1, 1.5, 2, 3) if longest / s <= MAX_FRAMES), longest / MAX_FRAMES)  # pings per frame
    dt = float(traces[0]["dt_ping"])
    speed = step * dt * 100 / DELAY_CS
    fade = round(AFTERGLOW * 100 / DELAY_CS * step)
    panels = [_Panel(t, fade=fade) for t in traces]
    rasters = [_Raster(t, PANEL) for t in traces]
    top = MARGIN + HEAD
    hud = top + panels[0].h
    base = Image.new("RGB", (WIDTH, hud + HUD + 4 + rasters[0].height + FOOT), BG)
    d = ImageDraw.Draw(base)
    xs = [MARGIN, MARGIN + PANEL + GAP]
    for x, p in zip(xs, panels):
        d.text((x, MARGIN + 10), f"Generation {int(p.tr['generation'])}", fill=TEXT, font=_font(21, True), anchor="lm")
        d.text((x + PANEL, MARGIN + 11), "best of generation", fill=MUTED, font=_font(14), anchor="rm")
    ring_life, ring_gap = 16, 8                                 # frames
    frames = []
    for f in range(int(np.ceil(longest / step)) + 1):
        canvas, u = base.copy(), min(f * step, longest - 1)
        for x, p, raster in zip(xs, panels, rasters):
            rings = [(g * step, (f - g) / ring_life) for g in range(0, f + 1, ring_gap)
                     if f - g < ring_life and g * step < p.n - 1]
            bump = _recent(p.tr["hit"], u, 8 * step)
            canvas.paste(p.render(u, rings, _recent(p.tr["ate"], u, 14 * step), bump and bump[1]), (x, top))
            dead = p.died and u >= p.n - 1
            _hud(canvas, x, hud + HUD // 2 + 2, p, min(int(u), p.n - 1), dead)
            strip = raster.draw(min(u, p.n - 1))
            if dead:
                strip = Image.blend(strip, Image.new("RGB", strip.size, CARD), .55)
            canvas.paste(strip, (x, hud + HUD + 4))
        _footer(ImageDraw.Draw(canvas), canvas.height, min(u + 1, longest) * dt, speed)
        frames.append(canvas)
    _save_gif(frames, os.path.join(assets_dir, "hero_evolution.gif"))


def _footer(d, height, t, speed):
    font, y, x = _font(13), height - 40, MARGIN
    d.text((x, y), "Brightness = what was recently heard. The agent has no other view of the arena.", fill=TEXT, font=font, anchor="lm")
    d.text((WIDTH - MARGIN, y), f"t = {t:4.1f} s   ({speed:.3g}x speed)", fill=MUTED, font=font, anchor="rm")
    y += 24
    for colour, label in ((DANGER, "danger echo"), (FOOD, "food echo"), (MOTOR, "motor spikes"), (NEURAL, "hidden spikes")):
        d.ellipse([x, y - 4, x + 8, y + 4], fill=colour)
        d.text((x + 14, y), label, fill=MUTED, font=font, anchor="lm")
        x += 30 + int(d.textlength(label, font=font))
    d.text((WIDTH - MARGIN, y), "raster: one row per neuron", fill=MUTED, font=font, anchor="rm")


def social_preview(runs_dir, assets_dir):
    """1280x640 card: one frame of the final champion's run behind the project name."""
    w, h = 1280, 640
    tr = _load(os.path.join(runs_dir, "trace_final.npz"))
    room = h - _Raster(tr, w, budget=110).height
    aspect = float(tr["W"]) / float(tr["H"])
    p = _Panel(tr, width=int(min(670, (room - 36) * aspect)), fade=round(4 / float(tr["dt_ping"])))
    heard = (tr["ray_hit"][..., None] == np.arange(2)).sum(1)
    gap = np.hypot(*(tr["food"][..., :2] - tr["pos"][:, None]).transpose(2, 0, 1)) - tr["food"][..., 2]
    score = np.minimum(heard, 4).sum(1) + 3 * (heard > 1).all(1) + 2.0 * (gap.min(1) > 4 * float(tr["agent_r"]))
    score[:min(p.fade, p.n - 1)] -= 5                           # prefer frames with a full trail
    i, beat = int(score.argmax()), max(1, p.fade // 5) / 2
    im = Image.new("RGB", (w, h), BG)
    im.paste(p.scene(i, [(i - k * beat, k / 4) for k in range(1, 4) if i >= k * beat]),
             (w - p.width - 28, (room - p.h) // 2 + 4))
    px_ping = int(np.clip(np.ceil(w / (i + 1)), 8, 16))         # fill the strip with the pings lived so far
    im.paste(_Raster(tr, w, px_ping, budget=110).draw(i, playhead=False), (0, room))
    d = ImageDraw.Draw(im)
    d.text((52, 178), "echospike", fill=TEXT, font=_font(82, True), anchor="lm")
    d.multiline_text((56, 254), "Spiking brains that evolve\nto hear in the dark, and pay\nfor every spike", fill="#c6d0dc",
                     font=_font(32), spacing=13)
    im.save(os.path.join(assets_dir, "social_preview.png"), optimize=True)


# ---------------------------------------------------------------- figures

STYLE = {
    "figure.facecolor": BG, "savefig.facecolor": BG, "axes.facecolor": CARD, "axes.edgecolor": EDGE,
    "axes.labelcolor": MUTED, "text.color": TEXT, "xtick.color": MUTED, "ytick.color": MUTED,
    "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.color": "#1f2733",
    "grid.linewidth": .7, "axes.axisbelow": True, "font.size": 9, "axes.titlesize": 10.5, "axes.titleweight": "bold",
    "axes.titlelocation": "left", "axes.labelsize": 9, "xtick.labelsize": 8.5, "ytick.labelsize": 8.5,
    "legend.frameon": False, "legend.fontsize": 8.5, "lines.linewidth": 1.8, "xtick.major.size": 0, "ytick.major.size": 0,
}


def _glow(ax, x, y, colour, fill=False, **kw):
    """Line with a soft halo and, optionally, a faint fill down to zero."""
    ax.plot(x, y, color=colour, lw=5, alpha=.12, solid_capstyle="round")
    if fill:
        ax.fill_between(x, y, color=colour, alpha=.07, lw=0)
    ax.plot(x, y, color=colour, **kw)


def evolution_metrics(runs_dir, assets_dir):
    """Fitness, firing rate (with the untaxed control if recorded), food and survival per generation."""
    h = _load(os.path.join(runs_dir, "history.npz"))
    control = os.path.join(runs_dir, "history_notax.npz")
    gen = np.arange(1, len(h["fit_max"]) + 1)
    with plt.rc_context(STYLE):
        fig = plt.figure(figsize=(9, 3.7), layout="constrained")
        grid = fig.add_gridspec(1, 3)
        a, b = fig.add_subplot(grid[0]), fig.add_subplot(grid[1])
        sub = GridSpecFromSubplotSpec(2, 1, grid[2], hspace=.12)
        c = fig.add_subplot(sub[0])
        e = fig.add_subplot(sub[1], sharex=c)

        _glow(a, gen, h["fit_max"], FOOD, label="best")
        _glow(a, gen, h["fit_mean"], TEXT, fill=True, label="population mean")
        a.set(title="Fitness", xlabel="generation")

        _glow(b, gen, h["rate_mean"], NEURAL, fill=True, label="spikes cost energy")
        if os.path.exists(control):
            free = _load(control)["rate_mean"]
            _glow(b, np.arange(1, len(free) + 1), free, MOTOR, ls=(0, (4, 1.5)), label="control: free spikes")
        b.set(title="Mean firing rate (Hz)", xlabel="generation")

        for ax, key, title in ((c, "food", "Food eaten per life"), (e, "surv", "Survival time (s)")):
            _glow(ax, gen, h[f"{key}_best"], FOOD)
            _glow(ax, gen, h[f"{key}_mean"], TEXT, fill=True)
            ax.set_title(title)
        c.tick_params(labelbottom=False)
        e.set_xlabel("generation")
        for ax in (a, b, c, e):
            if ax.dataLim.y0 >= 0:
                ax.set_ylim(0, None)
            ax.margins(x=.02)
        for ax in (a, b):                                        # headroom so the legend never covers a line
            lo, hi = ax.get_ylim()
            ax.set_ylim(lo, hi + .2 * (hi - lo))
            ax.legend(loc="upper left", borderaxespad=.2, labelspacing=.3)
        fig.savefig(os.path.join(assets_dir, "evolution_metrics.png"), dpi=200)
        plt.close(fig)


def _pick_window(tr, seconds=3.0):
    """Start, length, capture ping and nearest-danger ping of the most eventful window."""
    n, dt = len(tr["pos"]), float(tr["dt_ping"])
    size = min(n, max(8, round(seconds / dt)))
    danger = np.where(tr["ray_hit"] == 0, tr["ray_dist"], np.inf).min(1)
    edge = size // 8

    def score(s):
        core = slice(s + edge, s + size - edge)
        near = danger[core].min() / float(tr["sonar_range"])
        return 2 * bool(tr["ate"][core].any()) - min(near, 1) - .5 * tr["hit"][s:s + size].mean()

    s = max(range(n - size + 1), key=score)
    close = s + danger[s:s + size].argmin()
    return s, size, s + np.flatnonzero(tr["ate"][s:s + size]), close if np.isfinite(danger[close]) else None, danger


def spike_raster(runs_dir, assets_dir):
    """Input echoes, hidden spikes, membrane traces and motor drive of the final champion over one window."""
    tr = _load(os.path.join(runs_dir, "trace_final.npz"))
    s, size, meals, close, danger = _pick_window(tr)
    dt, steps, rays = float(tr["dt_ping"]), int(tr["T"]), len(tr["ray_angles"])
    sub = dt / steps
    w = slice(s, s + size)
    ins, hid, mot, vm = (tr[k][w].reshape(size * steps, -1) for k in ("in_spk", "hid_spk", "mot_spk", "hid_v"))
    t0 = s * dt
    clock = t0 + np.arange(size * steps) * sub

    marks = [(m, FOOD, "food eaten") for m in meals]
    if close is not None:
        share = danger[close] / float(tr["sonar_range"])
        marks.append((close, DANGER, f"nearest danger echo ({share:.0%} of range)"))
    edges = t0 + np.arange(size + 1) * dt
    zoom = min(1.0, size * dt)                                  # 1 s membrane close-up around the first event
    focus = (marks[0][0] + .5) * dt if marks else t0 + size * dt / 2
    z0 = float(np.clip(focus - .6 * zoom, edges[0], edges[-1] - zoom))
    near = (clock >= z0) & (clock < z0 + zoom)

    with plt.rc_context({**STYLE, "axes.grid": False}):
        fig, ax = plt.subplots(4, 1, figsize=(9, 8.4), layout="constrained", height_ratios=[1.25, 1.5, 1, 1.75])
        deg = np.degrees(tr["ray_angles"])
        for ch, colour, name in ((0, DANGER, "danger"), (1, FOOD, "food")):
            t, r = np.nonzero(ins[:, ch * rays:(ch + 1) * rays])
            ax[0].scatter(clock[t], deg[r], s=34, color=colour, alpha=.16, lw=0)
            ax[0].scatter(clock[t], deg[r], s=11 if ch else 7, color=colour, lw=0, label=name)
        ax[0].set_title("Sonar input: one spike per echo, earlier in the ping = closer")
        pad = .06 * np.ptp(deg) + 1
        ax[0].set(ylabel="ray angle (deg)", ylim=(deg.min() - pad, deg.max() + pad))
        ax[0].legend(loc="lower right", bbox_to_anchor=(1, 1), ncols=2, borderaxespad=0, handletextpad=0, markerscale=2)

        t, u = np.nonzero(hid)
        ax[1].vlines(clock[t], u - .42, u + .42, color=NEURAL, lw=1.0)
        rate = hid.sum() / hid.shape[1] / (size * dt)
        ax[1].set_title(f"Hidden layer: {hid.shape[1]} neurons, {rate:.1f} Hz mean in this window")
        ax[1].set(ylabel="neuron", ylim=(-1, hid.shape[1]))
        ax[1].add_patch(plt.Rectangle((z0, -.6), zoom, hid.shape[1] + .2, fill=False, ec=TEXT, lw=1.2, ls=(0, (4, 3))))

        ax[2].stairs(tr["thrust"][w], edges, color=TEXT, lw=1.8, label="thrust", baseline=None)
        ax[2].stairs(tr["steer"][w], edges, color=MOTOR, lw=1.8, label="steer (+ left)", baseline=None)
        ax[2].axhline(0, color=EDGE, lw=1, zorder=0)
        ax[2].set_title("Motor command per ping")
        ax[2].set(xlabel="time (s)", ylabel="command")
        ax[2].legend(loc="lower right", bbox_to_anchor=(1, 1), ncols=2, borderaxespad=0)
        for axis in ax[:3]:
            axis.set_xlim(edges[0], edges[-1])
        for axis in ax[:2]:
            axis.tick_params(labelbottom=False)

        counts = hid[near].sum(0)
        busy = np.flatnonzero(counts > 0)
        ranked = busy[np.argsort(counts[busy])]
        chosen = ranked[np.unique(np.linspace(len(ranked) * .3, len(ranked) * .85, 4).astype(int))] if len(ranked) else []
        for k, u in enumerate(chosen):
            v, th = vm[near, u], float(tr["v_th"][u])
            lo = min(v.min(), 0)
            y = k + .72 * (np.clip(v, lo, th) - lo) / (th - lo)
            ax[3].plot(clock[near], y, color=TEXT, lw=1.2)
            ax[3].axhline(k + .72, color=MOTOR, lw=.9, ls=(0, (4, 3)))
            ax[3].vlines(clock[near & hid[:, u]], k + .72, k + .92, color=NEURAL, lw=1.8)
        ax[3].set_title("Membrane potential of selected active neurons (dashed box above)")
        ax[3].set(xlabel="time (s)", ylabel="neuron", yticks=np.arange(len(chosen)) + .36,
                  yticklabels=[f"#{u}" for u in chosen], xlim=(z0, z0 + zoom), ylim=(-.1, max(len(chosen), 1)))
        ax[3].legend(handles=[Line2D([], [], color=MOTOR, lw=1.2, ls=(0, (3, 2)), label="threshold"),
                              Line2D([], [], color=NEURAL, lw=0, marker="|", ms=8, mew=1.5, label="spike")],
                     loc="lower right", bbox_to_anchor=(1, 1), ncols=2, borderaxespad=0)

        for m, colour, _ in marks:
            both = close in meals                               # same ping: food above, danger below
            y0, y1 = (0, 1) if not both or m != close else (.5, 1) if colour == FOOD else (0, .5)
            for axis in ax:
                axis.axvspan(m * dt, (m + 1) * dt, y0, y1, color=colour, alpha=.22, lw=0, zorder=0)
        seen = {name: colour for _, colour, name in marks}
        fig.legend(handles=[plt.Rectangle((0, 0), 1, 1, color=c, alpha=.45, label=n) for n, c in seen.items()],
                   loc="outside upper left", ncols=2, fontsize=9.5,
                   title=f"Generation {int(tr['generation'])} champion, {t0:.1f}-{t0 + size * dt:.1f} s of its run",
                   title_fontproperties={"size": 12.5, "weight": "bold"}, alignment="left")
        fig.savefig(os.path.join(assets_dir, "spike_raster.png"), dpi=190)
        plt.close(fig)


def render_all(runs_dir="runs", assets_dir="assets"):
    """Write every README asset."""
    os.makedirs(assets_dir, exist_ok=True)
    for render in (hero_evolution, evolution_metrics, spike_raster, social_preview):
        render(runs_dir, assets_dir)


if __name__ == "__main__":
    render_all()
