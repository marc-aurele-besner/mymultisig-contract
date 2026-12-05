#!/usr/bin/env python3
"""Run Slither on the deployable contracts and fail on any new High or Medium finding.

Every High/Medium finding that exists today is listed, with a one-line reason,
in static-analysis/slither-triage.json. A finding is matched by detector name
plus the first line of its description with source line numbers removed, so
moving code around does not invalidate an entry. Anything not in the triage
file fails the run.

Usage:  python3 scripts/slither_check.py            (needs slither and solc 0.8.24)
Env:    SOLC  path to a solc 0.8.24 binary (default: `solc` from PATH)
"""
import json
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TRIAGE = os.path.join(ROOT, 'static-analysis', 'slither-triage.json')
TARGETS = [
    'contracts/MyMultiSigExtended.sol',  # also covers MyMultiSig
    'contracts/MyMultiSigFactory.sol',
    'contracts/modules/SessionKeyModule.sol',
]
GATED = {'High', 'Medium'}
REMAPS = (
    '@openzeppelin/contracts/=node_modules/@openzeppelin/contracts/ '
    '@openzeppelin/contracts-upgradeable/=node_modules/@openzeppelin/contracts-upgradeable/'
)
# Keep in sync with hardhat.config.ts and foundry.toml.
SOLC_ARGS = '--via-ir --optimize --optimize-runs 200 --evm-version cancun'
FILTER = 'node_modules|lib/|contracts/test|contracts/mocks'


def key_of(detector):
    lines = detector['description'].strip().splitlines()
    first = lines[0]
    # Some detectors open with a generic header and name the subject on the
    # next line (locked-ether: "Contract locking ether found:"); keep that line.
    if first.rstrip().endswith(':') and len(lines) > 1 and detector['check'] == 'locked-ether':
        first = f'{first} {lines[1].strip()}'
        first = first.split(' has payable functions')[0]
    first = re.sub(r'\s*\(contracts/[^)]*#\d+(-\d+)?\)', '', first)
    return f"{detector['check']}: {first}"


def run_slither(target, out):
    cmd = [
        'slither', target,
        '--compile-force-framework', 'solc',  # foundry.toml would make crytic-compile call forge
        '--solc-remaps', REMAPS,
        '--solc-args', SOLC_ARGS,
        '--filter-paths', FILTER,
        '--json', out,
    ]
    if os.environ.get('SOLC'):
        cmd += ['--solc', os.environ['SOLC']]
    proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    if not os.path.exists(out):
        sys.stderr.write(proc.stdout + proc.stderr)
        sys.exit(f'slither produced no report for {target}')
    with open(out) as fh:
        report = json.load(fh)
    if not report.get('success'):
        sys.exit(f"slither failed on {target}: {report.get('error')}")
    return report['results'].get('detectors', [])


def main():
    if '--keys' in sys.argv:
        print_keys()
        return
    with open(TRIAGE) as fh:
        triaged = {e['key']: e for e in json.load(fh)['findings']}
    seen, new = set(), {}
    with tempfile.TemporaryDirectory() as tmp:
        for i, target in enumerate(TARGETS):
            for det in run_slither(target, os.path.join(tmp, f'{i}.json')):
                if det['impact'] not in GATED:
                    continue
                key = key_of(det)
                if key in triaged:
                    seen.add(key)
                else:
                    new[key] = (det['impact'], target)
    for key in sorted(set(triaged) - seen):
        print(f'note: triage entry no longer reported, can be removed: {key}')
    if new:
        print('\nNew High/Medium Slither findings (not in static-analysis/slither-triage.json):')
        for key, (impact, target) in sorted(new.items()):
            print(f'  [{impact}] {target}: {key}')
        print('\nFix the finding, or triage it with a one-line reason.')
        sys.exit(1)
    print(f'Slither: {len(seen)} triaged High/Medium findings, no new ones.')


def print_keys():
    """Print the triage key of every current High/Medium finding (to seed a new entry)."""
    with tempfile.TemporaryDirectory() as tmp:
        for i, target in enumerate(TARGETS):
            for det in run_slither(target, os.path.join(tmp, f'{i}.json')):
                if det['impact'] in GATED:
                    print(f"[{det['impact']}] {key_of(det)}")


if __name__ == '__main__':
    main()
