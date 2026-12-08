"""Tests for Blimp's trainer (docs/AI.md) that need no GPU and no PyTorch: the standard library only.

  python -m unittest discover -s platform/trainer      (or npm run test:trainer in platform/)
"""

from __future__ import annotations

import http.server
import json
import os
import tarfile
import tempfile
import threading
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

import blimp_trainer as t
import job

ISSUES = ["blank", "whole-page", "cut-mid-section", "sliver", "overlay", "low-value", "other"]
REVISION = "851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a"


def example(**changes) -> dict:
    e = {
        "id": "r:1",
        "split": "train",
        "image": "https://cdn.test/blocks/d-03-hero.webp",
        "thumb": "https://cdn.test/blocks/d-03-hero_thumb.webp",
        "block": {"id": "b1", "type": "hero", "viewport": "desktop", "index": 3, "top": 900, "height": 640, "width": 1440,
                  "images": 1, "videos": 0, "text": "New season. Shop the collection"},
        "page": {"host": "brand.test", "url": "https://brand.test/", "type": "home", "platform": "shopify",
                 "cut": "shopify-sections", "height": 7200},
        "label": {"verdict": "problem", "issue": "overlay"},
        "why": None,
        "weight": 1,
        "at": "2026-12-01T10:14:03.000Z",
    }
    e.update(changes)
    return e


class Answers(unittest.TestCase):
    def test_fine_comes_first_then_the_faults(self):
        self.assertEqual(t.answers_of(ISSUES), ["fine", *ISSUES])
        self.assertEqual(t.answers_of(["fine", "blank"]), ["fine", "blank"])

    def test_the_answer_people_gave(self):
        answers = t.answers_of(ISSUES)
        self.assertEqual(t.answer_of(example(), answers), "overlay")
        self.assertEqual(t.answer_of(example(label={"verdict": "fine", "issue": None}), answers), "fine")
        self.assertEqual(t.answer_of(example(label={"verdict": "problem", "issue": None}), answers), "other")
        self.assertEqual(t.answer_of(example(label={"verdict": "problem", "issue": "made-up"}), answers), "other")


class Prompt(unittest.TestCase):
    def test_the_prompt_word_for_word(self):
        # The words a version is taught with. Changing them means a new PROMPT_VERSION.
        self.assertEqual(t.PROMPT_VERSION, 1)
        self.assertEqual(
            t.prompt_of(example(), t.answers_of(ISSUES)),
            "This is a screenshot of one block that Blimp's crawler cut from a page of an online store, for a library "
            "of store designs.\n"
            "Page: home, shopify, cut by shopify-sections, desktop, 7200 px tall.\n"
            "Block: hero, number 4 on the page, 1440 x 640 px, 900 px from the top, 1 image, 0 videos.\n"
            'Text: "New season. Shop the collection"\n'
            "\n"
            "Is something wrong with this block? Answer with one word from this list:\n"
            "- fine: nothing is wrong with it\n"
            "- blank: a failed or empty capture\n"
            "- whole-page: a full page cut as one block\n"
            "- cut-mid-section: starts or ends inside a section\n"
            "- sliver: a strip with no content\n"
            "- overlay: a cookie banner, popup or bot wall in the shot\n"
            "- low-value: nothing a user would learn from\n"
            "- other: something else is wrong with it",
        )

    def test_what_is_unknown_says_so(self):
        e = example()
        e["block"] = {**e["block"], "type": None, "text": "", "images": 2, "videos": 1}
        e["page"] = {**e["page"], "type": None, "platform": None, "cut": None, "height": None}
        self.assertEqual(
            t.describe(e),
            "Page: unknown type, unknown platform, cut unknown, desktop.\n"
            "Block: untyped, number 4 on the page, 1440 x 640 px, 900 px from the top, 2 images, 1 video.\n"
            "Text: none",
        )

    def test_text_is_quoted_as_it_is(self):
        e = example()
        e["block"] = {**e["block"], "text": 'Say "hi" — ça va'}
        self.assertIn('Text: "Say \\"hi\\" — ça va"', t.describe(e))

    def test_answers_must_start_differently(self):
        class Tokenizer:
            def __init__(self, first):
                self.first = first

            def __call__(self, text, add_special_tokens=False):
                return {"input_ids": [self.first(text), 99]}

        answers = t.answers_of(ISSUES)
        distinct = lambda s: len(s) * 1000 + ord(s[0])  # noqa: E731
        self.assertEqual(t.first_tokens(Tokenizer(distinct), answers), [distinct(a) for a in answers])
        with self.assertRaises(SystemExit) as raised:
            t.first_tokens(Tokenizer(lambda s: ord(s[0])), answers)  # overlay and other both start with "o"
        self.assertIn("overlay and other", str(raised.exception))
        with self.assertRaises(SystemExit) as raised:
            t.first_tokens(Tokenizer(lambda s: 1 if s in ("sliver", "low-value") else distinct(s)), answers)
        self.assertEqual(str(raised.exception).split(": ")[-1], "sliver and low-value")


class Pictures(unittest.TestCase):
    def test_the_thumbnail_unless_the_whole_screenshot(self):
        self.assertEqual(t.shot_of(example(), "thumb"), "https://cdn.test/blocks/d-03-hero_thumb.webp")
        self.assertEqual(t.shot_of(example(thumb=None), "thumb"), "https://cdn.test/blocks/d-03-hero.webp")
        self.assertEqual(t.shot_of(example(), "full"), "https://cdn.test/blocks/d-03-hero.webp")

    def test_where_a_picture_comes_from(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.dict(os.environ, {"TAGGER_IMAGE_BASE_URL": "", "S3_PUBLIC_BASE_URL": ""}):
            local = Path(folder) / "a.png"
            local.write_bytes(b"png")
            shots = t.Shots(Path(folder) / "cache", "https://cdn.test/")
            self.assertEqual(shots.source("https://x.test/a.webp"), "https://x.test/a.webp")
            self.assertEqual(shots.source(str(local)), str(local))
            self.assertEqual(Path(shots.source(local.as_uri())), local)
            self.assertEqual(shots.source("/shop.test/home/blocks/d-00-hero.webp"), "https://cdn.test/shop.test/home/blocks/d-00-hero.webp")
            self.assertEqual(shots.path(str(local)), local)
            with self.assertRaisesRegex(ValueError, "no base URL"):
                t.Shots(Path(folder)).source("shop.test/home/blocks/d-00-hero.webp")

    def test_the_base_url_can_come_from_the_environment(self):
        with mock.patch.dict(os.environ, {"TAGGER_IMAGE_BASE_URL": "", "S3_PUBLIC_BASE_URL": "https://cdn.test"}):
            self.assertEqual(t.Shots(Path(".")).source("a/b.webp"), "https://cdn.test/a/b.webp")

    def test_a_picture_is_fetched_once(self):
        asked = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                asked.append(self.path)
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"webp-bytes")

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as folder:
                shots = t.Shots(Path(folder))
                url = f"http://127.0.0.1:{server.server_address[1]}/blocks/d-01.webp"
                first = shots.path(url)
                again = shots.path(url)
                self.assertEqual(first, again)
                self.assertEqual(first.suffix, ".webp")
                self.assertEqual(first.read_bytes(), b"webp-bytes")
                self.assertEqual(asked, ["/blocks/d-01.webp"])
        finally:
            server.shutdown()
            server.server_close()

    def test_a_busy_server_is_asked_again_but_a_missing_picture_is_not(self):
        asked = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                asked.append(self.path)
                status = 404 if self.path == "/gone.webp" else 503 if asked.count(self.path) == 1 else 200
                self.send_response(status)
                self.end_headers()
                if status == 200:
                    self.wfile.write(b"webp-bytes")

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as folder, mock.patch.object(t.time, "sleep") as slept:
                shots = t.Shots(Path(folder))
                base = f"http://127.0.0.1:{server.server_address[1]}"
                self.assertEqual(shots.path(f"{base}/busy.webp").read_bytes(), b"webp-bytes")
                with self.assertRaises(urllib.error.HTTPError):
                    shots.path(f"{base}/gone.webp")
                self.assertEqual(asked, ["/busy.webp", "/busy.webp", "/gone.webp"])
                self.assertEqual([c.args for c in slept.call_args_list], [(1,)])
                self.assertEqual([p.name for p in Path(folder).iterdir() if p.suffix == ".part"], [])
        finally:
            server.shutdown()
            server.server_close()

    def test_it_gives_up_after_three_tries(self):
        with mock.patch.object(t.urllib.request, "urlopen", side_effect=OSError("connection reset")) as opened, \
                mock.patch.object(t.time, "sleep") as slept:
            with self.assertRaisesRegex(OSError, "connection reset"):
                t.Shots.get("https://cdn.test/a.webp")
        self.assertEqual(opened.call_count, 3)
        self.assertEqual([c.args for c in slept.call_args_list], [(1,), (2,)])

    def test_an_example_without_its_picture_is_left_out_and_listed(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.dict(os.environ, {"TAGGER_IMAGE_BASE_URL": "", "S3_PUBLIC_BASE_URL": ""}):
            local = Path(folder) / "a.png"
            local.write_bytes(b"png")
            found, unread = t.fetch(t.Shots(Path(folder)), [example(id="r:1", thumb=str(local)), example(id="r:2", thumb="no/base.webp")], "thumb")
            self.assertEqual([(e["id"], p) for e, p in found], [("r:1", local)])
            self.assertEqual([u["id"] for u in unread], ["r:2"])
            self.assertIn("no base URL", unread[0]["why"])

    def test_a_sliver_is_padded_to_a_shape_the_model_takes(self):
        self.assertEqual(t.padded_size(1440, 5), (1440, 10))
        self.assertEqual(t.padded_size(5, 1440), (10, 1440))
        self.assertEqual(t.padded_size(600, 4), (600, 4))  # exactly 150 to 1
        self.assertEqual(t.padded_size(600, 333), (600, 333))


class Training(unittest.TestCase):
    def test_the_base_model_names_its_revision(self):
        self.assertEqual(t.split_base(f"Qwen/Qwen3.5-4B@{REVISION}"), ("Qwen/Qwen3.5-4B", REVISION))
        for wrong in ("Qwen/Qwen3.5-4B", "Qwen/Qwen3.5-4B@main", "Qwen/Qwen3.5-4B@851bf6e8", f"@{REVISION}"):
            with self.assertRaises(SystemExit):
                t.split_base(wrong)

    def test_the_learning_rate_warms_up_then_falls_to_its_floor(self):
        shares = [t.warm_cosine(step, 4, 40) for step in range(40)]
        self.assertEqual(shares[:4], [0.25, 0.5, 0.75, 1.0])
        self.assertTrue(all(a >= b for a, b in zip(shares[3:], shares[4:])))
        self.assertAlmostEqual(t.warm_cosine(40, 4, 40), 0.1)
        self.assertAlmostEqual(t.warm_cosine(400, 4, 40), 0.1)

    def test_a_prediction_line(self):
        answers = t.answers_of(ISSUES)
        line = t.prediction("r:1", answers, [0.1, 0.0, 0.0, 0.0, 0.0, 0.81234, 0.0, 0.08766])
        self.assertEqual(line["verdict"], "problem")
        self.assertEqual(line["issue"], "overlay")
        self.assertEqual(line["confidence"], 0.8123)
        self.assertEqual(list(line["probabilities"]), answers)
        fine = t.prediction("b:2", answers, [0.6, 0.4, 0, 0, 0, 0, 0, 0])
        self.assertEqual((fine["verdict"], fine["issue"], fine["confidence"]), ("fine", None, 0.6))


class Snapshots(unittest.TestCase):
    def test_a_snapshot_folder_is_read(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "manifest.json").write_text(json.dumps({"id": "abc", "issues": ISSUES}))
            Path(folder, "train.jsonl").write_text(json.dumps(example()) + "\n\n" + json.dumps(example(id="r:2")) + "\n")
            Path(folder, "test.jsonl").write_text("")
            manifest, items = t.read_snapshot(folder, "train")
            self.assertEqual(manifest["id"], "abc")
            self.assertEqual([e["id"] for e in items], ["r:1", "r:2"])
            self.assertEqual(t.read_snapshot(folder, "test")[1], [])

    def test_a_folder_without_a_manifest_is_not_a_snapshot(self):
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaisesRegex(SystemExit, "no manifest.json"):
                t.read_snapshot(folder, "train")
        with self.assertRaisesRegex(SystemExit, "is not a snapshot"):
            t.snapshot_folder("0123456789ab")


class SageMakerJob(unittest.TestCase):
    def test_it_trains_then_answers_the_test_items(self):
        def trained(snapshot, *, out, **options):
            Path(out).mkdir(parents=True)
            Path(out, t.RUN_FILE).write_text('{"promptVersion": 1}')

        def answered(snapshot, *, out, **options):
            Path(out).write_text('{"id": "r:1", "verdict": "fine", "issue": null}\n')

        with tempfile.TemporaryDirectory() as folder, mock.patch.dict(os.environ, {
            "SM_CHANNEL_SNAPSHOT": str(Path(folder, "snapshot")), "SM_MODEL_DIR": str(Path(folder, "model")),
            "SM_OUTPUT_DATA_DIR": str(Path(folder, "output", "data")),
        }), mock.patch.object(job.trainer, "train", side_effect=trained) as train, \
                mock.patch.object(job.trainer, "predict", side_effect=answered) as predict:
            job.main([
                "--base", f"Qwen/Qwen3.5-4B@{REVISION}", "--epochs", "3", "--lr", "0.0002", "--rank", "8", "--accum", "4",
                "--max_image_tokens", "256", "--images", "full", "--four_bit", "1", "--seed", "5", "--image_base", "",
                "--something_sagemaker_adds", "x",
            ])
            model = Path(folder, "model")
            train.assert_called_once()
            args, kwargs = train.call_args
            self.assertEqual(args, (str(Path(folder, "snapshot")),))
            self.assertEqual({k: v for k, v in kwargs.items() if k != "cache"}, {
                "base": f"Qwen/Qwen3.5-4B@{REVISION}", "out": model, "epochs": 3, "lr": 0.0002, "rank": 8, "accum": 4,
                "max_image_tokens": 256, "images": "full", "four_bit": True, "seed": 5, "limit": None, "image_base": None,
            })
            predict.assert_called_once()
            self.assertEqual(predict.call_args.kwargs["run"], model)
            self.assertEqual(predict.call_args.kwargs["out"], model / "predictions.jsonl")
            self.assertTrue(os.environ["HF_HOME"])
            # What bench reads, in output.tar.gz: the run's record and the answers, the same as beside the adapter.
            results = Path(folder, "output", "data")
            self.assertEqual(sorted(p.name for p in results.iterdir()), [t.RUN_FILE, "predictions.jsonl"])
            for name in (t.RUN_FILE, "predictions.jsonl"):
                self.assertEqual(Path(results, name).read_text(), Path(model, name).read_text())

    def test_the_defaults(self):
        args = job.arguments(["--base", f"Qwen/Qwen3.5-4B@{REVISION}"])
        self.assertEqual((args.epochs, args.lr, args.rank, args.accum, args.max_image_tokens, args.images, args.four_bit, args.predict_only),
                         (2, 1e-4, 16, 8, 384, "thumb", 0, 0))

    def test_training_needs_the_base_model(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(job.tempfile, "gettempdir", return_value=folder), \
                mock.patch.object(job.trainer, "train") as train:
            with self.assertRaisesRegex(SystemExit, "--base is needed"):
                job.main(["--epochs", "2"])
            train.assert_not_called()

    def test_a_trained_version_answers_without_training(self):
        with tempfile.TemporaryDirectory() as folder:
            # The version's model.tar.gz as SageMaker packed the training job's SM_MODEL_DIR: the adapter, blimp-run.json
            # and the answers it gave then, the folder's files at the top.
            made = Path(folder, "made")
            (made / "adapter").mkdir(parents=True)
            (made / t.RUN_FILE).write_text('{"promptVersion": 1}')
            (made / "adapter" / "adapter_config.json").write_text("{}")
            (made / "predictions.jsonl").write_text("")
            channel = Path(folder, "channels", "model")
            channel.mkdir(parents=True)
            with tarfile.open(channel / "model.tar.gz", "w:gz") as tar:
                for path in sorted(made.rglob("*")):
                    tar.add(path, arcname=path.relative_to(made).as_posix(), recursive=False)
            seen = {}

            def answered(snapshot, *, out, run, **options):
                seen["run"] = sorted(p.relative_to(run).as_posix() for p in Path(run).rglob("*"))
                seen["options"] = options
                Path(out).write_text('{"id": "b:1", "verdict": "fine", "issue": null}\n')

            with mock.patch.dict(os.environ, {
                "SM_CHANNEL_SNAPSHOT": str(Path(folder, "channels", "snapshot")), "SM_CHANNEL_MODEL": str(channel),
                "SM_MODEL_DIR": str(Path(folder, "model")), "SM_OUTPUT_DATA_DIR": str(Path(folder, "output", "data")),
            }), mock.patch.object(job.tempfile, "gettempdir", return_value=str(Path(folder, "scratch"))), \
                    mock.patch.object(job.trainer, "train") as train, mock.patch.object(job.trainer, "predict", side_effect=answered) as predict:
                job.main(["--predict_only", "1", "--base", f"Qwen/Qwen3.5-4B@{REVISION}", "--sagemaker_program", "job.py"])
            train.assert_not_called()
            predict.assert_called_once()
            self.assertEqual(predict.call_args.args, (str(Path(folder, "channels", "snapshot")),))
            self.assertEqual(seen["run"], ["adapter", "adapter/adapter_config.json", t.RUN_FILE, "predictions.jsonl"])
            # It answers with the options it was trained with (its blimp-run.json), not the job's defaults.
            self.assertEqual({k: v for k, v in seen["options"].items() if k != "cache"}, {"limit": None, "image_base": None})
            self.assertEqual([p.name for p in Path(folder, "output", "data").iterdir()], ["predictions.jsonl"])
            self.assertFalse(Path(folder, "model").exists(), "it makes no version")

    def test_answering_needs_the_versions_weights(self):
        with tempfile.TemporaryDirectory() as folder:
            empty = Path(folder, "model")
            empty.mkdir()
            with self.assertRaisesRegex(SystemExit, "has no model.tar.gz"):
                job.unpack_version(empty, Path(folder, "version"))
            with tarfile.open(empty / "model.tar.gz", "w:gz") as tar:
                notes = Path(folder, "notes.txt")
                notes.write_text("not a version")
                tar.add(notes, arcname="notes.txt")
            with self.assertRaisesRegex(SystemExit, f"has no {t.RUN_FILE}"):
                job.unpack_version(empty, Path(folder, "version"))


if __name__ == "__main__":
    unittest.main()
