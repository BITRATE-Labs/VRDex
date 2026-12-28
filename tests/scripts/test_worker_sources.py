import io
from pathlib import Path
import tarfile
import tempfile
import unittest

from scripts.verify_worker_sources import compare


def package(*entries):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:") as archive:
        for name, body in entries:
            item = tarfile.TarInfo(name)
            if body is None:
                item.type = tarfile.SYMTYPE
                item.linkname = "outside"
                archive.addfile(item)
            else:
                item.size = len(body)
                archive.addfile(item, io.BytesIO(body))
    return data.getvalue()


class WorkerSourcesTest(unittest.TestCase):
    def test_matches_file_and_directory(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work) / "src"
            root.mkdir()
            source = root / "worker.ts"
            source.write_bytes(b"good")
            compare(package(("worker.ts", b"good")), source)
            compare(package(("src/worker.ts", b"good")), root)

    def test_refuses_mismatched_sources(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work) / "src"
            root.mkdir()
            (root / "worker.ts").write_bytes(b"good")
            expected = ("src/worker.ts", b"good")
            for reason, data in {
                "same length, different code": package(("src/worker.ts", b"oops")),
                "missing": package(),
                "additional": package(expected, ("src/extra.ts", b"")),
                "duplicate": package(expected, expected),
                "link": package(("src/worker.ts", None)),
                "unexpected path": package(expected, ("../outside", b"")),
            }.items():
                with self.subTest(reason=reason), self.assertRaises(ValueError):
                    compare(data, root)
