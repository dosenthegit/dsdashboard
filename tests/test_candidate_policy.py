import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('selector', Path(__file__).resolve().parents[1] / 'scripts/select-candidate.py')
selector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(selector)

class Policy(unittest.TestCase):
    def check(self, severity, fixed, allowed):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            for arch in ('amd64', 'arm64'):
                (path / f'{arch}-manifest.json').write_text(json.dumps({'config': {'digest': arch}}))
                (path / f'{arch}.json').write_text(json.dumps({'Metadata': {'ImageConfig': {'architecture': arch}, 'ImageID': arch}, 'Results': [{'Vulnerabilities': [{'Severity': severity, 'FixedVersion': fixed}] if arch == 'arm64' else []}]}))
            if allowed:
                selector.gate(path)
            else:
                with self.assertRaises(ValueError):
                    selector.gate(path)
    def test_unfixed_high(self): self.check('HIGH', '', True)
    def test_fixed_high(self): self.check('HIGH', '1.2', True)
    def test_unfixed_critical(self): self.check('CRITICAL', '', True)
    def test_fixed_critical(self): self.check('CRITICAL', '1.2', True)
    def test_medium(self): self.check('MEDIUM', '1.2', True)

    def test_severity_order(self):
        def score(**kwargs):
            return selector.severity_score(dict.fromkeys(("CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"), 0) | kwargs)
        self.assertLess(score(HIGH=2), score(CRITICAL=1))
        self.assertLess(score(MEDIUM=20), score(HIGH=1))
        self.assertLess(score(LOW=20), score(MEDIUM=1))
        self.assertLess(score(UNKNOWN=20), score(LOW=1))

    def test_rank(self):
        import hashlib
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for base, count in zip(selector.BASES, (3, 3)):
                reports = root / ('candidate-scan-reports-' + base)
                folder = root / ('verified-candidate-' + base)
                reports.mkdir(); folder.mkdir()
                for arch in ('amd64', 'arm64'):
                    (reports / f'{arch}-manifest.json').write_text(json.dumps({'config': {'digest': arch}}))
                    (reports / f'{arch}.json').write_text(json.dumps({'Metadata': {'ImageConfig': {'architecture': arch}, 'ImageID': arch}, 'Results': [{'Vulnerabilities': [{'Severity': 'HIGH', 'FixedVersion': '1.2'}] * count if arch == 'arm64' else []}]}))
                (folder / 'candidate.tar').write_bytes(base.encode())
                (folder / 'candidate.sha256').write_text(hashlib.sha256(base.encode()).hexdigest())
            selector.rank(root, root, root / 'winner')
            self.assertEqual((root / 'winner/candidate.tar').read_bytes(), b'26-alpine')
            (root / 'verified-candidate-26-alpine/candidate.tar').write_bytes(b'tampered')
            selector.rank(root, root, root / 'fallback')
            self.assertEqual((root / 'fallback/candidate.tar').read_bytes(), b'24-alpine')

if __name__ == '__main__': unittest.main()
