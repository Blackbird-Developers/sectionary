#!/usr/bin/env python3
"""Blimp's trainer (docs/AI.md).

Fine-tunes an open vision-language model on a snapshot of what people decided, and has a trained version (or the
untrained base model) answer a snapshot's items for `npm run ai -- bench`.

  python blimp_trainer.py train <snapshot> --base <model>@<revision> --out <run folder> [options]
  python blimp_trainer.py predict <snapshot> (--run <run folder> | --base <model>@<revision>) --out <file.jsonl>

It runs in AWS, in a SageMaker training job with an NVIDIA GPU: job.py is the entry point there, and
`npm run ai -- train` starts one. <snapshot> is a snapshot's folder: in a job, its "snapshot" channel, which SageMaker
fills from s3://<AI_BUCKET>/blimp/snapshots/<id>/ (`npm run ai -- export` puts it there). train learns from its
train.jsonl and predict answers its test.jsonl (--split train for the other one). The base model is named with
its revision, so a version always says exactly what it was trained from.

It trains LoRA: small matrices added to the model's language layers, while the base model stays as it is. With
--four-bit the base is held in 4 bits (QLoRA), for a GPU with less than about 20 GB.

A version answers with one word: "fine", or one of the faults in the snapshot. predict reads the chance of every
answer from the model's first word, so it never answers anything else, and writes a line per item:
  {"id": "r:...", "verdict": "problem", "issue": "overlay", "confidence": 0.93, "probabilities": {...}}

The run folder keeps the adapter and blimp-run.json: what it was trained from and how, the answers and hints it was
taught with, and its losses.

Screenshots: a snapshot names each block's screenshot and thumbnail by URL, or by key when the importer had no
public base URL. A key is fetched from --image-base (or TAGGER_IMAGE_BASE_URL / S3_PUBLIC_BASE_URL); a local path
or file: URL works too. Each picture is fetched once, into --cache (a folder in the machine's temporary files).

Only the standard library is imported at the top, so the tests run without PyTorch.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

RUN_FILE = "blimp-run.json"
ADAPTER = "adapter"
FINE = "fine"
# Where the model's turn ends (Qwen's chat format).
END = "<|im_end|>"
# Bump it when the prompt or the answers change: a version only understands the words it was taught with.
PROMPT_VERSION = 1
# The faults as the review screen puts them (ISSUES in web/src/lib/review-rules.ts), for the model to read.
HINTS = {
    "blank": "a failed or empty capture",
    "whole-page": "a full page cut as one block",
    "cut-mid-section": "starts or ends inside a section",
    "sliver": "a strip with no content",
    "overlay": "a cookie banner, popup or bot wall in the shot",
    "low-value": "nothing a user would learn from",
    "other": "something else is wrong with it",
}
# The image processor refuses a picture more than 200 times as long as it is wide. A thinner one (a sliver) is padded.
MAX_RATIO = 150
# Qwen3.5 reads 16-pixel patches merged 2 by 2: one token for every 32 x 32 pixels.
PIXELS_PER_TOKEN = 32 * 32
# The fewest pixels the model reads a picture at (Qwen3.5's own default: 64 tokens).
MIN_PIXELS = 65536
# LoRA goes on the language layers only: attention, the Gated DeltaNet projections and the feed-forward layers.
# The vision encoder stays as it is.
LORA_TARGETS = (
    r"model\.language_model\.layers\.\d+\."
    r"(self_attn\.(q|k|v|o)_proj|linear_attn\.(in_proj_qkv|in_proj_z|out_proj)|mlp\.(gate|up|down)_proj)"
)


# --- snapshots -------------------------------------------------------------------------------------------------------


def snapshot_folder(where: str) -> Path:
    """A snapshot's folder. Snapshots are kept in S3: a job is given one as its "snapshot" channel."""
    folder = Path(where)
    if folder.is_dir():
        return folder
    raise SystemExit(f"{where} is not a snapshot: there is no such folder")


def read_snapshot(where: str, split: str) -> tuple[dict, list[dict]]:
    folder = snapshot_folder(where)
    try:
        manifest = json.loads((folder / "manifest.json").read_text("utf-8"))
    except FileNotFoundError:
        raise SystemExit(f"{folder} is not a snapshot: it has no manifest.json (npm run ai -- export makes one)") from None
    lines = (folder / f"{split}.jsonl").read_text("utf-8").splitlines()
    return manifest, [json.loads(line) for line in lines if line.strip()]


def answers_of(issues: list[str]) -> list[str]:
    """What a version can answer: fine, or one of the faults."""
    return [FINE, *[issue for issue in issues if issue != FINE]]


def answer_of(example: dict, answers: list[str]) -> str:
    """The answer people gave for an example. The export already names each fault one of the answers."""
    label = example["label"]
    if label["verdict"] == "fine":
        return FINE
    issue = label.get("issue") or "other"
    return issue if issue in answers else "other"


# --- the prompt ------------------------------------------------------------------------------------------------------


def plural(n: int, word: str) -> str:
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


def describe(example: dict) -> str:
    """The block and its page in words: what the picture alone does not show, such as how tall the block really is."""
    b, p = example["block"], example["page"]
    page = [
        p.get("type") or "unknown type",
        p.get("platform") or "unknown platform",
        f"cut by {p['cut']}" if p.get("cut") else "cut unknown",
        b["viewport"],
    ]
    if p.get("height"):
        page.append(f"{p['height']} px tall")
    block = (
        f"{b.get('type') or 'untyped'}, number {b['index'] + 1} on the page, {b['width']} x {b['height']} px, "
        f"{b['top']} px from the top, {plural(b['images'], 'image')}, {plural(b['videos'], 'video')}"
    )
    text = json.dumps(b["text"], ensure_ascii=False) if b.get("text") else "none"
    return f"Page: {', '.join(page)}.\nBlock: {block}.\nText: {text}"


def prompt_of(example: dict, answers: list[str], hints: dict[str, str] = HINTS) -> str:
    choices = "\n".join(f"- {a}: {'nothing is wrong with it' if a == FINE else hints.get(a, a)}" for a in answers)
    return (
        "This is a screenshot of one block that Blimp's crawler cut from a page of an online store, "
        "for a library of store designs.\n"
        f"{describe(example)}\n\n"
        "Is something wrong with this block? Answer with one word from this list:\n"
        f"{choices}"
    )


def chat_text(processor, example: dict, answers: list[str], hints: dict[str, str] = HINTS) -> str:
    """The prompt in the model's chat format, up to where its answer starts (without thinking first)."""
    messages = [{"role": "user", "content": [{"type": "image"}, {"type": "text", "text": prompt_of(example, answers, hints)}]}]
    return processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True, enable_thinking=False)


def first_tokens(tokenizer, answers: list[str]) -> list[int]:
    """The first token of every answer. They must all differ: predict reads an answer's chance from it."""
    firsts = [tokenizer(answer, add_special_tokens=False)["input_ids"][0] for answer in answers]
    by_token: dict[int, list[str]] = {}
    for answer, token in zip(answers, firsts):
        by_token.setdefault(token, []).append(answer)
    clashes = [" and ".join(group) for group in by_token.values() if len(group) > 1]
    if clashes:
        raise SystemExit(f"These answers start with the same token, so they cannot be told apart: {'; '.join(clashes)}")
    return firsts


# --- screenshots -----------------------------------------------------------------------------------------------------


def shot_of(example: dict, images: str) -> str:
    """The picture of the block the model sees: its thumbnail (what the rules read too), or its whole screenshot."""
    return example["image"] if images == "full" else (example.get("thumb") or example["image"])


class Shots:
    """Pictures named by URL, key or path. Each one is fetched once, into a cache folder."""

    def __init__(self, cache: Path, base: str | None = None):
        self.cache = Path(cache)
        base = base or os.environ.get("TAGGER_IMAGE_BASE_URL") or os.environ.get("S3_PUBLIC_BASE_URL") or ""
        self.base = base.rstrip("/") or None

    def source(self, ref: str) -> str:
        """Where a picture comes from: a URL to fetch, or a path on this machine."""
        if re.match(r"https?://", ref):
            return ref
        if ref.startswith("file:"):
            return urllib.request.url2pathname(urllib.parse.urlparse(ref).path)
        if Path(ref).is_file():
            return ref
        if self.base:
            return f"{self.base}/{ref.lstrip('/')}"
        raise ValueError(f"{ref} is a key, and there is no base URL to fetch it from (--image-base)")

    def path(self, ref: str) -> Path:
        src = self.source(ref)
        if not re.match(r"https?://", src):
            return Path(src)
        suffix = Path(urllib.parse.urlparse(src).path).suffix or ".img"
        cached = self.cache / f"{hashlib.sha256(src.encode()).hexdigest()[:40]}{suffix}"
        if not cached.exists():
            self.cache.mkdir(parents=True, exist_ok=True)
            part = cached.with_name(cached.name + ".part")
            part.write_bytes(self.get(src))
            part.replace(cached)
        return cached

    @staticmethod
    def get(url: str, attempts: int = 3) -> bytes:
        """A picture's bytes. A failed fetch is tried again, after 1 then 2 seconds; a missing picture is not."""
        request = urllib.request.Request(url, headers={"User-Agent": "blimp-trainer"})
        for attempt in range(1, attempts + 1):
            try:
                with urllib.request.urlopen(request, timeout=60) as response:
                    return response.read()
            except urllib.error.HTTPError as error:
                error.close()  # it holds the server's reply open
                if error.code < 500 or attempt == attempts:
                    raise
            except OSError:
                if attempt == attempts:
                    raise
            time.sleep(attempt)
        raise AssertionError("unreachable")


def default_cache() -> Path:
    return Path(os.environ.get("BLIMP_IMAGE_CACHE") or Path(tempfile.gettempdir()) / "blimp-images")


def fetch(shots: Shots, examples: list[dict], images: str) -> tuple[list[tuple[dict, Path]], list[dict]]:
    """Every example with its picture on disk, and the ones whose picture could not be had (and why)."""
    found, unread = [], []
    for n, example in enumerate(examples, 1):
        try:
            found.append((example, shots.path(shot_of(example, images))))
        except Exception as error:  # a missing or unreachable picture leaves that example out, and says so
            unread.append({"id": example["id"], "why": str(error)[:200]})
        if n % 200 == 0:
            log(f"  fetched {n} of {len(examples)} pictures")
    return found, unread


def padded_size(width: int, height: int, max_ratio: int = MAX_RATIO) -> tuple[int, int]:
    """The size a picture is padded to so that neither side is more than max_ratio times the other."""
    if width > height * max_ratio:
        return width, math.ceil(width / max_ratio)
    if height > width * max_ratio:
        return math.ceil(height / max_ratio), height
    return width, height


def open_shot(path: Path):
    from PIL import Image

    with Image.open(path) as picture:
        picture.load()
        rgb = picture.convert("RGB")
    size = padded_size(*rgb.size)
    if size == rgb.size:
        return rgb
    # Grey, so the padding does not look like a blank capture.
    canvas = Image.new("RGB", size, (128, 128, 128))
    canvas.paste(rgb, ((size[0] - rgb.size[0]) // 2, (size[1] - rgb.size[1]) // 2))
    return canvas


# --- the model -------------------------------------------------------------------------------------------------------


def split_base(base: str) -> tuple[str, str]:
    name, _, revision = base.partition("@")
    if not name or not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise SystemExit(
            f"--base takes <model>@<revision> with the revision's full 40-character commit, not {base}: "
            "a version has to say exactly what it was trained from"
        )
    return name, revision


def load_base(base: str, four_bit: bool):
    """The base model on the GPU, and its processor (which turns a picture and a prompt into the model's input)."""
    import torch
    from transformers import AutoModelForImageTextToText, AutoProcessor

    if not torch.cuda.is_available():
        raise SystemExit("There is no GPU here: training and answering need an NVIDIA GPU with CUDA.")
    name, revision = split_base(base)
    # use_kernels=False: no compiled kernels fetched from the Hugging Face Hub at load time; the model's own PyTorch code runs.
    options = {"revision": revision, "dtype": torch.bfloat16, "device_map": {"": 0}, "use_kernels": False}
    if four_bit:
        from transformers import BitsAndBytesConfig

        options["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=torch.bfloat16,
            llm_int8_skip_modules=["visual", "lm_head"],
        )
    log(f"Loading {name} at {revision[:12]}{' in 4 bits' if four_bit else ''}…")
    processor = AutoProcessor.from_pretrained(name, revision=revision)
    model = AutoModelForImageTextToText.from_pretrained(name, **options)
    log(f"  loaded: {gpu_gb():.1f} GB on the GPU")
    return model, processor


def add_lora(model, rank: int, alpha: int, dropout: float):
    from peft import LoraConfig, get_peft_model

    # Recompute each layer's activations on the way back instead of keeping them: slower, and far less memory.
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    config = LoraConfig(r=rank, lora_alpha=alpha, lora_dropout=dropout, target_modules=LORA_TARGETS, bias="none")
    model = get_peft_model(model, config)
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    log(f"  LoRA rank {rank}: {trainable / 1e6:.1f}M parameters to train")
    return model


def encode(processor, text: str, image, max_pixels: int, answer: str | None = None):
    """The model's input for one picture and prompt, followed (to train) by the answer. Returns it with the
    number of tokens at its end that are the answer."""
    inputs = processor(
        text=[text + (answer or "")],
        images=[image],
        images_kwargs={"size": {"shortest_edge": MIN_PIXELS, "longest_edge": max_pixels}},
        return_tensors="pt",
    )
    if not answer:
        return inputs, 0
    ids = processor.tokenizer(answer, add_special_tokens=False)["input_ids"]
    if inputs["input_ids"][0, -len(ids):].tolist() != ids:
        raise RuntimeError(f"The answer {answer!r} reads differently after the prompt than on its own")
    return inputs, len(ids)


# --- training --------------------------------------------------------------------------------------------------------


def warm_cosine(step: int, warmup: int, total: int, floor: float = 0.1) -> float:
    """The share of the learning rate at an optimizer step: up over the warmup, then down along a cosine to floor."""
    if step < warmup:
        return (step + 1) / warmup
    progress = min(1.0, (step - warmup) / max(1, total - warmup))
    return floor + (1 - floor) * 0.5 * (1 + math.cos(math.pi * progress))


def train(
    snapshot: str,
    *,
    base: str,
    out: Path,
    epochs: int = 2,
    lr: float = 1e-4,
    rank: int = 16,
    accum: int = 8,
    max_image_tokens: int = 384,
    images: str = "thumb",
    four_bit: bool = False,
    limit: int | None = None,
    seed: int = 0,
    image_base: str | None = None,
    cache: Path | None = None,
    log_every: int = 10,
) -> dict:
    import torch
    import torch.nn.functional as F

    out = Path(out)
    if (out / RUN_FILE).exists():
        raise SystemExit(f"{out} already holds a run: train into a new folder")
    if max_image_tokens < MIN_PIXELS // PIXELS_PER_TOKEN:
        raise SystemExit(f"--max-image-tokens takes {MIN_PIXELS // PIXELS_PER_TOKEN} or more")
    manifest, examples = read_snapshot(snapshot, "train")
    answers = answers_of(manifest["issues"])
    random.Random(seed).shuffle(examples)
    if limit:
        examples = examples[:limit]
    log(f"Snapshot {manifest['id']}: {len(examples)} training examples. Fetching their pictures…")
    items, unread = fetch(Shots(cache or default_cache(), image_base), examples, images)
    if unread:
        log(f"  {len(unread)} pictures could not be had; those examples are left out (blimp-run.json lists the first 100)")
    if not items:
        raise SystemExit("There is nothing to train on.")

    torch.manual_seed(seed)
    model, processor = load_base(base, four_bit)
    first_tokens(processor.tokenizer, answers)
    model = add_lora(model, rank, 2 * rank, 0.05)
    model.train()
    params = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(params, lr=lr, weight_decay=0.0)
    total = math.ceil(len(items) / accum) * epochs
    warmup = max(1, round(total * 0.05))
    schedule = torch.optim.lr_scheduler.LambdaLR(optimizer, lambda step: warm_cosine(step, warmup, total))
    max_pixels = max_image_tokens * PIXELS_PER_TOKEN

    run = {
        "trainer": "platform/trainer/blimp_trainer.py",
        "promptVersion": PROMPT_VERSION,
        "base": base,
        "fourBit": four_bit,
        "snapshot": manifest["id"],
        "answers": answers,
        "hints": {a: HINTS.get(a, a) for a in answers if a != FINE},
        "options": {
            "epochs": epochs, "lr": lr, "rank": rank, "alpha": 2 * rank, "dropout": 0.05, "accum": accum,
            "maxImageTokens": max_image_tokens, "images": images, "seed": seed, "limit": limit,
        },
        "examples": len(items),
        "unreadCount": len(unread),
        "unread": unread[:100],
        "steps": 0,
        "losses": [],
        "gpu": torch.cuda.get_device_name(0),
        "libraries": libraries(),
        "made": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    log(f"Training: {len(items)} examples, {epochs} epochs, {total} steps of {accum} examples")
    started = time.time()
    step = 0
    for epoch in range(epochs):
        order = items[:]
        random.Random(seed * 1000 + epoch).shuffle(order)
        tally = weighed = 0.0
        for g in range(0, len(order), accum):
            group = order[g:g + accum]
            group_weight = sum(example["weight"] for example, _ in group)
            for example, path in group:
                answer = answer_of(example, answers) + END
                inputs, tail = encode(processor, chat_text(processor, example, answers), open_shot(path), max_pixels, answer)
                inputs = inputs.to(model.device)
                with torch.autocast("cuda", dtype=torch.bfloat16):
                    # Only the logits that predict the answer: the rest of the vocabulary-wide output is never made.
                    output = model(**inputs, logits_to_keep=tail + 1, use_cache=False)
                loss = F.cross_entropy(output.logits[0, :-1].float(), inputs["input_ids"][0, -tail:])
                (loss * example["weight"] / group_weight).backward()
                tally += loss.item() * example["weight"]
                weighed += example["weight"]
            torch.nn.utils.clip_grad_norm_(params, 1.0)
            optimizer.step()
            schedule.step()
            optimizer.zero_grad(set_to_none=True)
            step += 1
            if step % log_every == 0 or step == total:
                average = tally / max(weighed, 1e-9)
                run["losses"].append([step, round(average, 5)])
                done = min(len(items) * epoch + g + len(group), len(items) * epochs)
                log(
                    f"  epoch {epoch + 1}/{epochs}, step {step}/{total}: loss {average:.4f}, "
                    f"lr {schedule.get_last_lr()[0]:.2e}, {done / (time.time() - started):.2f} examples/s, "
                    f"GPU peak {torch.cuda.max_memory_allocated() / 1e9:.1f} GB"
                )
                tally = weighed = 0.0
        run.update(steps=step, seconds=round(time.time() - started), peakGpuGB=round(torch.cuda.max_memory_allocated() / 1e9, 2))
        model.save_pretrained(out / ADAPTER)
        write_json(out / RUN_FILE, run)
        log(f"  epoch {epoch + 1} done; adapter saved in {out / ADAPTER}")
    log(f"Trained in {run['seconds'] / 60:.1f} minutes.")
    return run


# --- answering -------------------------------------------------------------------------------------------------------


def prediction(item_id: str, answers: list[str], probabilities: list[float]) -> dict:
    """A line of predictions.jsonl: the likeliest answer, its chance, and every answer's chance."""
    best = max(range(len(answers)), key=probabilities.__getitem__)
    answer = answers[best]
    return {
        "id": item_id,
        "verdict": "fine" if answer == FINE else "problem",
        "issue": None if answer == FINE else answer,
        "confidence": round(probabilities[best], 4),
        "probabilities": {a: round(p, 4) for a, p in zip(answers, probabilities)},
    }


def predict(
    snapshot: str,
    *,
    out: Path,
    run: Path | None = None,
    base: str | None = None,
    split: str = "test",
    four_bit: bool | None = None,
    images: str | None = None,
    max_image_tokens: int | None = None,
    limit: int | None = None,
    image_base: str | None = None,
    cache: Path | None = None,
) -> int:
    import torch

    manifest, examples = read_snapshot(snapshot, split)
    if run:
        trained = json.loads((Path(run) / RUN_FILE).read_text("utf-8"))
        if trained["promptVersion"] != PROMPT_VERSION:
            raise SystemExit(
                f"{run} was taught with prompt version {trained['promptVersion']}, and this trainer asks with version "
                f"{PROMPT_VERSION}: answer with the trainer it was trained with"
            )
        base, answers, hints = trained["base"], trained["answers"], trained["hints"]
        four_bit = trained["fourBit"] if four_bit is None else four_bit
        images = images or trained["options"]["images"]
        max_image_tokens = max_image_tokens or trained["options"]["maxImageTokens"]
    elif base:
        answers, hints = answers_of(manifest["issues"]), HINTS
    else:
        raise SystemExit("Say which version answers: --run <run folder>, or --base <model>@<revision> for the untrained model")
    four_bit, images, max_image_tokens = bool(four_bit), images or "thumb", max_image_tokens or 384
    if limit:
        examples = examples[:limit]
    log(f"Snapshot {manifest['id']}: answering its {len(examples)} {split} items. Fetching their pictures…")
    items, unread = fetch(Shots(cache or default_cache(), image_base), examples, images)
    if unread:
        log(f"  {len(unread)} pictures could not be had: those items get no answer, and the bench counts them wrong")

    model, processor = load_base(base, four_bit)
    if run:
        from peft import PeftModel

        model = PeftModel.from_pretrained(model, Path(run) / ADAPTER)
    model.eval()
    firsts = first_tokens(processor.tokenizer, answers)
    max_pixels = max_image_tokens * PIXELS_PER_TOKEN
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    started = time.time()
    with torch.inference_mode(), out.open("w", encoding="utf-8") as file:
        for n, (example, path) in enumerate(items, 1):
            inputs, _ = encode(processor, chat_text(processor, example, answers, hints), open_shot(path), max_pixels)
            inputs = inputs.to(model.device)
            with torch.autocast("cuda", dtype=torch.bfloat16):
                logits = model(**inputs, logits_to_keep=1, use_cache=False).logits[0, -1]
            probabilities = torch.softmax(logits[firsts].float(), dim=-1).tolist()
            file.write(json.dumps(prediction(example["id"], answers, probabilities)) + "\n")
            if n % 50 == 0:
                log(f"  {n} of {len(items)} answered, {n / (time.time() - started):.2f} items/s")
    log(f"Answered {len(items)} items into {out}.")
    return len(items)


# --- the rest --------------------------------------------------------------------------------------------------------


def gpu_gb() -> float:
    import torch

    return torch.cuda.memory_allocated() / 1e9


def free_gpu() -> None:
    """Let go of what a finished step left on the GPU (a trained model, its optimizer), before the next one loads."""
    import gc

    gc.collect()
    try:
        import torch
    except ImportError:
        return
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def utf8_output() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def libraries() -> dict:
    from importlib.metadata import PackageNotFoundError, version

    found = {}
    for name in ("torch", "transformers", "peft", "accelerate", "bitsandbytes"):
        try:
            found[name] = version(name)
        except PackageNotFoundError:
            pass
    return found


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def log(line: str) -> None:
    print(line, flush=True)


def main(argv: list[str] | None = None) -> None:
    utf8_output()
    parser = argparse.ArgumentParser(prog="blimp_trainer", description="Blimp's trainer (docs/AI.md)")
    commands = parser.add_subparsers(dest="command", required=True)

    def shared(command):
        command.add_argument("snapshot", help="the snapshot's folder")
        command.add_argument("--four-bit", action="store_true", default=None, help="hold the base model in 4 bits, for a small GPU")
        command.add_argument("--images", choices=["thumb", "full"], help="the thumbnail (the default) or the whole screenshot")
        command.add_argument("--max-image-tokens", type=int, help="how many tokens a picture may take (384)")
        command.add_argument("--limit", type=int, help="only this many items, to try things out")
        command.add_argument("--image-base", help="the URL that screenshot keys are under")
        command.add_argument("--cache", type=Path, help="where fetched pictures are kept (blimp-images in the temporary files)")

    t = commands.add_parser("train", help="fine-tune the base model on the snapshot's train.jsonl")
    shared(t)
    t.add_argument("--base", required=True, help="<model>@<revision>, e.g. Qwen/Qwen3.5-4B@851bf6e8…")
    t.add_argument("--out", required=True, type=Path, help="a new folder for the run")
    t.add_argument("--epochs", type=int, default=2)
    t.add_argument("--lr", type=float, default=1e-4)
    t.add_argument("--rank", type=int, default=16)
    t.add_argument("--accum", type=int, default=8, help="examples per optimizer step")
    t.add_argument("--seed", type=int, default=0)

    p = commands.add_parser("predict", help="answer the snapshot's items, a line each, for npm run ai -- bench")
    shared(p)
    p.add_argument("--run", type=Path, help="a run folder train made")
    p.add_argument("--base", help="<model>@<revision>, to have the untrained model answer")
    p.add_argument("--split", choices=["test", "train"], default="test")
    p.add_argument("--out", required=True, type=Path, help="the predictions file to write")

    args = parser.parse_args(argv)
    common = dict(limit=args.limit, image_base=args.image_base, cache=args.cache)
    if args.command == "train":
        train(
            args.snapshot, base=args.base, out=args.out, epochs=args.epochs, lr=args.lr, rank=args.rank, accum=args.accum,
            max_image_tokens=args.max_image_tokens or 384, images=args.images or "thumb", four_bit=bool(args.four_bit),
            seed=args.seed, **common,
        )
    else:
        predict(
            args.snapshot, out=args.out, run=args.run, base=args.base, split=args.split, four_bit=args.four_bit,
            images=args.images, max_image_tokens=args.max_image_tokens, **common,
        )


if __name__ == "__main__":
    main()
