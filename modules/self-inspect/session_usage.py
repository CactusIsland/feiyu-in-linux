"""Stream DSH v4 usage metadata without loading or printing conversation text."""
import argparse
import io
import json
import os
import re
from pathlib import Path

import zstandard


def number(value):
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError, OverflowError):
        return 0


def usage_of(root, sid):
    if not re.fullmatch(r'(?:session-)?[a-zA-Z0-9-]{1,100}', sid):
        return {'ok': False, 'error': 'invalid session id'}
    session_root = Path(root) / 'sessions'
    names = [sid] if sid.startswith('session-') else [sid, 'session-' + sid]
    target = None
    if session_root.is_dir():
        for workspace in session_root.iterdir():
            if not workspace.is_dir():
                continue
            for name in names:
                candidate = workspace / name / 'session.v4.jsonl.zstd'
                if candidate.is_file():
                    target = candidate
                    break
            if target:
                break
    if target is None:
        return {'ok': False, 'error': 'session file not found'}
    parsed = bad = turns = total_in = total_out = total_cache = 0
    last = None
    with target.open('rb') as file, zstandard.ZstdDecompressor().stream_reader(file, read_across_frames=True) as stream:
        for line in io.TextIOWrapper(stream, encoding='utf-8', errors='replace'):
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
            except (ValueError, TypeError):
                bad += 1
                continue
            parsed += 1
            if not isinstance(obj, dict):
                continue
            data = obj.get('data')
            usage = obj.get('usage') or (data.get('usage') if isinstance(data, dict) else None)
            if not isinstance(usage, dict):
                continue
            turns += 1
            i, o, c = (number(usage.get(k)) for k in ['inputTokens', 'outputTokens', 'cacheReadTokens'])
            total_in += i
            total_out += o
            total_cache += c
            last = {'turn': turns, 'inputTokens': i, 'outputTokens': o, 'cacheReadTokens': c,
                    'promptTokens': i + c, 'at': obj.get('time'), 'type': obj.get('type')}
    return {'ok': last is not None, 'error': '' if last else 'no recorded usage',
            'diagnostics': {'parsed': parsed, 'bad': bad, 'usageLines': turns}, 'turns': turns,
            'last': last, 'total': {'input': total_in, 'output': total_out, 'cacheRead': total_cache}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('session_id')
    parser.add_argument('--root', default=os.environ.get('DSH_HOME', str(Path.home() / '.dsh')))
    args = parser.parse_args()
    try:
        result = usage_of(args.root, args.session_id)
    except (OSError, zstandard.ZstdError):
        result = {'ok': False, 'error': 'session usage could not be read'}
    print(json.dumps(result, ensure_ascii=False))
