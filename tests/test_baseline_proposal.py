import importlib.util
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("proposal", Path(__file__).resolve().parents[1] / "actions/slop-guard/read-proposal.py")
proposal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proposal)


class BaselineProposal(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.archive = self.root / "proposal.zip"
        self.output = self.root / "proposal.json"

    def bundle(self, files):
        with zipfile.ZipFile(self.archive, "w", compression=zipfile.ZIP_DEFLATED) as bundle:
            for name, data in files.items():
                bundle.writestr(name, data)

    def test_member_names_are_never_extracted(self):
        data = {"version": 1, "content": "baseline"}
        self.bundle({"../../outside.json": json.dumps(data)})
        proposal.read_proposal(self.archive, self.output)
        self.assertEqual(json.loads(self.output.read_text()), data)
        self.assertEqual(sorted(p.name for p in self.root.iterdir()), ["proposal.json", "proposal.zip"])

    def test_extra_members_invalid_json_and_oversized_payloads_fail_closed(self):
        for files in ({}, {"a.json": "{}", "b.json": "{}"}, {"a.json": "[]"},
                      {"a.json": "invalid"}, {"a.json": " " * (25 * 1024 * 1024 + 1)}):
            with self.subTest(names=list(files)):
                self.bundle(files)
                with self.assertRaises(ValueError):
                    proposal.read_proposal(self.archive, self.output)
                self.assertFalse(self.output.exists())

    def test_existing_output_is_never_overwritten(self):
        self.bundle({"proposal.json": "{}"})
        self.output.write_text("preserve")
        with self.assertRaises(FileExistsError):
            proposal.read_proposal(self.archive, self.output)
        self.assertEqual(self.output.read_text(), "preserve")
