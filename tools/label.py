"""Click the true lens position(s) on view 0 of each unlabelled scan.

Left click = add lens point, right click = undo, n = no lens in this scan (decoy-only),
Enter/space = save and next, q = quit.   Usage: python3 -I tools/label.py [host-name]
"""
import sys

import cv2
import numpy as np

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from scanio import all_scans, load_labels, save_labels  # noqa: E402

host = sys.argv[1] if len(sys.argv) > 1 else "unknown"
labels = load_labels()
for scan in all_scans():
    if scan.id in labels:
        continue
    v0 = scan.views[0]
    base = v0.lit_bgr if v0.lit_bgr is not None else cv2.cvtColor(v0.lit, cv2.COLOR_GRAY2BGR)
    diff = cv2.subtract(v0.lit, v0.unlit)
    pts: list[list[int]] = []
    W = base.shape[1]
    scale = min(1.0, 1600 / (2 * W))  # side-by-side view must fit the screen

    def on_mouse(ev, x, y, *_):
        if ev == cv2.EVENT_LBUTTONDOWN:
            pts.append([int(x / scale) % W, int(y / scale)])  # click either half
        elif ev == cv2.EVENT_RBUTTONDOWN and pts:
            pts.pop()

    cv2.namedWindow("label")
    cv2.setMouseCallback("label", on_mouse)
    while True:
        heat = cv2.applyColorMap(cv2.normalize(diff, None, 0, 255, cv2.NORM_MINMAX), cv2.COLORMAP_INFERNO)
        img = np.hstack([base, heat])
        for x, y in pts:
            cv2.circle(img, (x, y), 18, (0, 255, 0), 2)
            cv2.circle(img, (x + W, y), 18, (0, 255, 0), 2)
        cv2.putText(img, f"{scan.id}  lenses={len(pts)}  [click] add [n] none [enter] save [q] quit",
                    (10, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 255, 255), 2)
        cv2.imshow("label", cv2.resize(img, None, fx=scale, fy=scale))
        k = cv2.waitKey(30) & 0xFF
        if k in (13, 32):
            break
        if k == ord("n"):
            pts.clear()
            break
        if k == ord("q"):
            save_labels(labels)
            sys.exit(0)
    labels[scan.id] = {"host": host, "lenses": pts}
    save_labels(labels)
    print(scan.id, labels[scan.id])
cv2.destroyAllWindows()
