"""Run production lookup against validation tokens. Pass a workdir and one or more project roots."""
from pathlib import Path
import subprocess
import sys
import tempfile

work = Path(sys.argv[1])
chat = Path(__file__).resolve().parents[2] / 'tests/post_commit_chat.txt'
for project in sys.argv[2:]:
    core = Path(project) / 'core/rime'
    # The two standalone modules use relative imports without file extensions.
    # Join them so that Node can strip types without loading Scripting.
    code = (core/'PostCommitData.ts').read_text(encoding='utf8')
    code += '\n' + '\n'.join(line for line in (core/'PostCommitSuggestions.ts').read_text(
        encoding='utf8').splitlines() if not line.startswith('import '))
    with tempfile.TemporaryDirectory() as temp:
        p = Path(temp) / 'check.mts'
        p.write_text(code + r"""
import fs from 'node:fs';
const validation = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const chats = fs.readFileSync(process.argv[3], 'utf8').trim().split(/\r?\n/).map(s => s.split(" "));
for (const [name, rows] of [["validation",validation], ["chat",chats]]) {
  let first=0, any=0, multi=0, reads=0, n=0;
  for (const row of rows) {
    let history = row[0];
    for (let i=1; i<row.length; i++) {
      const words = postCommitEntries(row[i-1], () => {reads++;return history}).map(e=>e.candidate.text);
      const together = postCommitEntries(history).map(e=>e.candidate.text);
      if (together.join(" ") !== words.join(" ")) throw Error("Inconsistent split " + history);
      const hit = words.filter(w => name === "chat" ? row[i].startsWith(w) : row[i] === w);
      if (hit.length) {
        any++;
        if (hit.includes(words[0])) first++;
        if (hit.some(w=>w.length>1)) multi++;
      }
      n++;
      history+=row[i];
    }
  }
  console.log(name, {n,first,any,multi,reads});
}
""", encoding='utf8')
        print(project, flush=True)
        subprocess.run(['node', p, work/'validation.json', chat], check=True)
