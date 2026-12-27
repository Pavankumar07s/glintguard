"""Draws the app icon, the splash mark and the favicon from the Round 3 logo (assets/r3/icons/glintguard-green.svg).

  python3 -I tools/make_icon.py <output folder>     # then copy the PNGs over assets/, and run expo prebuild

The logo may be white, black or green, but its shape, tilt and proportions never change (handoff docs/04, Logo).
The handoff's own launcher icon is white on Night; ours is green, the app's colour, so it is told apart from the old blue one.
"""
import os
import subprocess
import sys

S = 1024
NIGHT, GREEN, WHITE = "#050807", "#2EE592", "#FFFFFF"
# one circle, one slit, one opening: paths from the handoff's glintguard-green.svg, 100 units wide
HOLE = "M50 0a50 50 0 1 0 0 100 50 50 0 0 0 0-100zM48 40a10 10 0 1 1 0 20 10 10 0 0 1 0-20z"


def mark(color, box):
    o, k = (S - box) / 2, box / 100
    return (f'<defs><clipPath id="m"><path clip-rule="evenodd" d="{HOLE}"/></clipPath></defs>'
            f'<g transform="translate({o} {o}) scale({k})"><g clip-path="url(#m)" fill="{color}">'
            '<path d="M77.4-14.5 18 112.3H-60V-14.5z"/><path d="M82-12.3H160V114.5H22.6z"/></g></g>')


night = f'<rect width="{S}" height="{S}" fill="{NIGHT}"/>'
ADAPTIVE = S * 50 / 108  # the handoff's ic_launcher_foreground: 50 of 108 dp
files = {
    "icon": night + mark(GREEN, S * 50 / 72),  # what a launcher shows of the adaptive one
    "android-icon-background": night,
    "android-icon-foreground": mark(GREEN, ADAPTIVE),
    "android-icon-monochrome": mark(WHITE, ADAPTIVE),
    "splash-icon": mark(GREEN, S),
}
out = os.path.abspath(sys.argv[1])
os.makedirs(out, exist_ok=True)
for name, body in files.items():
    page = os.path.join(out, name + ".html")
    with open(page, "w") as f:
        f.write(f'<body style="margin:0;background:transparent"><svg xmlns="http://www.w3.org/2000/svg" width="{S}" height="{S}">{body}</svg></body>')
    subprocess.run(["google-chrome", "--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
                    "--default-background-color=00000000", f"--window-size={S},{S}",
                    f"--screenshot={os.path.join(out, name)}.png", "file://" + page],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60, check=True)
    os.remove(page)
