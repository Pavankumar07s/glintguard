"""Train the lens-vs-decoy crop classifier (MobileNetV3-Small, 3x64x64: torch-on, torch-off, difference).

Leave-one-scan-out evaluation: for each scan, train on the other scans and score this one, so every number
is on data the model never saw. Reports crop-level AUC and, more importantly, what happens to the app's
"look closer" flags when the classifier is used as a gate (p_lens >= threshold).

  python3 -I tools/train_crops.py            # LOSO evaluation
  python3 -I tools/train_crops.py --final    # train on everything, export data/crops/lens_cnn.onnx
"""
import math
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import numpy as np  # noqa: E402
import torch  # noqa: E402
import torch.nn as nn  # noqa: E402
import torchvision  # noqa: E402
from sklearn.metrics import roc_auc_score  # noqa: E402

from scanio import DATA  # noqa: E402

torch.manual_seed(0)
np.random.seed(0)
DEV = "cuda" if torch.cuda.is_available() else "cpu"


def make_model() -> nn.Module:
    try:
        w = torchvision.models.MobileNet_V3_Small_Weights.IMAGENET1K_V1
        m = torchvision.models.mobilenet_v3_small(weights=w)
    except Exception:  # offline: train from scratch
        m = torchvision.models.mobilenet_v3_small(weights=None)
    m.classifier[-1] = nn.Linear(m.classifier[-1].in_features, 1)
    return m


def augment(x: torch.Tensor) -> torch.Tensor:
    """x: Bx3x64x64 float in [0,1]. Flips, 90-degree rotations, brightness/gain jitter, small shifts."""
    if torch.rand(1) < 0.5:
        x = x.flip(3)
    if torch.rand(1) < 0.5:
        x = x.flip(2)
    k = int(torch.randint(0, 4, (1,)))
    x = torch.rot90(x, k, (2, 3))
    gain = 0.6 + 0.8 * torch.rand(x.shape[0], 1, 1, 1, device=x.device)
    x = (x * gain).clamp(0, 1)
    dx, dy = (int(v) for v in torch.randint(-4, 5, (2,)))
    x = torch.roll(x, shifts=(dy, dx), dims=(2, 3))
    return x


def train(X: np.ndarray, Y: np.ndarray, epochs: int = 12) -> nn.Module:
    m = make_model().to(DEV)
    xt = torch.tensor(X, dtype=torch.float32) / 255.0
    yt = torch.tensor(Y, dtype=torch.float32)
    pos = np.where(Y == 1)[0]
    neg = np.where(Y == 0)[0]
    opt = torch.optim.AdamW(m.parameters(), lr=1e-3, weight_decay=1e-4)
    lossf = nn.BCEWithLogitsLoss()
    m.train()
    for _ in range(epochs):
        # balanced batches: every positive (oversampled) + an equal-ish number of negatives
        for _ in range(max(1, len(neg) // 96)):
            bi = np.concatenate([np.random.choice(pos, 32), np.random.choice(neg, 64)])
            xb = augment(xt[bi].to(DEV))
            yb = yt[bi].to(DEV)
            opt.zero_grad()
            loss = lossf(m(xb).squeeze(1), yb)
            loss.backward()
            opt.step()
    m.eval()
    return m


@torch.no_grad()
def predict(m: nn.Module, X: np.ndarray) -> np.ndarray:
    out = []
    for i in range(0, len(X), 256):
        xb = torch.tensor(X[i:i + 256], dtype=torch.float32, device=DEV) / 255.0
        out.append(torch.sigmoid(m(xb).squeeze(1)).cpu().numpy())
    return np.concatenate(out)


def main():
    d = np.load(DATA / "crops" / "crops.npz", allow_pickle=True)
    X, Y, G, META = d["X"], d["Y"], d["G"], d["META"]
    if "--final" in sys.argv:
        m = train(X, Y)
        m.cpu()
        dummy = torch.zeros(1, 3, 64, 64)
        path = DATA / "crops" / "lens_cnn.onnx"
        torch.onnx.export(m, dummy, str(path), input_names=["crop"], output_names=["logit"], opset_version=17)
        print("exported", path)
        return

    P = np.zeros(len(Y))
    for sid in sorted(set(G)):
        tr, te = G != sid, G == sid
        if Y[tr].sum() == 0:
            continue
        m = train(X[tr], Y[tr])
        P[te] = predict(m, X[te])
        print(f"  fold {sid}: test pos {int(Y[te].sum())} neg {int((Y[te] == 0).sum())}", flush=True)
    print(f"\ncrop-level AUC (leave-one-scan-out): {roc_auc_score(Y, P):.3f}")

    # Track-level effect on the app's flags: a track's p_lens = mean over its crops.
    tracks = {}
    for i, (sid, tid, view, x, y, band, dropped) in enumerate(META):
        t = tracks.setdefault((sid, tid), {"y": Y[i], "p": [], "band": band})
        t["p"].append(P[i])
    flagged = [t for t in tracks.values() if t["band"] == "look_closer"]
    n_lens = sum(1 for t in tracks.values() if t["y"] == 1)
    print(f"tracks: {len(tracks)} ({n_lens} lens); currently flagged by the pipeline: {len(flagged)}")
    for thr in (0.0, 0.1, 0.2, 0.3, 0.5, 0.7):
        kept = [t for t in flagged if np.mean(t["p"]) >= thr]
        hits = sum(t["y"] for t in kept)
        fa = len(kept) - hits
        print(f"  gate p_lens >= {thr:.1f}: lens flags kept {hits}, false alarms {fa}")
    np.save(DATA / "crops" / "loso_p.npy", P)


if __name__ == "__main__":
    main()
