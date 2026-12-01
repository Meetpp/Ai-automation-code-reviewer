/** Minimal terminal prompts (no dependencies). Secret input is not echoed. */
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

export function createPrompter() {
  let muted = false;
  const out = new Writable({
    write(chunk, _enc, cb) {
      if (!muted) process.stdout.write(chunk);
      cb();
    },
  });
  const rl = createInterface({ input: process.stdin, output: out, terminal: Boolean(process.stdin.isTTY) });

  return {
    async ask(question, def = '') {
      const answer = (await rl.question(def ? `${question} [${def}]: ` : `${question}: `)).trim();
      return answer || def;
    },
    async secret(question) {
      process.stdout.write(`${question} (input hidden): `);
      muted = true;
      try {
        return (await rl.question('')).trim();
      } finally {
        muted = false;
        process.stdout.write('\n');
      }
    },
    async confirm(question, def = true) {
      const a = (await rl.question(`${question} [${def ? 'Y/n' : 'y/N'}]: `)).trim().toLowerCase();
      return a ? a.startsWith('y') : def;
    },
    async choose(title, options) {
      console.log(`\n${title}`);
      options.forEach((o, i) => console.log(`  ${i + 1}) ${o.label}`));
      for (;;) {
        const raw = (await rl.question('Select a number: ')).trim();
        const n = Number(raw);
        if (Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1].value;
        console.log('  Not a valid choice.');
      }
    },
    close: () => rl.close(),
  };
}
