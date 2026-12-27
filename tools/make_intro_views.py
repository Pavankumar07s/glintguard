"""Makes the pictures of the first minute and the practice room (assets/r3/intro) from the design's sample files.

The files in assets/r3/views are not flat stills: each is a full turn (360 degrees) by 140 degrees, 60 of them above the
horizon, taken from 8 points on the way to the clock. A phone can't bend them while it draws, so they are bent here once:
  find.jpg       a cylinder, so that sliding it sideways is the same as turning. Verticals stay straight.
  practice.jpg   the same, all the way round
  walk-N.jpg     straight pictures with the lens always in the same place, so that growing one IS walking up to it
  clock, macro   cut to what is ever on the screen, each with a blurred copy (blurring on the phone is too slow)
  wave.png       a ring of round drops, white on nothing: the liquid that spreads from a find
Numbers used by the app are in src/r3/screens/intro/scene.ts; tools/r3-intro.test.mjs compares them with PRINTED sizes.

Run: python3 -I tools/make_intro_views.py
"""
import os

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets', 'r3')
OUT = os.path.join(ROOT, 'intro')
UP, TALL = 60.0, 140.0  # degrees above the horizon, and in all (camera-and-liquid.frag, euv)
F = 500.0  # dp: the sample room's lens on a 393 dp wide screen
WALK = [(2.55, 0.35, 1.5), (2.2, 0.55, 1.49), (1.8, 0.95, 1.46), (1.5, 1.45, 1.42), (1.38, 2.0, 1.35), (1.32, 2.5, 1.25), (1.3, 2.92, 1.1), (1.3, 3.28, 0.94)]
LENS = (1.304, 3.7965, 0.556)
FILES = ['0-middle', '1', '2', '3', '4', '5-beside-bed', '6', '7-at-the-clock']


def view(i):
    return np.asarray(Image.open(os.path.join(ROOT, 'views', f'bedroom-walk-{FILES[i]}.jpg')).convert('RGB'), np.float32) / 255


def sample(pic, yaw, pitch):
    """Colours in directions (degrees), smooth between pixels, joined at the back."""
    h, w = pic.shape[:2]
    x = ((yaw / 360 + 0.5) % 1) * w - 0.5
    y = np.clip((UP - pitch) / TALL * h - 0.5, 0, h - 1.001)
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = (x - x0)[..., None], (y - y0)[..., None]
    a, b = x0 % w, (x0 + 1) % w
    return (pic[y0, a] * (1 - fx) + pic[y0, b] * fx) * (1 - fy) + (pic[y0 + 1, a] * (1 - fx) + pic[y0 + 1, b] * fx) * fy


def torch(c, t):
    """The look of the prototype's camera in torch light, t = 0..1 (camera-and-liquid.frag, px)."""
    c = np.power(c, 1.04)
    dark = c * np.array([0.60, 0.61, 0.65])
    lit = c * np.array([1.62, 1.55, 1.42]) / np.sqrt(1 + 0.75 * c * c) + 0.012
    return dark + (lit - dark) * (t if np.isscalar(t) else t[..., None])


def save(c, name, q=84):
    im = c if isinstance(c, Image.Image) else Image.fromarray((np.clip(c, 0, 1) * 255 + 0.5).astype(np.uint8))
    path = os.path.join(OUT, name)
    im.save(path, quality=q, optimize=True, progressive=False)
    print(f'{name:16} {im.width} x {im.height}  {os.path.getsize(path) // 1024} kB  {im.width * im.height * 4 / 1e6:.1f} MB open')
    return im


def cylinder(pic, left, right, up, down, per_degree, t):
    """up and down: dp above and below the horizon at F."""
    k = per_degree * np.degrees(1) / F  # pixels for each dp
    w, h = round((right - left) * per_degree), round((up + down) * k)
    yaw = left + (np.arange(w) + 0.5) / per_degree
    pitch = np.degrees(np.arctan((up - (np.arange(h) + 0.5) / k) / F))
    return torch(sample(pic, *np.meshgrid(yaw, pitch)), t)


def straight(i, wider, per_dp):
    """What the phone sees from point i, looking 4 degrees above the lens, as in the prototype (tickOb)."""
    d = np.subtract(LENS, WALK[i])
    yaw, pitch = np.arctan2(d[0], d[1]), np.arctan2(d[2], np.hypot(d[0], d[1])) + np.radians(4)
    lens_y = 400 + F * np.tan(np.radians(4))
    # `wider` times the screen, round the lens
    w, h = round(393 * wider * per_dp), round(852 * wider * per_dp)
    x = 196.5 + ((np.arange(w) + 0.5) / w - 0.5) * 393 * wider
    y = lens_y + ((np.arange(h) + 0.5) / h * 852 - lens_y) * wider
    X, Y = np.meshgrid((x - 196.5) / F, (400 - y) / F)
    fwd, up = np.cos(pitch) - Y * np.sin(pitch), np.sin(pitch) + Y * np.cos(pitch)
    wx, wy = X * np.cos(yaw) + fwd * np.sin(yaw), fwd * np.cos(yaw) - X * np.sin(yaw)
    dirs = np.degrees(np.arctan2(wx, wy)), np.degrees(np.arctan2(up, np.hypot(wx, wy)))
    gx, gy = np.meshgrid(x - 196.5, y - 380)
    return torch(sample(view(i), *dirs), 0.78 * np.exp(-(gx ** 2 + gy ** 2) / 86000))


def cut(name, box, size, t):
    im = Image.open(os.path.join(ROOT, 'photos', name)).convert('RGB').crop(box).resize(size, Image.LANCZOS)
    c = np.asarray(im, np.float32) / 255
    return Image.fromarray((np.clip((c * c * 0.5 + c * 0.12) * (1 - t) + c * 1.05 * t, 0, 1) * 255 + 0.5).astype(np.uint8))


def wave(n=512, cell=17):
    rng = np.random.default_rng(3)
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    field = np.zeros((n, n), np.float32)
    for j in range(-1, n // cell + 2):
        for i in range(-1, n // cell + 2):
            cx, cy = (np.array([i, j]) + 0.5 + 0.24 * rng.uniform(-1, 1, 2)) * cell
            d = np.hypot(cx - n / 2, cy - n / 2) / (n / 2)
            e = np.exp(-((d - 0.72) / 0.17) ** 2) * (0.3 + 0.95 * rng.random())
            r = 0.6 * min(e, 1.1) * cell
            if r > 1.5:  # like the shader, a drop only melts into its neighbours
                field += np.maximum(0, r * r / ((xx - cx) ** 2 + (yy - cy) ** 2 + 3) - 0.16)
    a = np.clip((field - 0.92) / 0.22, 0, 1)
    rim = a * (1 - np.clip((field - 1.1) / 0.9, 0, 1))
    alpha = a * 0.42 + rim * 0.5
    return Image.merge('LA', (Image.new('L', (n, n), 255), Image.fromarray((np.clip(alpha, 0, 1) * 255).astype(np.uint8))))


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    save(cylinder(view(0), -50, 68, 440, 620, 9, 0.62), 'find.jpg')
    save(cylinder(view(0), -180, 180, 440, 560, 8, 0.5), 'practice.jpg', 80)
    for i, wider in [(2, 1.3), (3, 1.3), (4, 1.32), (5, 1.38), (6, 1.47), (7, 1.65)]:
        save(straight(i, wider, 0.95), f'walk-{i}.jpg')
    clock = save(cut('alarm-clock.jpg', (221, 480, 861, 1840), (512, 1088), 0.8), 'clock.jpg')
    save(clock.resize((128, 272), Image.LANCZOS).filter(ImageFilter.GaussianBlur(3.2)), 'clock-soft.jpg')
    macro = save(cut('lens-close-up.jpg', (57, 0, 637, 1060), (580, 1060), 1.0), 'macro.jpg', 88)
    save(macro.resize((145, 265), Image.LANCZOS).filter(ImageFilter.GaussianBlur(4)), 'macro-soft.jpg')
    im = wave()
    im.save(os.path.join(OUT, 'wave.png'), optimize=True)
    print('wave.png', im.size, os.path.getsize(os.path.join(OUT, 'wave.png')) // 1024, 'kB')
