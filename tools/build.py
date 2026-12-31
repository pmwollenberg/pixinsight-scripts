#!/usr/bin/env python3
"""Build the packages and updates.xri that PixInsight's updater reads.

To release a new version: replace the file in scripts/, raise its *_VERSION
constant, and run "python3 tools/build.py". Commit everything it writes.
"""
import datetime
import hashlib
import io
import pathlib
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
INDEX = ROOT / "updates.xri"
FOLDER = "PhilipScripts"           # the folder inside PixInsight's src/scripts
PLATFORM = "1.9.4:1.9.99"          # the PixInsight versions that get the packages

# Script name: what PixInsight shows about it.
SCRIPTS = {
    "FaintDetail": "Brings out faint nebula in noisy images such as OIII and SII.",
}


def make_zip(name, source):
    """The same source always gives the same bytes, so the checksum is stable."""
    buffer = io.BytesIO()
    entry = zipfile.ZipInfo(f"src/scripts/{FOLDER}/{name}/{name}.js", (2020, 1, 1, 0, 0, 0))
    entry.compress_type = zipfile.ZIP_DEFLATED
    entry.create_system = 3
    entry.external_attr = 0o100644 << 16
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(entry, source)
    return buffer.getvalue()


def contents(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def main():
    dates = {}
    if INDEX.exists():
        for package in ET.parse(INDEX).iter("package"):
            dates[package.get("fileName")] = package.get("releaseDate")
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d%H%M%S")

    root = ET.Element("xri", version="1.0")
    ET.SubElement(ET.SubElement(root, "description"), "p").text = "PixInsight scripts for astrophotography."
    platform = ET.SubElement(root, "platform", os="all", arch="noarch", version=PLATFORM)

    for name, summary in SCRIPTS.items():
        source = (ROOT / "scripts" / f"{name}.js").read_bytes().replace(b"\r\n", b"\n")
        version = re.search(rb'^const \w+_VERSION = "([\d.]+)";', source, re.M).group(1).decode()
        file_name = f"packages/{name}-{version}.zip"
        path = ROOT / file_name
        data = make_zip(name, source)
        if path.exists():
            if contents(path.read_bytes()) != contents(data):
                sys.exit(f"{name} changed but is still version {version}. Raise its version first.")
            data = path.read_bytes()
        else:
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(data)
        package = ET.SubElement(platform, "package", fileName=file_name,
                                sha1=hashlib.sha1(data).hexdigest(), type="script",
                                releaseDate=dates.get(file_name, now))
        ET.SubElement(package, "title").text = f"{name} {version}"
        ET.SubElement(ET.SubElement(package, "description"), "p").text = summary
        print(f"{name} {version}: {file_name}")

    ET.indent(root, "   ")
    INDEX.write_bytes(ET.tostring(root, encoding="UTF-8", xml_declaration=True) + b"\n")


if __name__ == "__main__":
    main()
