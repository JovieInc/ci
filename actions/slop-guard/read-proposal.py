"""Read a bounded JSON member without extracting attacker-controlled ZIP paths."""
import json
import sys
import zipfile
from pathlib import Path


def read_proposal(archive, output):
    with zipfile.ZipFile(archive) as bundle:
        members = [item for item in bundle.infolist() if not item.is_dir()]
        if len(members) != 1 or members[0].file_size > 25 * 1024 * 1024:
            raise ValueError("expected one bounded proposal file")
        data = bundle.read(members[0])
    if not isinstance(json.loads(data), dict):
        raise ValueError("proposal must be a JSON object")
    with Path(output).open("xb") as destination:
        destination.write(data)


if __name__ == "__main__":
    read_proposal(*sys.argv[1:])
