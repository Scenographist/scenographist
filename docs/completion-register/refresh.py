"""Rebuild REGISTER.md: assessed.json (read by hand) plus live GitHub state. Read only; needs `gh`.

    python3 docs/completion-register/refresh.py
"""
import collections, json, pathlib, re, subprocess
REPO = 'repos/Scenographist/scenographist'
here = pathlib.Path(__file__).parent
def api(path):
    out, page = [], 1
    while True:
        rows = json.loads(subprocess.run(['gh', 'api', f'{REPO}/{path}&per_page=100&page={page}'], check=True, capture_output=True, text=True).stdout)
        out += rows
        if len(rows) < 100: return out
        page += 1
data = json.loads((here / 'assessed.json').read_text())
main = json.loads(subprocess.run(['gh', 'api', f'{REPO}/commits/main'], check=True, capture_output=True, text=True).stdout)['sha']
live = {i['number']: i for i in api('issues?state=open') if 'pull_request' not in i}
prs = api('pulls?state=open')
links = collections.defaultdict(list)
for p in prs:
    for n in {int(x) for x in re.findall(r'(?:Refs|Closes|Fixes|Part of|\()\s*#(\d+)|(?<=, )#(\d+)', p['title'] + '\n' + (p['body'] or '')[:600]) for x in x if x}: links[n].append(p['number'])
rows = {r['issue']: r for r in data['issues']}
closed = [r for n, r in rows.items() if n not in live]
new = [i for n, i in live.items() if n not in rows]
openrows = [r for n, r in rows.items() if n in live]
count = collections.Counter(r['status'] for r in openrows)
cell = lambda v: str(v if v not in (None, [], '') else '–').replace('|', '/').replace('\n', ' ')
nums = lambda v: ' '.join(f'#{n}' for n in v) or '–'
met = lambda r: f"{sum(a['state'] == 'met' for a in r['acceptance'])}/{len(r['acceptance'])}"
out = ['# Completion register', '', f'Assessed at main `{data["assessedMain"][:8]}`; refreshed at main `{main[:8]}`. Full acceptance items and evidence are in `assessed.json`.', '',
       'A status is one reading of the issue, its comments and `main`. It is not an acceptance or a sign-off.', '',
       f'**Open issues: {len(live)}. Closed since the snapshot: {len(closed)}. Open pull requests: {len(prs)}.**', '', '| Status | Open issues |', '| --- | --- |']
out += [f'| {k} | {v} |' for k, v in count.most_common()] + ([f'| not assessed yet | {len(new)} |'] if new else [])
if closed: out += ['', 'Closed since the snapshot: ' + nums(r['issue'] for r in closed)]
if new: out += ['', 'Not assessed yet: ' + nums(i['number'] for i in new)]
for status, _ in count.most_common():
    out += ['', f'## {status[0].upper() + status[1:]}', '', '| Issue | Met | Claim | Waits on | Open PRs | Independent review | Blocker | Next |', '| --- | --- | --- | --- | --- | --- | --- | --- |']
    for r in openrows:
        if r['status'] == status:
            out.append(f"| #{r['issue']} {cell(r['title'])[:80]} | {met(r)} | {cell(r['claim'])[:60]} | {nums(r['depends'][:8])} | {nums(sorted(links[r['issue']]))} | {cell(r['independent_review'])[:90]} | {cell(r['blocker'])[:160]} | {cell(r['next'])} |")
(here / 'REGISTER.md').write_text('\n'.join(out) + '\n')
print('\n'.join(out[:24]))
