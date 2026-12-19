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
    def test_fixed_high(self): self.check('HIGH', '1.2', False)
    def test_unfixed_critical(self): self.check('CRITICAL', '', False)
    def test_fixed_critical(self): self.check('CRITICAL', '1.2', False)
    def test_medium(self): self.check('MEDIUM', '1.2', True)

if __name__ == '__main__': unittest.main()
