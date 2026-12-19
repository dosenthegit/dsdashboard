"""Rank only candidates whose complete build, smoke and strict gates passed."""
import hashlib
import json
from pathlib import Path
import shutil
import sys

BASES = ('24-alpine', '26-alpine', '24-alpine3.22', '26-alpine3.22')


def scan_counts(reports):
    counts = dict.fromkeys(('CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'), 0)
    counts['HIGH_FIXABLE'] = 0
    for arch in ('amd64', 'arm64'):
        report = json.loads((reports / (arch + '.json')).read_text())
        manifest = json.loads((reports / (arch + '-manifest.json')).read_text())
        if (report['Metadata']['ImageConfig']['architecture'] != arch or
                report['Metadata']['ImageID'] != manifest['config']['digest']):
            raise ValueError('scan identity mismatch')
        if not isinstance(report['Results'], list) or not report['Results']:
            raise ValueError('missing scan results')
        for result in report['Results']:
            for vuln in result.get('Vulnerabilities') or []:
                counts[vuln['Severity']] += 1
                if vuln['Severity'] == 'HIGH':
                    fixed = vuln.get('FixedVersion', '')
                    if not isinstance(fixed, str):
                        raise ValueError('invalid FixedVersion')
                    if fixed.strip():
                        counts['HIGH_FIXABLE'] += 1
    return counts


def gate(reports):
    counts = scan_counts(reports)
    print(counts)
    if counts['CRITICAL'] or counts['HIGH_FIXABLE']:
        raise ValueError('CRITICAL or fixable HIGH vulnerability gate failed')
    if counts['HIGH']:
        print(f"::warning::{counts['HIGH']} HIGH findings without a reported fix across both platforms")
    return counts


def rank(scans, candidates, winner):
    eligible = []
    for base in BASES:
        folder = candidates / ('verified-candidate-' + base)
        reports = scans / ('candidate-scan-reports-' + base)
        try:
            counts = gate(reports)
            archive = folder / 'candidate.tar'
            expected = (folder / 'candidate.sha256').read_text().split()[0]
            with archive.open('rb') as stream:
                actual = hashlib.file_digest(stream, 'sha256').hexdigest()
            if expected != actual:
                raise ValueError('archive checksum mismatch')
            score = (counts['HIGH'], counts['MEDIUM'], counts['LOW'], counts['UNKNOWN'], not base.startswith('24-'), BASES.index(base))
            eligible.append((score, base, folder))
            print(base, counts, 'eligible')
        except (OSError, ValueError, KeyError, TypeError, IndexError) as exc:
            print(base, 'rejected:', exc)
    if not eligible:
        raise SystemExit('No candidate passed all gates; publication blocked')
    _, base, folder = min(eligible)
    winner.mkdir(parents=True, exist_ok=False)
    for name in ('candidate.tar', 'candidate.sha256'):
        shutil.copyfile(folder / name, winner / name)
    print('Selected:', base)


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == "--gate":
        gate(Path(sys.argv[2]))
    else:
        rank(*(Path(arg) for arg in sys.argv[1:]))
