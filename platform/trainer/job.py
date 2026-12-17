#!/usr/bin/env python3
"""SageMaker's entry point for Blimp's trainer (docs/AI.md).

`npm run ai -- train` starts a SageMaker training job that runs this file in AWS's PyTorch image. It trains a
version on the snapshot in the job's "snapshot" channel, then has that version answer the snapshot's test items.
The adapter, blimp-run.json and predictions.jsonl go to SM_MODEL_DIR, which SageMaker packs into model.tar.gz in S3.
blimp-run.json and predictions.jsonl also go to SM_OUTPUT_DATA_DIR, which it packs into output.tar.gz beside it:
`npm run ai -- bench` reads the predictions from there, without fetching the adapter.

With --predict_only 1 it trains nothing: a version that is trained already answers. Its model.tar.gz, from the job
that trained it, is the job's "model" channel, and the items are the test.jsonl in its "snapshot" channel: new blocks
for `npm run ai -- check`, or a snapshot's test items when the weekly round scores the live version on a new
snapshot. predictions.jsonl goes to SM_OUTPUT_DATA_DIR alone.

SageMaker installs requirements.txt first and passes the job's hyperparameters as --name value.
"""

from __future__ import annotations

import argparse
import os
import shutil
import tarfile
import tempfile
from pathlib import Path

import blimp_trainer as trainer


def arguments(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="job")
    parser.add_argument("--base", default="")
    parser.add_argument("--epochs", type=int, default=2)
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument("--rank", type=int, default=16)
    parser.add_argument("--accum", type=int, default=8)
    parser.add_argument("--max_image_tokens", type=int, default=384)
    parser.add_argument("--images", choices=["thumb", "full"], default="thumb")
    parser.add_argument("--four_bit", type=int, default=0)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--image_base", default="")
    parser.add_argument("--predict_only", type=int, default=0)
    # SageMaker may pass more than these: they are not the trainer's.
    return parser.parse_known_args(argv)[0]


def unpack_version(channel: Path, into: Path) -> Path:
    """A trained version from its model.tar.gz in the "model" channel, unpacked: blimp-run.json and the adapter."""
    archives = sorted(Path(channel).glob("*.tar.gz"))
    if not archives:
        raise SystemExit(f"{channel} has no model.tar.gz: the model channel is the version's weights, from the job that trained it")
    into.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archives[0]) as tar:
        tar.extractall(into, filter="data")
    if not (into / trainer.RUN_FILE).is_file():
        raise SystemExit(f"{archives[0].name} has no {trainer.RUN_FILE}: it is not a version trainer.train made")
    return into


def main(argv: list[str] | None = None) -> None:
    trainer.utf8_output()
    args = arguments(argv)
    snapshot = os.environ.get("SM_CHANNEL_SNAPSHOT", "/opt/ml/input/data/snapshot")
    out = Path(os.environ.get("SM_MODEL_DIR", "/opt/ml/model"))
    results = Path(os.environ.get("SM_OUTPUT_DATA_DIR", "/opt/ml/output/data"))
    scratch = Path(tempfile.gettempdir())
    # The base model is fetched from Hugging Face at its pinned revision into the job's own disk, and goes with it.
    os.environ.setdefault("HF_HOME", str(scratch / "hf"))
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    common = {"limit": args.limit or None, "image_base": args.image_base or None, "cache": scratch / "blimp-images"}
    if args.predict_only:
        # The version answers as it was trained to: its base model, prompt and options are in its blimp-run.json.
        model = Path(os.environ.get("SM_CHANNEL_MODEL", "/opt/ml/input/data/model"))
        run = unpack_version(model, scratch / "version")
        results.mkdir(parents=True, exist_ok=True)
        trainer.predict(snapshot, out=results / "predictions.jsonl", run=run, **common)
        return
    if not args.base:
        raise SystemExit("--base is needed to train: the open model, with its revision")
    trainer.train(
        snapshot, base=args.base, out=out, epochs=args.epochs, lr=args.lr, rank=args.rank, accum=args.accum,
        max_image_tokens=args.max_image_tokens, images=args.images, four_bit=bool(args.four_bit), seed=args.seed, **common,
    )
    # The trained model and its optimizer go before the version is loaded again to answer: two copies would not fit.
    trainer.free_gpu()
    trainer.predict(snapshot, out=out / "predictions.jsonl", run=out, **common)
    results.mkdir(parents=True, exist_ok=True)
    for name in (trainer.RUN_FILE, "predictions.jsonl"):
        shutil.copyfile(out / name, results / name)


if __name__ == "__main__":
    main()
