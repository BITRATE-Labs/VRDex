"""Compare the packaged worker sources with the checkout without starting the image."""

import io
from pathlib import Path
import subprocess
import sys
import tarfile


def compare(archive, source):
    # Only checkout paths are opened. Reject missing, additional or linked files.
    paths = source.rglob("*") if source.is_dir() else [source]
    expected = {
        path.relative_to(source.parent).as_posix(): path
        for path in paths if not path.is_dir()
    }
    if not expected or source.is_symlink() or any(path.is_symlink() for path in expected.values()):
        raise ValueError(f"Invalid checkout sources in {source}")
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:") as package:
        for item in package:
            if item.isdir():
                continue
            path = expected.pop(item.name, None)
            if not path or item.type not in (tarfile.REGTYPE, tarfile.AREGTYPE):
                raise ValueError(f"Unexpected file or link in {source}")
            size = path.stat().st_size
            if item.size != size or package.extractfile(item).read(size + 1) != path.read_bytes():
                raise ValueError(f"Worker source does not match {path}")
    if expected:
        raise ValueError(f"Missing packaged source {next(iter(expected.values()))}")


def compare_path(container, installed, source):
    # Bound the entire tar stream, including headers, before parsing it.
    limit = 8 * 1024 * 1024
    with subprocess.Popen(
        ["docker", "cp", f"{container}:/app/{installed}", "-"], stdout=subprocess.PIPE
    ) as copy:
        data = copy.stdout.read(limit + 1)
        if len(data) > limit:
            copy.kill()
            raise ValueError("Packaged worker sources exceed 8 MiB")
        if copy.wait():
            raise ValueError(f"Could not read {installed} from image")
    compare(data, source)


def verify(directory, image):
    root = Path(directory)
    paths = {
        "apps/discord-gateway": {
            name: root / name for name in ("src", "package.json", "tsconfig.json")
        },
        "workers/group-telemetry": {directory: root},
    }[directory]
    container = subprocess.check_output(
        ["docker", "create", "--pull=never", "--network", "none", "--platform", "linux/amd64", image],
        text=True,
    ).strip()
    try:
        for installed, source in paths.items():
            compare_path(container, installed, source)
    finally:
        subprocess.run(["docker", "rm", "-v", container], check=True, stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    verify(*sys.argv[1:])
